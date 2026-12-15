import { getCookie, setCookie } from 'hono/cookie';
import { generateJWT, verifyJWT } from './auth';
import { requireSecondFactor, verifiedMfaMethod } from './v2/mfa';
import { parseClientEnv } from './clientEnv';
import { rememberSignedInAccount } from './multiAccount';
import { HTTPException } from 'hono/http-exception';
import { recordVerification, signInProof } from './trust';
import { assessRisk, restrictionFor } from './risk';

const ACCESS_MAX = 3600;
// A session lasts at most 7 days from the most recent identity check (sign-in, password, email code, passkey or 2-step).
export const SESSION_MAX_DAYS = 7;
const REFRESH_MAX = SESSION_MAX_DAYS * 86400;
const accountsAudience = 'auth-center';

export function sessionIssuer(c: any) {
  return c.env.AUTH_V2_ISSUER || c.env.SITE_URL || new URL(c.req.url).origin;
}

// Only the explicit legacy upgrade endpoint can accept this pre-V2 format.
export async function eligibleLegacyDevice(c: any, payload: any) {
  if (!payload || ['session_kind','purpose','iss','aud','action','challenge','identity_type','test_session']
      .some(key => payload[key] !== undefined) || payload.sub === 'admin'
      || typeof payload.sub !== 'string' || !payload.sub || payload.sub !== payload.uuid
      || typeof payload.session_id !== 'string' || !payload.session_id) return false;
  const device = await c.env.DB.prepare(`SELECT u.role FROM user_sessions d JOIN users u ON u.uuid=d.uuid
    WHERE d.session_id=? AND d.uuid=? AND d.revoked_at IS NULL AND unixepoch(d.expires_at)>unixepoch()
      AND u.status='active' AND NOT EXISTS (SELECT 1 FROM auth_sessions s WHERE s.id=d.session_id)`)
    .bind(payload.session_id,payload.sub).first();
  return Boolean(device && device.role === payload.role);
}

export function signDurableSession(c: any, payload: any, userId: string, sessionId: string) {
  return generateJWT({
    ...payload, sub: userId, uuid: userId, session_id: sessionId, session_kind: 'durable',
    purpose: userId === 'admin' ? 'accounts_admin_session' : 'accounts_user_session',
    iss: sessionIssuer(c), aud: accountsAudience, iat: Math.floor(Date.now() / 1000),
  }, c.env.JWT_SECRET, accessSeconds(c) / 86400);
}

export function accessSeconds(c: any) {
  const configured = Number(c.env.ACCESS_TOKEN_TTL_SECONDS || ACCESS_MAX);
  return Math.max(900, Math.min(ACCESS_MAX, Number.isFinite(configured) ? configured : ACCESS_MAX));
}

export function refreshSeconds(c: any, days?: number) {
  const configured = Number(c.env.REFRESH_TOKEN_TTL_SECONDS || REFRESH_MAX);
  const global = Math.max(86400, Math.min(REFRESH_MAX, Number.isFinite(configured) ? configured : REFRESH_MAX));
  const account = Number(days);
  return Number.isFinite(account) && account > 0 ? Math.min(global, Math.round(account * 86400)) : global;
}

