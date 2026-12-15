import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { base64url } from 'jose';
import { sealEmailJob, openEmailJob } from '../emailJobPayload';
import { resolveAppCallback } from '../appCallback';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { requireTrust, identityFromSession, recordVerification } from '../trust';
import { extendSessionAfterVerification } from '../durableSession';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

const encoder = new TextEncoder();
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const challengeCookie = '__Host-aryuki_mfa';
const contextProof = Symbol('verified-mfa');
const contextMethod = Symbol('verified-mfa-method');
const emailCodeTtl = 600;
const emailResendSeconds = 60;
const emailSendsPerChallenge = 5;
const emailSendsPerHour = 10;
const emailAttemptsPerCode = 5;
const cookieOptions = { secure: true, httpOnly: true, sameSite: 'Lax' as const, path: '/' };
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const unix = () => Math.floor(Date.now() / 1000);
const random = (size: number) => base64url.encode(crypto.getRandomValues(new Uint8Array(size)));
const digest = async (value: string) => base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const fail = (c: any, status: number, code: string, message: string) => c.json({ code, message }, status, headers);
const ready = (c: any) => c.env.AUTH_MFA_ENABLED === 'true' && String(c.env.AUTH_MFA_SECRET || '').length >= 32;
const origin = (c: any) => c.get('ingressPublicOrigin') || new URL(c.req.url).origin;

function encodeBase32(bytes: Uint8Array) {
  let remainder = 0;
  let bits = 0;
  let result = '';
  for (const byte of bytes) {
    remainder = (remainder << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(remainder >> bits) & 31];
    }
  }
  if (bits) result += alphabet[(remainder << (5 - bits)) & 31];
  return result;
}

