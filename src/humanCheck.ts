import { currentRisk, requestContext } from './risk';

// Conditional human verification (Cloudflare Turnstile). Hidden by default: a request is asked to prove it comes from
// a person only after too many attempts from the same network, for an account with recent failed sign-ins, for a
// high-risk account, or when Cloudflare marks the client as automated or anonymised. The client then shows a separate
// "Confirm you're human" step and repeats the request with the token.

const unix = () => Math.floor(Date.now() / 1000);

/** Requests allowed per network and hour before a check is required. Login counts failures only. */
const FREE: Record<string, number> = {
  login: 5, register: 3, register_email: 3, register_code: 3, verify_resend: 3, login_otp_send: 3, password_forgot: 3,
};

/** Increments an hourly counter and returns the new count. */
export async function bump(db: any, key: string, windowSeconds = 3600): Promise<number> {
  const window = Math.floor(unix() / windowSeconds);
  const row: any = await db.prepare(`INSERT INTO auth_attempt_counters (key, window, count) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window = excluded.window THEN count + 1 ELSE 1 END, window = excluded.window
    RETURNING count`).bind(key, window).first();
  return Number(row?.count || 1);
}

export async function peek(db: any, key: string, windowSeconds = 3600): Promise<number> {
  const row: any = await db.prepare('SELECT window, count FROM auth_attempt_counters WHERE key = ?').bind(key).first();
  return row && Number(row.window) === Math.floor(unix() / windowSeconds) ? Number(row.count) : 0;
}

async function networkKey(c: any, scope: string) {
  const ctx = await requestContext(c);
  return `${scope}:net:${ctx.ip_hash || 'unknown'}`;
}

/** Records a failed attempt for a scope (login) from this network. */
export async function recordFailure(c: any, scope: string) {
  await bump(c.env.DB, await networkKey(c, scope + ':fail')).catch(() => 0);
}

async function verifyToken(c: any, token: string) {
  const secret = c.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // Not configured (local development): nothing to verify against.
  const body = new FormData();
  body.set('secret', secret);
  body.set('response', token);
  const ip = c.req.header('CF-Connecting-IP');
  if (ip) body.set('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body }).catch(() => null);
  const data: any = res ? await res.json().catch(() => ({})) : {};
  return Boolean(data.success);
}

type Options = { token?: unknown; userId?: string | null; accountFailures?: number; countRequest?: boolean };

/**
 * Returns null when the request may continue, or a response asking for human verification.
 * `countRequest` (default true) counts this request against the network allowance; login counts failures instead.
 */
export async function humanCheck(c: any, scope: string, options: Options = {}): Promise<Response | null> {
  // Without a Turnstile secret no client can obtain or present a valid token (verifyToken treats the deployment as
  // unconfigured), so requiring one would block sign-in and registration outright instead of checking for a person.
  // Deployments that rely on this protection configure TURNSTILE_SECRET_KEY and TURNSTILE_SITE_KEY.
  if (!c.env.TURNSTILE_SECRET_KEY) return null;
  const db = c.env.DB;
  const ctx = await requestContext(c);
  const free = FREE[scope] ?? 3;
  let used: number;
  if (scope === 'login') used = await peek(db, await networkKey(c, 'login:fail')).catch(() => 0);
  else used = options.countRequest === false ? await peek(db, await networkKey(c, scope)).catch(() => 0) : await bump(db, await networkKey(c, scope)).catch(() => 0);
  const reasons: string[] = [];
  if (scope === 'login' ? used >= free : used > free) reasons.push('attempts');
  if ((options.accountFailures || 0) >= 3) reasons.push('account_failures');
  if (ctx.automation) reasons.push('automation');
  if (ctx.country === 'T1') reasons.push('anonymised');
  if (ctx.bot_score !== null && ctx.bot_score < 30) reasons.push('bot_score');
  if (options.userId && (await currentRisk(db, options.userId).catch(() => ({ level: 'low' }))).level === 'high') reasons.push('risk');
  if (!reasons.length) return null;
  const token = typeof options.token === 'string' ? options.token : '';
  if (token && await verifyToken(c, token)) return null;
  return c.json({
    ok: false, code: 'human_verification_required', require_turnstile: true, site_key: c.env.TURNSTILE_SITE_KEY || '',
    message: token ? 'Human verification failed. Try again.' : 'Confirm you’re human to continue.',
  }, 400, { 'Cache-Control': 'no-store' });
}
