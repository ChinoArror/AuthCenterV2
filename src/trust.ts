import type { Hono } from 'hono';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { assessRisk, currentRisk, type RiskLevel } from './risk';
import { bump } from './humanCheck';
import { checkAuthenticator, methodsFor } from './v2/mfa';
import { extendSessionAfterVerification } from './durableSession';

// Trust-based re-verification ("Verify it's you").
//
// Sensitive actions (linking sign-in providers, changing the email address, 2-Step Verification, authenticator and
// passkey changes) no longer ask for a password on the same page. The server decides whether the session is trusted:
// it must have proved who it is recently (sign-in or an explicit check), with a method strong enough for the
// account's current risk level. Otherwise the action answers 403 reauth_required and the client opens the
// "Verify it's you" page, then returns.

export type ProofMethod = 'password' | 'passkey' | 'oauth' | 'email_code' | 'mfa' | 'totp';
const proofKey = Symbol('sign-in-proof');
const STRENGTH: Record<string, number> = { passkey: 3, mfa: 3, totp: 3, password: 2, oauth: 2, email_code: 1 };
/** Trust window (seconds) and minimum method strength per risk level. */
const POLICY: Record<RiskLevel, { window: number; strength: number }> = {
  low: { window: 600, strength: 1 }, elevated: { window: 300, strength: 2 }, high: { window: 120, strength: 3 },
};
const unix = () => Math.floor(Date.now() / 1000);
const noStore = { 'Cache-Control': 'no-store' };
const enc = new TextEncoder();
const hex = async (v: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(v))), (b) => b.toString(16).padStart(2, '0')).join('');

/** Called by credential sign-in paths before issuing a session; the session then counts as freshly verified. */
export function markSignInProof(c: any, method: ProofMethod) { c[proofKey] = method; }
export function signInProof(c: any): ProofMethod | null { return c[proofKey] ?? null; }

export async function recordVerification(db: any, sessionId: string, userId: string, method: ProofMethod) {
  await db.prepare(`INSERT INTO auth_session_verifications (session_id, user_id, method, verified_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET user_id = excluded.user_id, method = excluded.method, verified_at = excluded.verified_at`)
    .bind(sessionId, userId, method, unix()).run();
}

type Identity = { userId: string; sessionId: string; email: string | null; emailVerified: boolean; name: string };

type TrustDeps = {
  userIdentity(c: any): Promise<Identity | null>;
  adminIdentity(c: any): Promise<Identity | null>;
  verifyPassword(c: any, userId: string, password: string): Promise<boolean>;
  hasPassword(c: any, userId: string): Promise<boolean>;
  sendEmail(c: any, to: string, template: string, payload: Record<string, unknown>): Promise<unknown>;
  rpOrigin(c: any): Promise<string>;
  audit(c: any, actor: string, event: string, detail: Record<string, unknown>, success: boolean): Promise<void>;
};

let deps: TrustDeps | null = null;

async function availableMethods(c: any, id: Identity) {
  const db = c.env.DB;
  const admin = id.userId === 'admin';
  const passkeys: any = await db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE uuid = ?').bind(id.userId).first();
  const totp = admin ? await db.prepare("SELECT 1 FROM admin_mfa_totp WHERE id = 'admin'").first()
    : await db.prepare('SELECT 1 FROM auth_mfa_totp WHERE user_id = ?').bind(id.userId).first();
  const methods: string[] = [];
  if (Number(passkeys?.n || 0) > 0) methods.push('passkey');
  if (totp) methods.push('totp');
  if (await deps!.hasPassword(c, id.userId)) methods.push('password');
  if (id.email && id.emailVerified) methods.push('email');
  return methods;
}

/**
 * The account's own 2-Step Verification methods, in verify-panel names. Empty when 2-Step Verification is off.
 * A re-verification with one of these proves the second factor, so the session counts as 2-step verified.
 */
export async function secondFactorMethods(db: any, userId: string): Promise<string[]> {
  const m = await methodsFor(db, userId);
  if (!m.enabled) return [];
  return [m.passkey ? 'passkey' : '', m.authenticator ? 'totp' : '', m.email_otp ? 'email' : ''].filter(Boolean);
}