export async function totpAtStep(secret: Uint8Array<ArrayBuffer>, step: number) {
  const moving = new ArrayBuffer(8);
  new DataView(moving).setBigUint64(0, BigInt(step));
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const result = await crypto.subtle.sign('HMAC', key, moving);
  const view = new DataView(result);
  return String((view.getUint32(view.getUint8(result.byteLength - 1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const totpTable = (userId: string) => userId === 'admin'
  ? { select: "SELECT sealed_key, last_step FROM admin_mfa_totp WHERE id = 'admin'", update: "UPDATE admin_mfa_totp SET last_step = ? WHERE id = 'admin' AND last_step < ? AND sealed_key = ? RETURNING id", args: [] as string[] }
  : { select: 'SELECT sealed_key, last_step FROM auth_mfa_totp WHERE user_id = ?', update: 'UPDATE auth_mfa_totp SET last_step = ? WHERE user_id = ? AND last_step < ? AND sealed_key = ? RETURNING user_id', args: [userId] };

async function matchStep(c: any, userId: string, sealed: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const { secret } = await openEmailJob(c.env.AUTH_MFA_SECRET, `totp:${userId}`, sealed);
  const step = Math.floor(unix() / 30);
  const window = [step, step - 1, step + 1];
  const matches = await Promise.all(window.map(async value => (await totpAtStep(new Uint8Array(base64url.decode(secret)), value)) === code));
  return window[matches.indexOf(true)] ?? null;
}

async function attempt(db: any, userId: string) {
  // Administrator attempts share the generic counter table (the administrator has no users row).
  if (userId === 'admin') {
    const window = Math.floor(unix() / 300);
    const row: any = await db.prepare(`INSERT INTO auth_attempt_counters (key, window, count) VALUES ('mfa:admin', ?, 1)
      ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window = excluded.window THEN count + 1 ELSE 1 END, window = excluded.window RETURNING count`).bind(window).first();
    return Number(row?.count || 1) <= 8;
  }
  const row = await db.prepare(`INSERT INTO auth_mfa_attempts VALUES (?, ?, 1)
    ON CONFLICT(user_id) DO UPDATE SET attempts = CASE WHEN window = excluded.window THEN attempts + 1 ELSE 1 END,
      window = excluded.window WHERE window <> excluded.window OR attempts < 8 RETURNING attempts`)
    .bind(userId, Math.floor(unix() / 300)).first();
  return Boolean(row);
}

/** Checks a current authenticator code (user or administrator); each time step is accepted once. */
export async function checkAuthenticator(c: any, userId: string, code: string) {
  if (!ready(c)) return false;
  const t = totpTable(userId);
  const current: any = await c.env.DB.prepare(t.select).bind(...t.args).first();
  if (!current) return false;
  const step = await matchStep(c, userId, current.sealed_key, code).catch(() => null);
  if (step === null) return false;
  const args = userId === 'admin' ? [step, step, current.sealed_key] : [step, userId, step, current.sealed_key];
  return Boolean(await c.env.DB.prepare(t.update).bind(...args).first());
}

async function factor(c: any, userId: string, method: string, code: string) {
  if (method === 'recovery' && userId !== 'admin' && /^[A-Za-z0-9_-]{22}$/.test(code)) {
    return Boolean(await c.env.DB.prepare('DELETE FROM auth_mfa_recovery WHERE user_id = ? AND code_hash = ? RETURNING user_id')
      .bind(userId, await digest(code)).first());
  }
  if (method !== 'totp') return false;
  return checkAuthenticator(c, userId, code);
}

/** The second-factor method that completed the current request's challenge, for session amr. */
export function verifiedMfaMethod(c: any): string | null { return c[contextMethod] ?? null; }

function sixDigits() {
  // Rejection sampling keeps the distribution uniform over 000000-999999.
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  for (;;) {
    const [value] = crypto.getRandomValues(new Uint32Array(1));
    if (value < limit) return String(value % 1_000_000).padStart(6, '0');
  }
}
const emailCodeHash = (c: any, challengeHash: string, code: string) => digest(`mfa-email-otp:${c.env.AUTH_MFA_SECRET}:${challengeHash}:${code}`);
const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(1, Math.min(6, name.length - 1)))}@${domain}`;
};

/** Configured second steps. Passkeys count unless the person turned them off; email codes need opting in. */
export async function methodsFor(db: any, userId: string) {
  if (userId === 'admin') {
    const totp = await db.prepare("SELECT created_at FROM admin_mfa_totp WHERE id = 'admin'").first();
    const passkeys: any = await db.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE uuid = 'admin'").first();
    return { enabled: Boolean(totp), enabled_at: totp ? Number(totp.created_at) : null, authenticator: Boolean(totp), authenticator_added_at: totp ? Number(totp.created_at) : null,
      email_otp: false, passkey: Number(passkeys?.n || 0) > 0, passkey_pref: true, email_available: false, passkeys_registered: Number(passkeys?.n || 0),
      recovery_remaining: 0, email: null as string | null, configured: Boolean(totp) ? 1 : 0 };
  }
  const row: any = await db.prepare(`SELECT m.email_otp, m.passkey, u.email, u.email_verified, s.enabled_at, t.user_id AS totp, t.created_at AS totp_at,
      (SELECT COUNT(*) FROM passkeys p WHERE p.uuid = u.uuid) AS passkeys,
      (SELECT COUNT(*) FROM auth_mfa_recovery r WHERE r.user_id = u.uuid) AS recovery_remaining
    FROM users u LEFT JOIN auth_mfa_methods m ON m.user_id = u.uuid LEFT JOIN auth_mfa_state s ON s.user_id = u.uuid
      LEFT JOIN auth_mfa_totp t ON t.user_id = u.uuid WHERE u.uuid = ?`).bind(userId).first();
  const emailReady = Boolean(row?.email && row?.email_verified);
  const passkeyPref = row?.passkey === null || row?.passkey === undefined ? true : Boolean(row.passkey);
  const passkeys = Number(row?.passkeys || 0);
  const result = {
    enabled: row?.enabled_at !== null && row?.enabled_at !== undefined,
    enabled_at: row?.enabled_at ? Number(row.enabled_at) : null,
    authenticator: Boolean(row?.totp),
    authenticator_added_at: row?.totp_at ? Number(row.totp_at) : null,
    email_otp: Boolean(row?.email_otp) && emailReady,
    passkey: passkeyPref && passkeys > 0,
    passkey_pref: passkeyPref,
    email_available: emailReady,
    passkeys_registered: passkeys,
    recovery_remaining: Number(row?.recovery_remaining || 0),
    email: emailReady ? String(row.email) : null,
    configured: 0,
  };
  result.configured = [result.authenticator, result.passkey, result.email_otp].filter(Boolean).length;
  return result;
}

/** Whether removing a method would leave 2-Step Verification on with no second step. */
export async function wouldRemoveLastMethod(db: any, userId: string, removing: 'authenticator' | 'passkey' | 'email' | 'passkey_one') {
  const m = await methodsFor(db, userId);
  if (!m.enabled) return false;
  const left = [
    m.authenticator && removing !== 'authenticator',
    m.passkey && removing !== 'passkey' && !(removing === 'passkey_one' && m.passkeys_registered <= 1),
    m.email_otp && removing !== 'email',
  ].filter(Boolean).length;
  return left === 0;
}

async function emailFactor(c: any, challengeHash: string, userId: string, code: string) {
  if (!/^\d{6}$/.test(code)) return false;
  const db = c.env.DB;
  const bumped = await db.prepare(`UPDATE auth_mfa_email_codes SET attempts = attempts + 1
    WHERE challenge_hash = ? AND user_id = ? AND expires_at > ? AND attempts < ? RETURNING code_hash`)
    .bind(challengeHash, userId, unix(), emailAttemptsPerCode).first();
  if (!bumped) return false;
  // Single use: the code row is deleted in the same statement that proves it.
  return Boolean(await db.prepare('DELETE FROM auth_mfa_email_codes WHERE challenge_hash = ? AND code_hash = ? RETURNING user_id')
    .bind(challengeHash, await emailCodeHash(c, challengeHash, code)).first());
}

async function passkeyFactor(c: any, challengeHash: string, userId: string, response: any, rpOrigin: string) {
  const db = c.env.DB;
  const pending: any = await db.prepare('DELETE FROM auth_mfa_passkey_challenges WHERE challenge_hash = ? AND expires_at > ? RETURNING webauthn_challenge')
    .bind(challengeHash, unix()).first();
  if (!pending || !response || typeof response.id !== 'string') return false;
  // Only the challenged user's own credentials are acceptable as a second factor.
  const record: any = await db.prepare('SELECT credential_id, public_key, counter FROM passkeys WHERE credential_id = ? AND uuid = ?')
    .bind(response.id, userId).first();
  if (!record) return false;
  try {
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: pending.webauthn_challenge, expectedOrigin: rpOrigin, expectedRPID: new URL(rpOrigin).hostname,
      credential: { id: record.credential_id, publicKey: isoBase64URL.toBuffer(record.public_key), counter: record.counter },
      requireUserVerification: true,
    });
    if (!result.verified) return false;
    await db.prepare('UPDATE passkeys SET counter = ? WHERE credential_id = ?').bind(result.authenticationInfo.newCounter, record.credential_id).run();
    return true;
  } catch { return false; }
}

export async function requireSecondFactor(c: any, userId: string, appId: string, callback?: string) {
  if (c[contextProof] === userId) return true;
  if (c.env.AUTH_MFA_ENABLED !== 'true') return false;
  const enabled = userId === 'admin'
    ? await c.env.DB.prepare("SELECT 1 FROM admin_mfa_totp WHERE id = 'admin'").first()
    : await c.env.DB.prepare('SELECT 1 FROM auth_mfa_state WHERE user_id = ?').bind(userId).first();
  if (!enabled) return false;
  // A passkey sign-in is already multi-factor (possession plus user verification).
  if (c[passkeyProof] === userId) { c[contextMethod] = 'passkey'; return true; }
  if (!ready(c)) throw new HTTPException(503, { res: fail(c, 503, 'mfa_unavailable', 'Multi-factor authentication is unavailable.') });
  const challenge = random(32);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM auth_mfa_challenges WHERE expires_at <= ? OR user_id = ?').bind(unix(), userId),
    c.env.DB.prepare('INSERT INTO auth_mfa_challenges VALUES (?, ?, ?, ?, ?)').bind(await digest(challenge), userId, appId, typeof callback === 'string' ? callback : null, unix() + 300),
  ]);
  setCookie(c, challengeCookie, challenge, { ...cookieOptions, maxAge: 300 });
  c.header('Cache-Control', 'no-store');
  const res = c.req.method === 'GET' ? c.redirect('/mfa/challenge', 303)
    : c.json({ code: 'mfa_required', redirect_to: '/mfa/challenge' }, 428, headers);
  // HTTPException requires an error status even when its supplied response is a redirect.
  throw new HTTPException(428, { res });
}

const passkeyProof = Symbol('passkey-sign-in');
/** Marks a passkey sign-in for this request: it satisfies 2-Step Verification on its own. */
export function markPasskeySignIn(c: any, userId: string) { c[passkeyProof] = userId; }

/** Ends this user's other sessions (and their App grants), keeping the current one. */
const revokeOthers = (db: any, user: string, keep: string) => [
  db.prepare(`UPDATE auth_v2_grants SET revoked_at = ? WHERE revoked_at IS NULL AND device_kind = 'user'
    AND device_id IN (SELECT id FROM auth_sessions WHERE user_id = ? AND id <> ?)`).bind(unix(), user, keep),
  db.prepare('UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND id <> ? AND revoked_at IS NULL').bind(user, keep),
  db.prepare('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE uuid = ? AND session_id <> ? AND revoked_at IS NULL').bind(user, keep),
];

type MfaDeps = {
  session(c: any): Promise<any>;
  issue(c: any, user: any, appId: string): Promise<{ token: string }>;
  clear(c: any): void;
  /** Queues an AuthCenter email (Cloudflare Email Service, noreply sender). */
  sendEmail?(c: any, to: string, template: string, payload: Record<string, unknown>): Promise<unknown>;
  /** The verified accounts origin used as the WebAuthn origin and RP ID. */
  rpOrigin?(c: any): Promise<string>;
  /** The administrator principal used when an administrator completes a second step. */
  adminUser?(c: any): any;
  /** The signed-in administrator session ({ session_id }) for the administrator's own settings. */
  adminSession?(c: any): Promise<{ session_id: string } | null>;
  audit?(c: any, actor: string, event: string, detail: Record<string, unknown>): Promise<void>;
};

const newRecoveryCodes = async (db: any, userId: string) => {
  const codes = Array.from({ length: 10 }, () => random(16));
  const hashes = await Promise.all(codes.map(digest));
  return { codes, statements: [
    db.prepare('DELETE FROM auth_mfa_recovery WHERE user_id = ?').bind(userId),
    ...hashes.map(hash => db.prepare('INSERT INTO auth_mfa_recovery(user_id, code_hash) VALUES (?, ?)').bind(userId, hash)),
  ] };
};

export function registerMfa(app: Hono<any>, deps: MfaDeps) {
  const audit = (c: any, actor: string, event: string, detail: Record<string, unknown> = {}) => deps.audit?.(c, actor, event, detail).catch(() => null);

  app.all('/v2/mfa/*', bodyLimit({ maxSize: 16384 }), async (c: any) => {
    if (!ready(c)) return fail(c, 503, 'mfa_unavailable', 'Multi-factor authentication is not enabled.');
    const db = c.env.DB;
    const path = new URL(c.req.url).pathname.slice('/v2/mfa/'.length);
    const post = c.req.method === 'POST';
    if (!post && c.req.method !== 'GET') return fail(c, 405, 'method_not_allowed', 'Method not allowed.');
    if (post && c.req.header('Origin') !== origin(c)) return fail(c, 403, 'invalid_origin', 'Invalid request origin.');
    if (post && !/^application\/json(?:;|$)/i.test(c.req.header('Content-Type') || '')) return fail(c, 415, 'invalid_request', 'Use JSON.');
    const input = post ? await c.req.json().catch(() => null) : null;
    if (post && (!input || typeof input !== 'object' || Array.isArray(input))) return fail(c, 400, 'invalid_request', 'Invalid request.');
    if (path === 'challenge' || path === 'challenge/email' || path === 'challenge/passkey') {
      const token = getCookie(c, challengeCookie);
      const tokenHash = /^[A-Za-z0-9_-]{43}$/.test(token || '') ? await digest(token!) : '';
      const challenge = await db.prepare('SELECT * FROM auth_mfa_challenges WHERE challenge_hash = ? AND expires_at > ?').bind(tokenHash, unix()).first();
      if (!challenge) return fail(c, 401, 'challenge_expired', 'Sign in again to verify your account.');
      const available = await methodsFor(db, challenge.user_id);
      if (!post) {
        if (path !== 'challenge') return fail(c, 405, 'method_not_allowed', 'Method not allowed.');
        const methods = [...(available.authenticator ? ['totp'] : []), ...(available.passkey ? ['passkey'] : []), ...(available.email_otp ? ['email'] : []),
          ...(available.recovery_remaining > 0 ? ['recovery'] : [])];
        return c.json({ methods, ...(available.email_otp && available.email ? { email_hint: maskEmail(available.email) } : {}) }, 200, headers);
      }
      if (path === 'challenge/email') {
        if (!available.email_otp || !available.email || !deps.sendEmail) return fail(c, 409, 'method_unavailable', 'Email codes are not enabled for this account.');
        const existing: any = await db.prepare('SELECT sends, last_sent_at FROM auth_mfa_email_codes WHERE challenge_hash = ?').bind(tokenHash).first();
        if (existing && existing.last_sent_at > unix() - emailResendSeconds) return fail(c, 429, 'email_code_resend_too_soon', 'Wait a minute before requesting another code.');
        if (existing && existing.sends >= emailSendsPerChallenge) return fail(c, 429, 'email_code_limit', 'Too many codes were requested. Sign in again.');
        const window = Math.floor(unix() / 3600);
        const quota = await db.prepare(`INSERT INTO auth_mfa_email_sends VALUES (?, ?, 1)
          ON CONFLICT(user_id) DO UPDATE SET sends = CASE WHEN window = excluded.window THEN sends + 1 ELSE 1 END, window = excluded.window
          WHERE window <> excluded.window OR sends < ? RETURNING sends`).bind(challenge.user_id, window, emailSendsPerHour).first();
        if (!quota) return fail(c, 429, 'email_code_limit', 'Too many codes were requested. Try again later.');
        const code = sixDigits();
        const codeHash = await emailCodeHash(c, tokenHash, code);
        await db.prepare(`INSERT INTO auth_mfa_email_codes(challenge_hash, user_id, code_hash, expires_at, attempts, sends, last_sent_at)
          VALUES (?, ?, ?, ?, 0, 1, ?) ON CONFLICT(challenge_hash) DO UPDATE SET code_hash = excluded.code_hash,
          expires_at = excluded.expires_at, attempts = 0, sends = sends + 1, last_sent_at = excluded.last_sent_at`)
          .bind(tokenHash, challenge.user_id, codeHash, unix() + emailCodeTtl, unix()).run();
        await deps.sendEmail(c, available.email, 'mfa_email_otp', { code, expire_minutes: emailCodeTtl / 60 });
        return c.json({ ok: true, email_hint: maskEmail(available.email), expires_in: emailCodeTtl }, 200, headers);
      }
      if (path === 'challenge/passkey') {
        if (!available.passkey || !deps.rpOrigin) return fail(c, 409, 'method_unavailable', 'Passkey verification is not enabled for this account.');
        const rpOrigin = await deps.rpOrigin(c);
        const credentials = await db.prepare('SELECT credential_id FROM passkeys WHERE uuid = ?').bind(challenge.user_id).all();
        const options = await generateAuthenticationOptions({ rpID: new URL(rpOrigin).hostname, userVerification: 'required',
          allowCredentials: (credentials.results || []).map((row: any) => ({ id: row.credential_id })) });
        await db.prepare(`INSERT INTO auth_mfa_passkey_challenges VALUES (?, ?, ?)
          ON CONFLICT(challenge_hash) DO UPDATE SET webauthn_challenge = excluded.webauthn_challenge, expires_at = excluded.expires_at`)
          .bind(tokenHash, options.challenge, Math.min(challenge.expires_at, unix() + 300)).run();
        return c.json(options, 200, headers);
      }
      if (!await attempt(db, challenge.user_id)) return fail(c, 429, 'mfa_rate_limited', 'Try again in a few minutes.');
      const method = String(input.method || '');
      const proven = method === 'email' ? available.email_otp && await emailFactor(c, tokenHash, challenge.user_id, String(input.code || '').trim())
        : method === 'passkey' ? available.passkey && Boolean(deps.rpOrigin) && await passkeyFactor(c, tokenHash, challenge.user_id, input.response, await deps.rpOrigin!(c))
        : method === 'totp' ? available.authenticator && await factor(c, challenge.user_id, method, String(input.code || '').trim())
        : await factor(c, challenge.user_id, method, String(input.code || '').trim());
      if (!proven) return fail(c, 400, 'invalid_code', 'The verification code is invalid or has already been used.');
      c[contextMethod] = method;
      const user = challenge.user_id === 'admin' ? deps.adminUser?.(c)
        : await db.prepare("SELECT * FROM users WHERE uuid = ? AND status = 'active'").bind(challenge.user_id).first();
      if (!user) return fail(c, 403, 'account_unavailable', 'This account is unavailable.');
      if (challenge.app_id !== 'auth-center' && challenge.user_id !== 'admin') {
        const access = await db.prepare("SELECT 1 FROM user_apps ua JOIN apps a USING(app_id) WHERE ua.uuid=? AND ua.app_id=? AND ua.enabled=1 AND a.status='active'")
          .bind(user.uuid, challenge.app_id).first();
        if (!access) return fail(c, 403, 'app_unavailable', 'This application is unavailable.');
      }
      const consumed = await db.prepare('DELETE FROM auth_mfa_challenges WHERE challenge_hash = ? AND expires_at > ? RETURNING user_id').bind(tokenHash, unix()).first();
      if (!consumed) return fail(c, 401, 'challenge_expired', 'Sign in again to verify your account.');
      c[contextProof] = user.uuid;
      const session = await deps.issue(c, user, challenge.app_id);
      setCookie(c, challengeCookie, '', { ...cookieOptions, maxAge: 0 });
      let destination = challenge.user_id === 'admin' ? '/dash' : '/user';
      if (challenge.callback_url) {
        const registered = await db.prepare("SELECT callback_url, allow_cn_callback FROM apps WHERE app_id=? AND status='active'").bind(challenge.app_id).first();
        const callback = registered && resolveAppCallback(registered, challenge.callback_url);
        if (callback) {
          const next = new URL(callback.url);
          next.searchParams.set('token', session.token);
          destination = next.href;
        }
      }
      return c.json({ ok: true, redirect_to: destination, ...(challenge.user_id === 'admin' ? { token: session.token } : {}) }, 200, headers);
    }

    // ---- Settings: the administrator's own (admin/*) or the signed-in user's.
    const adminPath = path.startsWith('admin/');
    let userId: string; let sessionId: string; let identity: any; let username: string;
    if (adminPath) {
      const admin = await deps.adminSession?.(c);
      if (!admin?.session_id) return fail(c, 401, 'unauthenticated', 'Sign in as the administrator.');
      userId = 'admin'; sessionId = admin.session_id; username = 'admin';
      identity = { userId, sessionId, email: null, emailVerified: false, name: 'Administrator' };
    } else {
      const session = await deps.session(c);
      userId = session?.user?.uuid; sessionId = session?.payload?.session_id;
      if (!userId || !sessionId || session.payload.session_kind !== 'durable' || session.user.status !== 'active') return fail(c, 401, 'unauthenticated', 'Sign in to manage account security.');
      identity = identityFromSession(session); username = session.user.username || userId;
    }
    const action = adminPath ? path.slice('admin/'.length) : path;
    if (action === 'status' && !post) {
      const m = await methodsFor(db, userId);
      return c.json({ enabled: m.enabled, enabled_at: m.enabled_at, totp: m.authenticator, authenticator: m.authenticator,
        authenticator_added_at: m.authenticator_added_at, email_otp: m.email_otp, passkey: m.passkey, passkey_pref: m.passkey_pref,
        email_available: m.email_available, passkeys_registered: m.passkeys_registered, recovery_remaining: m.recovery_remaining,
        configured: m.configured }, 200, headers);
    }
    if (!post) return fail(c, 405, 'method_not_allowed', 'Method not allowed.');
    if (!await attempt(db, userId)) return fail(c, 429, 'mfa_rate_limited', 'Try again in a few minutes.');
    // Every change below needs a trusted session ("Verify it's you"), not a code typed on the same page.
    const gate = await requireTrust(c, identity, `mfa_${action.replace(/\W+/g, '_')}`);
    if (gate) return gate;
    const sealedFor = (key: string) => sealEmailJob(c.env.AUTH_MFA_SECRET, `totp:${userId}`, { secret: key });

    if (action === 'authenticator/start' || action === 'enrollment') {
      const bytes = crypto.getRandomValues(new Uint8Array(20));
      const key = await sealedFor(base64url.encode(bytes));
      if (adminPath) {
        await db.prepare(`INSERT INTO admin_mfa_enrollments VALUES ('admin', ?, ?, ?) ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id,
          sealed_key = excluded.sealed_key, expires_at = excluded.expires_at`).bind(sessionId, key, unix() + 600).run();
      } else {
        await db.prepare(`INSERT INTO auth_mfa_enrollments VALUES (?, ?, ?, ?, ?, NULL)
          ON CONFLICT(user_id) DO UPDATE SET session_id=excluded.session_id,enrollment_id=excluded.enrollment_id,
          sealed_key=excluded.sealed_key,expires_at=excluded.expires_at,verified_step=NULL`)
          .bind(userId, sessionId, random(16), key, unix() + 600).run();
      }
      const secret = encodeBase32(bytes);
      const account = encodeURIComponent(adminPath ? 'Administrator' : username);
      return c.json({ secret, otpauth_uri: `otpauth://totp/Aryuki:${account}?secret=${secret}&issuer=Aryuki&digits=6&period=30` }, 200, headers);
    }

    if (action === 'authenticator/confirm' || action === 'enrollment/confirm') {
      const pending: any = adminPath
        ? await db.prepare("SELECT sealed_key FROM admin_mfa_enrollments WHERE id = 'admin' AND session_id = ? AND expires_at > ?").bind(sessionId, unix()).first()
        : await db.prepare('SELECT * FROM auth_mfa_enrollments WHERE user_id=? AND session_id=? AND expires_at > ?').bind(userId, sessionId, unix()).first();
      if (!pending) return fail(c, 409, 'enrollment_expired', 'Start the setup again.');
      const step = await matchStep(c, userId, pending.sealed_key, String(input.code || ''));
      if (step === null) return fail(c, 400, 'invalid_code', 'Enter the current code from your authenticator app.');
      if (adminPath) {
        await db.batch([
          db.prepare(`INSERT INTO admin_mfa_totp (id, sealed_key, last_step, created_at) VALUES ('admin', ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET sealed_key = excluded.sealed_key, last_step = excluded.last_step, created_at = excluded.created_at`).bind(pending.sealed_key, step, unix()),
          db.prepare("DELETE FROM admin_mfa_enrollments WHERE id = 'admin'"),
        ]);
        await recordVerification(db, sessionId, 'admin', 'totp');
        await extendSessionAfterVerification(c, sessionId, 'admin').catch(() => null);
        await audit(c, 'admin', 'admin_mfa_authenticator_set');
        return c.json({ ok: true, enabled: true }, 200, headers);
      }
      await db.batch([
        db.prepare(`INSERT INTO auth_mfa_totp (user_id, sealed_key, last_step, created_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET sealed_key = excluded.sealed_key, last_step = excluded.last_step, created_at = excluded.created_at`)
          .bind(userId, pending.sealed_key, step, unix()),
        db.prepare('DELETE FROM auth_mfa_enrollments WHERE user_id = ?').bind(userId),
      ]);
      await audit(c, userId, 'mfa_authenticator_added');
      // The earlier one-step enrollment also turned 2-Step Verification on.
      if (action === 'enrollment/confirm') return enable(c, db, userId, sessionId, true);
      return c.json({ ok: true }, 200, headers);
    }

    if (action === 'authenticator/remove') {
      if (adminPath) {
        await db.prepare("DELETE FROM admin_mfa_totp WHERE id = 'admin'").run();
        await audit(c, 'admin', 'admin_mfa_authenticator_removed');
        return c.json({ ok: true }, 200, headers);
      }
      if (await wouldRemoveLastMethod(db, userId, 'authenticator')) return fail(c, 409, 'last_method', 'Add another second step, or turn off 2-Step Verification, before removing your authenticator app.');
      await db.prepare('DELETE FROM auth_mfa_totp WHERE user_id = ?').bind(userId).run();
      await audit(c, userId, 'mfa_authenticator_removed');
      return c.json({ ok: true }, 200, headers);
    }
    if (adminPath) return fail(c, 404, 'not_found', 'Not found.');

    if (action === 'methods') {
      const current = await methodsFor(db, userId);
      const emailOtp = typeof input.email_otp === 'boolean' ? input.email_otp : Boolean(current.email_otp);
      const passkey = typeof input.passkey === 'boolean' ? input.passkey : current.passkey_pref;
      if (emailOtp && !current.email_available) return fail(c, 409, 'verified_email_required', 'Verify your email address before using email codes.');
      if (input.passkey === true && current.passkeys_registered === 0) return fail(c, 409, 'passkey_required', 'Create a passkey first.');
      if (!emailOtp && current.email_otp && await wouldRemoveLastMethod(db, userId, 'email')) return fail(c, 409, 'last_method', 'This is your only second step. Add another one, or turn off 2-Step Verification.');
      if (!passkey && current.passkey && await wouldRemoveLastMethod(db, userId, 'passkey')) return fail(c, 409, 'last_method', 'This is your only second step. Add another one, or turn off 2-Step Verification.');
      await db.prepare(`INSERT INTO auth_mfa_methods(user_id, email_otp, passkey, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET email_otp = excluded.email_otp, passkey = excluded.passkey, updated_at = excluded.updated_at`)
        .bind(userId, emailOtp ? 1 : 0, passkey ? 1 : 0, unix()).run();
      await audit(c, userId, 'mfa_methods_changed', { method: [emailOtp ? 'email' : '', passkey ? 'passkey' : ''].filter(Boolean).join('+') || 'none' });
      return c.json({ ok: true, email_otp: emailOtp, passkey }, 200, headers);
    }
    if (action === 'recovery-codes/regenerate') {
      const { codes, statements } = await newRecoveryCodes(db, userId);
      await db.batch(statements);
      await audit(c, userId, 'mfa_recovery_regenerated');
      return c.json({ ok: true, recovery_codes: codes }, 200, headers);
    }
    if (action === 'enable') return enable(c, db, userId, sessionId, false);
    if (action === 'disable') {
      const current = await methodsFor(db, userId);
      if (!current.enabled) return fail(c, 409, 'mfa_state_conflict', '2-Step Verification is already off.');
      await db.batch([
        db.prepare('DELETE FROM auth_mfa_state WHERE user_id = ?').bind(userId),
        db.prepare('DELETE FROM auth_mfa_recovery WHERE user_id = ?').bind(userId),
      ]);
      await audit(c, userId, 'mfa_disabled');
      return c.json({ ok: true }, 200, headers);
    }
    return fail(c, 404, 'not_found', 'Not found.');
  });

  /** Turns 2-Step Verification on with at least one configured method. Other sessions are signed out. */
  async function enable(c: any, db: any, userId: string, sessionId: string, legacy: boolean) {
    const m = await methodsFor(db, userId);
    if (m.enabled) return fail(c, 409, 'mfa_state_conflict', '2-Step Verification is already on.');
    if (m.configured === 0) return fail(c, 409, 'method_required', 'Set up at least one second step first: a passkey, an authenticator app or email codes.');
    const recovery = m.recovery_remaining > 0 ? null : await newRecoveryCodes(db, userId);
    await db.batch([
      db.prepare('INSERT INTO auth_mfa_state (user_id, enabled_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING').bind(userId, unix()),
      db.prepare("UPDATE auth_sessions SET mfa_verified = 1, mfa_method = COALESCE(mfa_method, 'reauth') WHERE id = ? AND user_id = ?").bind(sessionId, userId),
      ...(recovery ? recovery.statements : []),
      ...revokeOthers(db, userId, sessionId),
    ]);
    await extendSessionAfterVerification(c, sessionId, userId).catch(() => null);
    await audit(c, userId, 'mfa_enabled', { method: [m.passkey ? 'passkey' : '', m.authenticator ? 'authenticator' : '', m.email_otp ? 'email' : ''].filter(Boolean).join('+') });
    if (legacy) deps.clear(c);
    return c.json({ ok: true, enabled: true, recovery_codes: recovery?.codes || [] }, 200, headers);
  }
}