export async function hashRefresh(c: any, token: string) {
  const data = new TextEncoder().encode(`${c.env.PASSWORD_PEPPER || ''}:${token}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function clearSessionCookies(c: any) {
  for (const name of ['sso_session', 'auth_refresh']) {
    setCookie(c, name, '', { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 0 });
  }
}

export function setAccessCookie(c: any, token: string) {
  setCookie(c, 'sso_session', token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: accessSeconds(c) });
}

function setRefreshCookie(c: any, token: string, seconds: number) {
  setCookie(c, 'auth_refresh', token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: seconds });
}

export async function recordSessionApp(c: any, sessionId: string, userId: string, appId: string) {
  const now = new Date().toISOString();
  await c.env.DB.prepare(`INSERT INTO session_app_activity (session_id, user_id, app_id, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, app_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`)
    .bind(sessionId, userId, appId, now, now).run();
}

export async function issueDurableSession(c: any, user: any, payload: any, appId = 'auth-center', callback?: string) {
  const userId = user.uuid || user.id;
  const admin = userId === 'admin';
  // An administrator can pause sign-in (all) or App access (apps) for an account under review.
  const restriction = admin ? 'none' : await restrictionFor(c.env.DB, userId);
  if (restriction === 'all' || (restriction === 'apps' && appId !== 'auth-center')) {
    throw new HTTPException(403, { res: c.json({ ok: false, code: 'account_restricted', error: 'Signing in is temporarily paused for this account. Contact support.',
      message: 'Signing in is temporarily paused for this account. Contact support.' }, 403, { 'Cache-Control': 'no-store' }) });
  }
  const mfaVerified = await requireSecondFactor(c, userId, appId, callback);
  const sessionId = crypto.randomUUID();
  const refresh = crypto.randomUUID() + crypto.randomUUID();
  const ttl = refreshSeconds(c, user.cookie_expiry_days);
  const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  const hash = await hashRefresh(c, refresh);
  const agent = c.req.header('User-Agent') || '';
  const ip = c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || '';
  const ipHash = ip ? await hashRefresh(c, ip) : null;
  if (admin) {
    await c.env.DB.prepare(`INSERT INTO admin_auth_sessions (id, refresh_token_hash, user_agent, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)`).bind(sessionId, hash, agent, new Date().toISOString(), expiresAt).run();
  } else {
    await c.env.DB.prepare(`INSERT INTO auth_sessions (id, user_id, refresh_token_hash, user_agent, ip_hash, created_at, expires_at${mfaVerified ? ', mfa_verified, mfa_method' : ''})
      VALUES (?, ?, ?, ?, ?, ?, ?${mfaVerified ? ', 1, ?' : ''})`).bind(sessionId, userId, hash, agent, ipHash, new Date().toISOString(), expiresAt,
      ...(mfaVerified ? [verifiedMfaMethod(c)] : [])).run();
    await c.env.DB.prepare(`INSERT INTO user_sessions (session_id, uuid, username, ip_address, user_agent, browser, device_type, app_id, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(sessionId, userId, user.username, ip || null,
      agent, parseClientEnv(agent).browser, parseClientEnv(agent).deviceType, appId, expiresAt).run();
  }
  await recordSessionApp(c, sessionId, userId, appId);
  // A credential sign-in (or a completed second step) counts as a fresh "Verify it's you" for this session.
  const proof = mfaVerified ? 'mfa' : signInProof(c);
  if (proof) await recordVerification(c.env.DB, sessionId, userId, proof).catch(() => null);
  if (!admin) await assessRisk(c, userId, sessionId, 'signin');
  // Must run before the new cookies replace the previous account's, so that account stays switchable.
  if (!admin) await rememberSignedInAccount(c, sessionId, userId).catch(() => null);
  const token = await signDurableSession(c, payload, userId, sessionId);
  setRefreshCookie(c, refresh, ttl);
  setAccessCookie(c, token);
  return { token, sessionId };
}

/**
 * Restarts a session's lifetime after the person proves who they are inside it (password, email code, passkey or
 * 2-step). The new end is that moment plus the account's session length, at most 7 days; it never shortens a session
 * and never revives an ended one.
 */
export async function extendSessionAfterVerification(c: any, sessionId: string, userId: string) {
  if (!sessionId) return;
  const admin = userId === 'admin';
  const account: any = admin ? null : await c.env.DB.prepare('SELECT cookie_expiry_days FROM users WHERE uuid = ?').bind(userId).first();
  const ttl = refreshSeconds(c, admin ? Number(c.env.ADMIN_COOKIE_EXPIRY_DAYS || SESSION_MAX_DAYS) : account?.cookie_expiry_days);
  const now = new Date().toISOString();
  const until = new Date(Date.now() + ttl * 1000).toISOString();
  const table = admin ? 'admin_auth_sessions' : 'auth_sessions';
  const result = await c.env.DB.prepare(`UPDATE ${table} SET expires_at = ? WHERE id = ? ${admin ? '' : 'AND user_id = ?'}
      AND revoked_at IS NULL AND expires_at > ? AND expires_at < ?`)
    .bind(until, sessionId, ...(admin ? [] : [userId]), now, until).run();
  if (!Number(result.meta?.changes || 0)) return;
  if (!admin) {
    await c.env.DB.prepare('UPDATE user_sessions SET expires_at = ? WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL')
      .bind(until, sessionId, userId).run();
  }
  // The browser's refresh cookie for this session must live as long as the session itself.
  const refresh = getCookie(c, 'auth_refresh');
  if (!refresh) return;
  const hash = await hashRefresh(c, refresh);
  const own = await c.env.DB.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND (refresh_token_hash = ? OR previous_refresh_token_hash = ?)`)
    .bind(sessionId, hash, hash).first();
  if (own) setRefreshCookie(c, refresh, ttl);
}

/**
 * After an administrator changes an account's session length, every live session of that account ends that many days
 * after its own latest sign-in or identity check (capped at 7). A session whose new end has already passed ends now.
 */
export async function applySessionLength(c: any, userId: string, days: number) {
  const length = refreshSeconds(c, days) * 1000;
  const nowMs = Date.now();
  const { results } = await c.env.DB.prepare(`SELECT s.id, s.created_at, v.verified_at FROM auth_sessions s
      LEFT JOIN auth_session_verifications v ON v.session_id = s.id AND v.user_id = s.user_id
    WHERE s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?`).bind(userId, new Date(nowMs).toISOString()).all();
  let ended = 0;
  for (const row of (results || []) as any[]) {
    const lastCheck = Math.max(Date.parse(row.created_at) || 0, Number(row.verified_at || 0) * 1000);
    const end = Math.max(nowMs, lastCheck + length);
    if (end <= nowMs) ended++;
    const iso = new Date(end).toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE auth_sessions SET expires_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(iso, row.id, userId),
      c.env.DB.prepare('UPDATE user_sessions SET expires_at = ? WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL').bind(iso, row.id, userId),
    ]);
  }
  return { sessions: (results || []).length, ended };
}

export async function findRefreshSession(c: any) {
  const refresh = getCookie(c, 'auth_refresh');
  if (!refresh) return null;
  const hash = await hashRefresh(c, refresh);
  const now = new Date().toISOString();
  for (const admin of [false, true]) {
    const table = admin ? 'admin_auth_sessions' : 'auth_sessions';
    const row: any = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE (refresh_token_hash = ? OR (previous_refresh_token_hash = ? AND previous_refresh_until > ?)) AND revoked_at IS NULL AND expires_at > ? LIMIT 1`)
      .bind(hash, hash, now, now).first();
    if (row) return { row, admin, hash, refresh };
  }
  return null;
}

