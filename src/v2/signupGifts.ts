type Statement = {
  bind(...params: unknown[]): Statement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
};
type GiftEnv = {
  DB: { prepare(query: string): Statement };
  SIGNUP_GIFTS_ENABLED?: string;
  SIGNUP_GIFT_SERVICE_TOKEN?: string;
  BILLING_SERVICE?: { fetch(url: string, init: RequestInit): Promise<Response> };
};

export const signupGiftCode = /^ag_[A-Za-z0-9_-]{22,64}$/;
export const mayReserveSignupGift = (env: GiftEnv) => env.SIGNUP_GIFTS_ENABLED === 'true'
  && Boolean(env.BILLING_SERVICE) && (env.SIGNUP_GIFT_SERVICE_TOKEN?.length ?? 0) >= 32;

async function callBilling(env: GiftEnv, path: string, body: unknown) {
  if (!env.BILLING_SERVICE || !env.SIGNUP_GIFT_SERVICE_TOKEN) return null;
  return env.BILLING_SERVICE.fetch('https://billing-signup.internal/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.SIGNUP_GIFT_SERVICE_TOKEN },
    body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(6000),
  }).catch(() => null);
}

export async function reserveSignupGift(env: GiftEnv, signupId: string, code: string): Promise<'reserved' | 'invalid' | 'unavailable'> {
  if (!mayReserveSignupGift(env)) return 'unavailable';
  await env.DB.prepare("INSERT INTO auth_signup_gifts(signup_id,state) VALUES (?,'reserving')").bind(signupId).run();
  const result = await callBilling(env, 'reserve', { signup_id: signupId, code });
  const reply = result?.ok ? await result.json().catch(() => null) as { reserved?: boolean } | null : null;
  if (reply?.reserved === true) {
    const row = await env.DB.prepare(`UPDATE auth_signup_gifts SET state='reserved'
      WHERE signup_id=? AND state='reserving' RETURNING signup_id`).bind(signupId).first();
    if (row) return 'reserved';
  }
  await env.DB.prepare(`UPDATE auth_signup_gifts SET state='aborted' WHERE signup_id=? AND state IN ('reserving','reserved')`).bind(signupId).run();
  await deliverSignupGift(env, signupId);
  return result?.status === 409 ? 'invalid' : 'unavailable';
}

export async function deliverSignupGift(env: GiftEnv, signupId: string) {
  const item = await env.DB.prepare(`UPDATE auth_signup_gifts SET attempt_after=unixepoch()+60
    WHERE signup_id=? AND state IN ('committed','aborted') AND delivered_at IS NULL AND attempt_after<=unixepoch()
    RETURNING state`).bind(signupId).first<{ state: 'committed' | 'aborted' }>();
  if (!item) return;
  const response = await callBilling(env, 'fact', { signup_id: signupId, type: item.state,
    ...(item.state === 'committed' ? { user_uuid: signupId } : {}) });
  if (response?.status === 204) {
    await env.DB.prepare('UPDATE auth_signup_gifts SET delivered_at=unixepoch() WHERE signup_id=?').bind(signupId).run();
  }
}

export async function drainSignupGifts(env: GiftEnv) {
  if (!env.SIGNUP_GIFT_SERVICE_TOKEN || !env.BILLING_SERVICE) return;
  await env.DB.prepare(`UPDATE auth_signup_gifts SET state='aborted'
    WHERE state IN ('reserving','reserved') AND created_at < unixepoch()-600`).run();
  const { results } = await env.DB.prepare(`SELECT signup_id FROM auth_signup_gifts
    WHERE state IN ('committed','aborted') AND delivered_at IS NULL AND attempt_after<=unixepoch()
    ORDER BY created_at LIMIT 30`).all<{ signup_id: string }>();
  for (const { signup_id } of results) await deliverSignupGift(env, signup_id);
}
