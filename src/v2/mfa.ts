import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { base64url } from 'jose';
import { sealEmailJob, openEmailJob } from '../emailJobPayload';
import { resolveAppCallback } from '../appCallback';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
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

async function matchStep(c: any, userId: string, sealed: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const { secret } = await openEmailJob(c.env.AUTH_MFA_SECRET, `totp:${userId}`, sealed);
  const step = Math.floor(unix() / 30);
  const window = [step, step - 1, step + 1];
  const matches = await Promise.all(window.map(async value => (await totpAtStep(new Uint8Array(base64url.decode(secret)), value)) === code));
  return window[matches.indexOf(true)] ?? null;
}

async function attempt(db: any, userId: string) {
  const row = await db.prepare(`INSERT INTO auth_mfa_attempts VALUES (?, ?, 1)
    ON CONFLICT(user_id) DO UPDATE SET attempts = CASE WHEN window = excluded.window THEN attempts + 1 ELSE 1 END,
      window = excluded.window WHERE window <> excluded.window OR attempts < 8 RETURNING attempts`)
    .bind(userId, Math.floor(unix() / 300)).first();
  return Boolean(row);
}

async function factor(c: any, userId: string, method: string, code: string) {
  if (method === 'recovery' && /^[A-Za-z0-9_-]{22}$/.test(code)) {
    return Boolean(await c.env.DB.prepare('DELETE FROM auth_mfa_recovery WHERE user_id = ? AND code_hash = ? RETURNING user_id')
      .bind(userId, await digest(code)).first());
  }
  if (method !== 'totp') return false;
  const current = await c.env.DB.prepare('SELECT sealed_key FROM auth_mfa_totp WHERE user_id = ?').bind(userId).first();
  if (!current) return false;
  const step = await matchStep(c, userId, current.sealed_key, code);
  if (step === null) return false;
  return Boolean(await c.env.DB.prepare('UPDATE auth_mfa_totp SET last_step = ? WHERE user_id = ? AND last_step < ? AND sealed_key = ? RETURNING user_id')
    .bind(step, userId, step, current.sealed_key).first());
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

async function methodsFor(db: any, userId: string) {
  const row: any = await db.prepare(`SELECT m.email_otp, m.passkey, u.email, u.email_verified,
      (SELECT COUNT(*) FROM passkeys p WHERE p.uuid = u.uuid) AS passkeys,
      (SELECT COUNT(*) FROM auth_mfa_recovery r WHERE r.user_id = u.uuid) AS recovery_remaining
    FROM users u LEFT JOIN auth_mfa_methods m ON m.user_id = u.uuid WHERE u.uuid = ?`).bind(userId).first();
  const emailReady = Boolean(row?.email && row?.email_verified);
  return {
    email_otp: Boolean(row?.email_otp) && emailReady,
    passkey: Boolean(row?.passkey) && Number(row?.passkeys) > 0,
    email_available: emailReady,
    passkeys_registered: Number(row?.passkeys || 0),
    recovery_remaining: Number(row?.recovery_remaining || 0),
    email: emailReady ? String(row.email) : null,
  };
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
  if (c.env.AUTH_MFA_ENABLED !== 'true' || userId === 'admin') return false;
  const enrolled = await c.env.DB.prepare('SELECT 1 FROM auth_mfa_totp WHERE user_id = ?').bind(userId).first();
  if (!enrolled) return false;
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

const revoke = (db: any, user: string) => [
  db.prepare('UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL').bind(user),
  db.prepare('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE uuid = ? AND revoked_at IS NULL').bind(user),
];

type MfaDeps = {
  session(c: any): Promise<any>;
  issue(c: any, user: any, appId: string): Promise<{ token: string }>;
  clear(c: any): void;
  /** Queues an AuthCenter email (Cloudflare Email Service, noreply sender). */
  sendEmail?(c: any, to: string, template: string, payload: Record<string, unknown>): Promise<unknown>;
  /** The verified accounts origin used as the WebAuthn origin and RP ID. */
  rpOrigin?(c: any): Promise<string>;
};

export function registerMfa(app: Hono<any>, deps: MfaDeps) {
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
        const methods = ['totp', ...(available.passkey ? ['passkey'] : []), ...(available.email_otp ? ['email'] : []), 'recovery'];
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
        : await factor(c, challenge.user_id, method, String(input.code || '').trim());
      if (!proven) return fail(c, 400, 'invalid_code', 'The verification code is invalid or has already been used.');
      c[contextMethod] = method;
      const user = await db.prepare("SELECT * FROM users WHERE uuid = ? AND status = 'active'").bind(challenge.user_id).first();
      if (!user) return fail(c, 403, 'account_unavailable', 'This account is unavailable.');
      if (challenge.app_id !== 'auth-center') {
        const access = await db.prepare("SELECT 1 FROM user_apps ua JOIN apps a USING(app_id) WHERE ua.uuid=? AND ua.app_id=? AND ua.enabled=1 AND a.status='active'")
          .bind(user.uuid, challenge.app_id).first();
        if (!access) return fail(c, 403, 'app_unavailable', 'This application is unavailable.');
      }
      const consumed = await db.prepare('DELETE FROM auth_mfa_challenges WHERE challenge_hash = ? AND expires_at > ? RETURNING user_id').bind(tokenHash, unix()).first();
      if (!consumed) return fail(c, 401, 'challenge_expired', 'Sign in again to verify your account.');
      c[contextProof] = user.uuid;
      const session = await deps.issue(c, user, challenge.app_id);
      setCookie(c, challengeCookie, '', { ...cookieOptions, maxAge: 0 });
      let destination = `/user/${encodeURIComponent(user.uuid)}`;
      if (challenge.callback_url) {
        const registered = await db.prepare("SELECT callback_url, allow_cn_callback FROM apps WHERE app_id=? AND status='active'").bind(challenge.app_id).first();
        const callback = registered && resolveAppCallback(registered, challenge.callback_url);
        if (callback) {
          const next = new URL(callback.url);
          next.searchParams.set('token', session.token);
          destination = next.href;
        }
      }
      return c.json({ ok: true, redirect_to: destination }, 200, headers);
    }
    const session = await deps.session(c);
    const userId = session?.user?.uuid;
    const sessionId = session?.payload?.session_id;
    if (!userId || !sessionId || session.payload.session_kind !== 'durable' || session.user.status !== 'active') return fail(c, 401, 'unauthenticated', 'Sign in to manage account security.');
    const enabled = Boolean(await db.prepare('SELECT 1 FROM auth_mfa_totp WHERE user_id = ?').bind(userId).first());
    if (path === 'status' && !post) {
      if (!enabled) return c.json({ enabled }, 200, headers);
      const methods = await methodsFor(db, userId);
      return c.json({ enabled, totp: true, email_otp: methods.email_otp, passkey: methods.passkey, email_available: methods.email_available,
        passkeys_registered: methods.passkeys_registered, recovery_remaining: methods.recovery_remaining }, 200, headers);
    }
    if (!post) return fail(c, 405, 'method_not_allowed', 'Method not allowed.');
    if (!await attempt(db, userId)) return fail(c, 429, 'mfa_rate_limited', 'Try again in a few minutes.');
    if (enabled && (path === 'recovery-codes/regenerate' || path === 'methods')) {
      // Changing factors needs a fresh authenticator code; recovery codes cannot be used to mint new ones.
      if (input.method !== 'totp' || !await factor(c, userId, 'totp', String(input.code || '').trim())) {
        return fail(c, 400, 'invalid_code', 'Enter the current code from your authenticator.');
      }
      if (path === 'recovery-codes/regenerate') {
        const codes = Array.from({ length: 10 }, () => random(16));
        const hashes = await Promise.all(codes.map(digest));
        await db.batch([
          db.prepare('DELETE FROM auth_mfa_recovery WHERE user_id = ?').bind(userId),
          ...hashes.map(hash => db.prepare('INSERT INTO auth_mfa_recovery(user_id, code_hash) VALUES (?, ?)').bind(userId, hash)),
        ]);
        return c.json({ ok: true, recovery_codes: codes }, 200, headers);
      }
      const current = await methodsFor(db, userId);
      const emailOtp = typeof input.email_otp === 'boolean' ? input.email_otp : current.email_otp;
      const passkey = typeof input.passkey === 'boolean' ? input.passkey : current.passkey;
      if (emailOtp && !current.email_available) return fail(c, 409, 'verified_email_required', 'Verify your email address before enabling email codes.');
      if (passkey && current.passkeys_registered === 0) return fail(c, 409, 'passkey_required', 'Register a passkey before using it for verification.');
      await db.prepare(`INSERT INTO auth_mfa_methods(user_id, email_otp, passkey, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET email_otp = excluded.email_otp, passkey = excluded.passkey, updated_at = excluded.updated_at`)
        .bind(userId, emailOtp ? 1 : 0, passkey ? 1 : 0, unix()).run();
      return c.json({ ok: true, email_otp: emailOtp, passkey }, 200, headers);
    }
    if (path === 'disable' && enabled) {
      if (!await factor(c, userId, input.method, String(input.code || '').trim())) return fail(c, 400, 'invalid_code', 'The verification code is invalid or has already been used.');
      await db.batch([db.prepare('DELETE FROM auth_mfa_totp WHERE user_id = ?').bind(userId), ...revoke(db, userId)]);
      deps.clear(c);
      return c.json({ ok: true }, 200, headers);
    }
    if (enabled || !['enrollment', 'enrollment/confirm'].includes(path)) return fail(c, 409, 'mfa_state_conflict', 'Check your current security settings.');
    const recent = await db.prepare(`SELECT 1 FROM auth_sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL
      AND unixepoch(created_at) > unixepoch() - 600`).bind(sessionId,userId).first();
    if (!recent) return fail(c, 403, 'recent_signin_required', 'Sign out and sign in again before enrolling.');
    if (path === 'enrollment') {
      const bytes = crypto.getRandomValues(new Uint8Array(20));
      const key = await sealEmailJob(c.env.AUTH_MFA_SECRET, `totp:${userId}`, { secret: base64url.encode(bytes) });
      await db.prepare(`INSERT INTO auth_mfa_enrollments VALUES (?, ?, ?, ?, ?, NULL)
        ON CONFLICT(user_id) DO UPDATE SET session_id=excluded.session_id,enrollment_id=excluded.enrollment_id,
        sealed_key=excluded.sealed_key,expires_at=excluded.expires_at,verified_step=NULL`)
        .bind(userId,sessionId,random(16),key,unix()+300).run();
      const secret = encodeBase32(bytes);
      const account = encodeURIComponent(session.user.username || userId);
      return c.json({secret,otpauth_uri:`otpauth://totp/Aryuki:${account}?secret=${secret}&issuer=Aryuki&digits=6&period=30`}, 200, headers);
    }
    const pending = await db.prepare('SELECT * FROM auth_mfa_enrollments WHERE user_id=? AND session_id=? AND expires_at > ?')
      .bind(userId,sessionId,unix()).first();
    if (!pending) return fail(c, 409, 'enrollment_expired', 'Start enrollment again.');
    const step = await matchStep(c,userId,pending.sealed_key,String(input.code || ''));
    if (step === null) return fail(c, 400, 'invalid_code', 'Enter the current code from your authenticator.');
    const codes = Array.from({length:10}, () => random(16));
    const hashes = await Promise.all(codes.map(digest));
    const [claimed] = await db.batch([
      db.prepare(`UPDATE auth_mfa_enrollments SET verified_step=? WHERE enrollment_id=? AND expires_at > ? AND verified_step IS NULL`)
        .bind(step,pending.enrollment_id,unix()),
      db.prepare('INSERT INTO auth_mfa_totp SELECT user_id,sealed_key,verified_step FROM auth_mfa_enrollments WHERE enrollment_id=? AND verified_step=?')
        .bind(pending.enrollment_id,step),
      ...hashes.map(hash => db.prepare('INSERT INTO auth_mfa_recovery(user_id,code_hash) SELECT user_id,? FROM auth_mfa_enrollments WHERE enrollment_id=? AND verified_step=?')
        .bind(hash,pending.enrollment_id,step)),
      db.prepare('DELETE FROM auth_mfa_enrollments WHERE enrollment_id=? AND verified_step=?').bind(pending.enrollment_id,step),
      ...revoke(db,userId),
    ]);
    if (!claimed.meta.changes) return fail(c, 409, 'enrollment_expired', 'Start enrollment again.');
    deps.clear(c);
    return c.json({ ok: true, recovery_codes: codes }, 200, headers);
  });
}