/** Marks the session 2-step verified after a second-factor re-verification (used to unlock 2-step-only permissions). */
async function promoteSession(db: any, id: Identity, method: ProofMethod) {
  if (id.userId === 'admin') return false;
  const factors = await secondFactorMethods(db, id.userId);
  const name = method === 'email_code' ? 'email' : method;
  if (!factors.includes(name)) return false;
  const stored: Record<string, string> = { passkey: 'passkey', totp: 'totp', email: 'email' };
  await db.prepare('UPDATE auth_sessions SET mfa_verified = 1, mfa_method = ? WHERE id = ? AND user_id = ?').bind(stored[name], id.sessionId, id.userId).run();
  return true;
}

/** Whether this session may perform a sensitive action now, and what a check would require. */
export async function trustFor(c: any, id: Identity) {
  const db = c.env.DB;
  const risk = await currentRisk(db, id.userId);
  const methods = await availableMethods(c, id);
  const policy = { ...POLICY[risk.level] };
  // Accounts without a strong method can still verify with a password or linked provider at high risk.
  if (policy.strength === 3 && !methods.some((m) => m === 'passkey' || m === 'totp')) policy.strength = 2;
  const proof: any = await db.prepare('SELECT method, verified_at FROM auth_session_verifications WHERE session_id = ? AND user_id = ?')
    .bind(id.sessionId, id.userId).first();
  const age = proof ? unix() - Number(proof.verified_at) : Infinity;
  const trusted = !!proof && age <= policy.window && (STRENGTH[proof.method] || 0) >= policy.strength;
  const allowed = methods.filter((m) => (m === 'email' ? 1 : m === 'password' ? 2 : 3) >= policy.strength);
  return { trusted, expires_in: trusted ? policy.window - age : 0, methods: allowed, restriction: risk.restriction, strong_required: policy.strength === 3 };
}

/**
 * Gate for sensitive actions. Returns null to continue, or the response to send:
 * 423 action_restricted (an administrator paused security changes) or 403 reauth_required.
 */
export async function requireTrust(c: any, id: Identity, action: string): Promise<Response | null> {
  if (id.userId !== 'admin') await assessRisk(c, id.userId, id.sessionId, `sensitive:${action}`);
  const decision = await trustFor(c, id);
  if (decision.restriction === 'sensitive' || decision.restriction === 'all') {
    return c.json({ error: 'This change is paused to protect your account. Contact support if you need help.', code: 'action_restricted' }, 423, noStore);
  }
  if (decision.trusted) return null;
  return c.json({ error: 'Verify it’s you to continue.', code: 'reauth_required' }, 403, noStore);
}

/** Convenience for handlers that already hold { user, payload } from the cookie session. */
export function identityFromSession(s: any): Identity | null {
  if (!s?.user?.uuid || !s?.payload?.session_id) return null;
  return { userId: s.user.uuid, sessionId: s.payload.session_id, email: s.user.email || null, emailVerified: !!s.user.email_verified, name: s.user.name || s.user.username || '' };
}