export async function rotateRefreshSession(c: any, found: NonNullable<Awaited<ReturnType<typeof findRefreshSession>>>) {
  if (found.row.refresh_token_hash !== found.hash) return;
  const fresh = crypto.randomUUID() + crypto.randomUUID();
  const nextHash = await hashRefresh(c, fresh);
  const table = found.admin ? 'admin_auth_sessions' : 'auth_sessions';
  const grace = new Date(Date.now() + 15000).toISOString();
  const result = await c.env.DB.prepare(`UPDATE ${table} SET refresh_token_hash = ?, previous_refresh_token_hash = ?, previous_refresh_until = ? WHERE id = ? AND refresh_token_hash = ? AND revoked_at IS NULL`)
    .bind(nextHash, found.hash, grace, found.row.id, found.hash).run();
  if (Number(result.meta?.changes || 0) > 0) setRefreshCookie(c, fresh, Math.max(1, Math.floor((Date.parse(found.row.expires_at) - Date.now()) / 1000)));
}

export async function durableSessionActive(c: any, payload: any) {
  if (!payload || payload.session_kind !== 'durable' || payload.identity_type !== undefined
      || payload.test_session !== undefined || payload.action !== undefined || payload.challenge !== undefined
      || typeof payload.session_id !== 'string' || !payload.session_id
      || typeof payload.sub !== 'string' || !payload.sub || payload.uuid !== payload.sub) return false;
  const admin = payload.sub === 'admin';
  const purpose = admin ? 'accounts_admin_session' : 'accounts_user_session';
  // Prior V2 durable tokens retained their DB session ID but lacked the envelope.
  // Accept that version only when all envelope claims are absent and the session is live.
  if ((payload.purpose !== undefined || payload.iss !== undefined || payload.aud !== undefined)
      && (payload.purpose !== purpose || payload.iss !== sessionIssuer(c) || payload.aud !== accountsAudience)) return false;
  if (admin && payload.role !== 'admin') return false;
  const table = admin ? 'admin_auth_sessions' : 'auth_sessions';
  const row: any = await c.env.DB.prepare(`SELECT id FROM ${table} WHERE id = ? ${admin ? '' : 'AND user_id = ?'} AND revoked_at IS NULL AND expires_at > ?`)
    .bind(...(admin ? [payload.session_id, new Date().toISOString()] : [payload.session_id, payload.sub || payload.uuid, new Date().toISOString()])).first();
  if (!row) return false;
  if (!admin) {
    const session: any = await c.env.DB.prepare(`SELECT u.role FROM user_sessions d
      JOIN users u ON u.uuid = d.uuid
      WHERE d.session_id = ? AND d.uuid = ? AND d.revoked_at IS NULL AND d.expires_at > ? AND u.status = 'active'`)
      .bind(payload.session_id, payload.sub, new Date().toISOString()).first();
    if (!session || (payload.role !== undefined && session.role !== payload.role)) return false;
  }
  return true;
}

