// Reports new active accounts to Billing (automatic gifts for new accounts), once each, from the scheduled job. Every way
// an account is created (email sign-up, Google, GitHub, invitations, administrators) is covered because the job looks at
// accounts rather than sign-up paths. Only accounts created after the feature went live are reported. Each account carries
// how it was created and its email, so Billing rules can choose who qualifies.
type Env = {
  DB: any;
  BILLING_SERVICE?: { fetch(url: string, init: RequestInit): Promise<Response> };
  SIGNUP_GIFT_SERVICE_TOKEN?: string;
};

/** Reports new accounts (all unreported ones from the scheduled job, or one account on demand). */
export async function reportNewAccounts(env: Env, limit = 50, onlyUuid?: string) {
  if (!env.BILLING_SERVICE || (env.SIGNUP_GIFT_SERVICE_TOKEN?.length ?? 0) < 32) return 0;
  const cursor = await env.DB.prepare('SELECT since FROM auth_billing_event_cursor WHERE singleton = 1').first().catch(() => null);
  if (!cursor?.since) return 0;
  // method: admin (creation_source), invite_code (a register or invitation code was used), google, github, email.
  const { results } = await env.DB.prepare(`SELECT u.uuid, lower(u.email) AS email,
      CASE WHEN u.creation_source = 'admin' THEN 'admin'
        WHEN u.auth_provider = 'code' OR EXISTS (SELECT 1 FROM register_code_uses r WHERE r.user_id = u.uuid) THEN 'invite_code'
        WHEN u.auth_provider IN ('google', 'github', 'email') THEN u.auth_provider ELSE NULL END AS method
    FROM users u WHERE u.status = 'active' AND u.uuid IS NOT NULL
      AND julianday(u.created_at) >= julianday(?) AND NOT EXISTS (SELECT 1 FROM auth_billing_account_events e WHERE e.user_uuid = u.uuid)
      AND (? IS NULL OR u.uuid = ?)
    ORDER BY u.created_at LIMIT ?`).bind(cursor.since, onlyUuid ?? null, onlyUuid ?? null, limit).all();
  if (!results.length) return 0;
  const response = await env.BILLING_SERVICE.fetch('https://billing-signup.internal/account-created', {
    method: 'POST', redirect: 'manual',
    headers: { authorization: 'Bearer ' + env.SIGNUP_GIFT_SERVICE_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ accounts: results.map((row: any) => ({ user_uuid: row.uuid, method: row.method ?? undefined, email: row.email || undefined })) }),
  }).catch(() => null);
  if (!response?.ok) return 0;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch(results.map((row: any) => env.DB.prepare('INSERT OR IGNORE INTO auth_billing_account_events (user_uuid, notified_at) VALUES (?, ?)').bind(row.uuid, now)));
  return results.length;
}

/**
 * Whether a lifetime App is on its way to this account as a gift ({ pending, recent }), or null when Billing can't say.
 * A new account not reported yet is reported first, so an automatic gift starts now instead of at the next scheduled run
 * (it is reported once either way).
 */
export async function giftArrival(env: Env, userUuid: string, appId: string): Promise<{ pending: boolean; recent: boolean } | null> {
  if (!env.BILLING_SERVICE || (env.SIGNUP_GIFT_SERVICE_TOKEN?.length ?? 0) < 32) return null;
  await reportNewAccounts(env, 1, userUuid).catch(() => 0);
  const response = await env.BILLING_SERVICE.fetch('https://billing-signup.internal/gift-arrival', {
    method: 'POST', redirect: 'manual',
    headers: { authorization: 'Bearer ' + env.SIGNUP_GIFT_SERVICE_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ user_uuid: userUuid, app_id: appId }),
  }).catch(() => null);
  const data: any = response?.ok ? await response.json().catch(() => null) : null;
  return data && typeof data.pending === 'boolean' ? { pending: data.pending, recent: data.recent === true } : null;
}