const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(1, Math.min(6, name.length - 1)))}@${domain}`;
};
const sixDigits = () => {
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  for (;;) { const [v] = crypto.getRandomValues(new Uint32Array(1)); if (v < limit) return String(v % 1_000_000).padStart(6, '0'); }
};

/** Registers GET/POST <prefix>, <prefix>/password, /passkey/options, /passkey, /totp, /email/send, /email. */
function verifyRoutes(app: Hono<any>, prefix: string, identify: (c: any) => Promise<Identity | null>) {
  const who = async (c: any) => {
    const id = await identify(c);
    return id;
  };
  const unauth = (c: any) => c.json({ error: 'Sign in to continue.', code: 'authentication_required' }, 401, noStore);
  const sameOrigin = (c: any) => {
    const origin = c.req.header('Origin');
    return !origin || origin === new URL(c.req.url).origin || origin === (c.get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL);
  };

  async function succeed(c: any, id: Identity, method: ProofMethod) {
    await recordVerification(c.env.DB, id.sessionId, id.userId, method);
    await extendSessionAfterVerification(c, id.sessionId, id.userId).catch(() => null);
    await promoteSession(c.env.DB, id, method).catch(() => false);
    await deps!.audit(c, id.userId, 'reauth_success', { method }, true).catch(() => null);
    const decision = await trustFor(c, id);
    return c.json({ ok: true, trusted: decision.trusted, expires_in: decision.expires_in }, 200, noStore);
  }
  async function failed(c: any, id: Identity, method: string, message: string) {
    await deps!.audit(c, id.userId, 'reauth_failed', { method }, false).catch(() => null);
    if (id.userId !== 'admin') {
      const n: any = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM auth_audit_logs WHERE user_id = ? AND event_type = 'reauth_failed' AND created_at > ?`)
        .bind(id.userId, new Date(Date.now() - 3600e3).toISOString()).first().catch(() => null);
      if (Number(n?.n || 0) >= 3) await assessRisk(c, id.userId, id.sessionId, 'reauth_failed');
    }
    return c.json({ error: message, code: 'verification_failed' }, 400, noStore);
  }
  async function limited(c: any, id: Identity) {
    return (await bump(c.env.DB, `reauth:${id.userId}`, 300)) > 8;
  }

  app.get(prefix, async (c) => {
    const id = await who(c);
    if (!id) return unauth(c);
    const hint = id.email && id.emailVerified ? maskEmail(id.email) : null;
    // purpose=second_factor: only the account's own 2-Step Verification methods, for permissions that need 2-step sign-in.
    if (c.req.query('purpose') === 'second_factor') {
      const methods = await secondFactorMethods(c.env.DB, id.userId);
      const session: any = await c.env.DB.prepare('SELECT mfa_verified FROM auth_sessions WHERE id = ? AND user_id = ?').bind(id.sessionId, id.userId).first().catch(() => null);
      return c.json({ trusted: session?.mfa_verified === 1, expires_in: 0, methods, strong_required: true, email_hint: hint, name: id.name }, 200, noStore);
    }
    const decision = await trustFor(c, id);
    return c.json({ ...decision, email_hint: hint, name: id.name }, 200, noStore);
  });

  app.post(`${prefix}/passkey/options`, async (c) => {
    const id = await who(c);
    if (!id) return unauth(c);
    if (!sameOrigin(c)) return c.json({ error: 'Invalid request origin.', code: 'invalid_origin' }, 403, noStore);
    const db = c.env.DB;
    const { results } = await db.prepare('SELECT credential_id FROM passkeys WHERE uuid = ?').bind(id.userId).all();
    if (!results?.length) return c.json({ error: 'No passkey is registered.', code: 'method_unavailable' }, 409, noStore);
    const rpOrigin = await deps!.rpOrigin(c);
    const options = await generateAuthenticationOptions({ rpID: new URL(rpOrigin).hostname, userVerification: 'required',
      allowCredentials: results.map((r: any) => ({ id: r.credential_id })) });
    await db.prepare(`INSERT INTO auth_reauth_challenges (session_id, user_id, kind, value, attempts, sends, last_sent_at, expires_at) VALUES (?, ?, 'passkey', ?, 0, 1, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET user_id = excluded.user_id, kind = 'passkey', value = excluded.value, attempts = 0, sends = 1, last_sent_at = excluded.last_sent_at, expires_at = excluded.expires_at`)
      .bind(id.sessionId, id.userId, options.challenge, unix(), unix() + 300).run();
    return c.json(options, 200, noStore);
  });

  app.post(`${prefix}/email/send`, async (c) => {
    const id = await who(c);
    if (!id) return unauth(c);
    if (!sameOrigin(c)) return c.json({ error: 'Invalid request origin.', code: 'invalid_origin' }, 403, noStore);
    const decision = await trustFor(c, id);
    if (!decision.methods.includes('email') || !id.email) return c.json({ error: 'Choose another way to verify.', code: 'method_unavailable' }, 409, noStore);
    const db = c.env.DB;
    const existing: any = await db.prepare("SELECT sends, last_sent_at FROM auth_reauth_challenges WHERE session_id = ? AND kind = 'email' AND expires_at > ?").bind(id.sessionId, unix()).first();
    if (existing && unix() - Number(existing.last_sent_at) < 60) return c.json({ error: 'Wait a minute before requesting another code.', code: 'resend_too_soon' }, 429, noStore);
    if (existing && Number(existing.sends) >= 5) return c.json({ error: 'Too many codes were requested. Try again later.', code: 'code_limit' }, 429, noStore);
    if ((await bump(db, `reauth_email:${id.userId}`)) > 10) return c.json({ error: 'Too many codes were requested. Try again later.', code: 'code_limit' }, 429, noStore);
    const code = sixDigits();
    await db.prepare(`INSERT INTO auth_reauth_challenges (session_id, user_id, kind, value, attempts, sends, last_sent_at, expires_at) VALUES (?, ?, 'email', ?, 0, 1, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET user_id = excluded.user_id, kind = 'email', value = excluded.value, attempts = 0,
        sends = CASE WHEN auth_reauth_challenges.kind = 'email' THEN auth_reauth_challenges.sends + 1 ELSE 1 END, last_sent_at = excluded.last_sent_at, expires_at = excluded.expires_at`)
      .bind(id.sessionId, id.userId, await hex(`reauth:${id.sessionId}:${code}`), unix(), unix() + 600).run();
    await deps!.sendEmail(c, id.email, 'verify_code', { code, expire_minutes: 10 });
    return c.json({ ok: true, email_hint: maskEmail(id.email), expires_in: 600 }, 200, noStore);
  });

  // Registered last so that /passkey/options and /email/send are never taken for a method.
  app.post(`${prefix}/:method{password|totp|email|passkey}`, async (c) => {
    const id = await who(c);
    if (!id) return unauth(c);
    if (!sameOrigin(c)) return c.json({ error: 'Invalid request origin.', code: 'invalid_origin' }, 403, noStore);
    const method = c.req.param('method');
    const decision = await trustFor(c, id);
    if (!decision.methods.includes(method)) return c.json({ error: 'Choose another way to verify.', code: 'method_unavailable' }, 409, noStore);
    if (await limited(c, id)) return c.json({ error: 'Too many attempts. Try again in a few minutes.', code: 'rate_limited' }, 429, noStore);
    const body: any = await c.req.json().catch(() => ({}));
    const db = c.env.DB;
    if (method === 'password') {
      return await deps!.verifyPassword(c, id.userId, String(body.password || ''))
        ? succeed(c, id, 'password') : failed(c, id, method, 'Wrong password. Try again.');
    }
    if (method === 'totp') {
      return await checkAuthenticator(c, id.userId, String(body.code || '').trim())
        ? succeed(c, id, 'totp') : failed(c, id, method, 'Wrong code. Try again.');
    }
    if (method === 'email') {
      const code = String(body.code || '').trim();
      const row: any = await db.prepare(`UPDATE auth_reauth_challenges SET attempts = attempts + 1 WHERE session_id = ? AND user_id = ? AND kind = 'email'
        AND expires_at > ? AND attempts < 5 RETURNING value`).bind(id.sessionId, id.userId, unix()).first();
      if (!row || !/^\d{6}$/.test(code) || row.value !== await hex(`reauth:${id.sessionId}:${code}`)) return failed(c, id, method, 'Wrong or expired code. Try again.');
      await db.prepare('DELETE FROM auth_reauth_challenges WHERE session_id = ?').bind(id.sessionId).run();
      return succeed(c, id, 'email_code');
    }
    // passkey
    const pending: any = await db.prepare(`DELETE FROM auth_reauth_challenges WHERE session_id = ? AND user_id = ? AND kind = 'passkey' AND expires_at > ? RETURNING value`)
      .bind(id.sessionId, id.userId, unix()).first();
    const response = body.response;
    if (!pending || !response || typeof response.id !== 'string') return failed(c, id, method, 'Passkey check expired. Try again.');
    const record: any = await db.prepare('SELECT credential_id, public_key, counter FROM passkeys WHERE credential_id = ? AND uuid = ?').bind(response.id, id.userId).first();
    if (!record) return failed(c, id, method, 'That passkey belongs to another account.');
    try {
      const rpOrigin = await deps!.rpOrigin(c);
      const result = await verifyAuthenticationResponse({ response, expectedChallenge: pending.value, expectedOrigin: rpOrigin, expectedRPID: new URL(rpOrigin).hostname,
        credential: { id: record.credential_id, publicKey: isoBase64URL.toBuffer(record.public_key), counter: record.counter }, requireUserVerification: true });
      if (!result.verified) return failed(c, id, method, 'The passkey could not be verified.');
      await db.prepare('UPDATE passkeys SET counter = ? WHERE credential_id = ?').bind(result.authenticationInfo.newCounter, record.credential_id).run();
      return succeed(c, id, 'passkey');
    } catch { return failed(c, id, method, 'The passkey could not be verified.'); }
  });
}

export function registerTrust(app: Hono<any>, d: TrustDeps) {
  deps = d;
  verifyRoutes(app, '/api/user/verify', d.userIdentity);
  // '/admin/*' is behind the administrator guard.
  verifyRoutes(app, '/admin/verify', d.adminIdentity);
}

/** For other modules: the configured identity resolvers. */
export const trustIdentity = {
  user: (c: any) => deps!.userIdentity(c),
  admin: (c: any) => deps!.adminIdentity(c),
};