export async function authenticateAdministrator(c: any) {
  const auth = c.req.header('Authorization') || '';
  try {
    if (auth.startsWith('Basic ')) {
      const raw = atob(auth.slice(6));
      const split = raw.indexOf(':');
      const password = c.env.ADMIN_PASSWORD_SECRET || (c.env.ENVIRONMENT !== 'production' ? c.env.ADMIN_PASSWORD : '');
      if (split > 0 && password && raw.slice(0, split) === c.env.ADMIN_USERNAME && raw.slice(split + 1) === password) {
        return { sub:'admin', uuid:'admin', username:c.env.ADMIN_USERNAME, role:'admin', admin_scope:'admin' };
      }
      return null;
    }
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : !auth ? getCookie(c,'sso_session') : undefined;
    if (!token) return null;
    const payload = await verifyJWT(token,c.env.JWT_SECRET);
    if (payload.role === 'admin') return await durableSessionActive(c,payload) ? { ...payload, admin_scope:'admin' } : null;
    // A manager: an ordinary user with an active, time-limited delegation. Their role stays 'user' outside the dashboard.
    if (!payload.sub || payload.sub === 'admin' || payload.identity_type === 'test') return null;
    const delegation: any = await c.env.DB.prepare(`SELECT d.expires_at FROM admin_delegations d JOIN users u ON u.uuid = d.user_id
      WHERE d.user_id = ? AND d.revoked_at IS NULL AND d.expires_at > ? AND u.status = 'active'`).bind(payload.sub, Math.floor(Date.now() / 1000)).first().catch(() => null);
    if (!delegation) return null;
    return await durableSessionActive(c,payload) ? { ...payload, admin_scope:'manager', manager_until: Number(delegation.expires_at) } : null;
  } catch {
    return null;
  }
}

export async function revokeDurableSession(c: any, sessionId: string) {
  const now = new Date().toISOString();
  await c.env.DB.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, sessionId).run();
  await c.env.DB.prepare('UPDATE admin_auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, sessionId).run();
  await c.env.DB.prepare('UPDATE user_sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL').bind(now, sessionId).run();
}
