import type { Hono } from 'hono';
import { deviceLabel, parseClientEnv } from './clientEnv';
import { requestIpPrefix } from './auditIp';

// Account Security: session overview, revocation (single session, device, everywhere),
// the security event timeline and administrator-assisted MFA reset.
// Every mutation is scoped server-side to the authenticated owner (or an administrator) and audited.

type Deps = {
  // Returns { payload, user, session } for a signed-in end user, or null.
  userSession(c: any): Promise<any>;
  // Queues a notice email; suppression and the domain policy are applied by the delivery pipeline.
  notify(c: any, to: string, template: string, payload: Record<string, unknown>): Promise<unknown>;
  // Clears the caller's own cookies after the current session is revoked.
  clearCookies(c: any): void;
};

const noStore = { 'Cache-Control': 'no-store' };
const nowIso = () => new Date().toISOString();
const unix = () => Math.floor(Date.now() / 1000);

async function sha256(input: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function clientIp(c: any) {
  return c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || '';
}

export async function securityAudit(c: any, actor: string, event: string, detail: Record<string, unknown>, success = true) {
  const ip = clientIp(c);
  await c.env.DB.prepare(`INSERT INTO auth_audit_logs (id, user_id, event_type, ip_hash, ip_prefix, user_agent, success, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), actor, event, ip ? await sha256(`${c.env.PASSWORD_PEPPER || ''}:${ip}`) : null, requestIpPrefix(c),
      c.req.header('User-Agent') || '', success ? 1 : 0, JSON.stringify(detail), nowIso()).run();
}

// A device groups the owner's sessions by browser, operating system and form factor.
// The key is a per-user hash, so it cannot be used to address another user's sessions.
async function deviceKey(userId: string, userAgent: string | null) {
  const env = parseClientEnv(userAgent);
  return (await sha256(`${userId}|${env.browser}|${env.os}|${env.deviceType}`)).slice(0, 24);
}

function sessionStatus(row: any) {
  if (row.revoked_at) return 'revoked';
  if (Date.parse(row.expires_at) <= Date.now()) return 'expired';
  return 'active';
}

// Revokes central sessions and the App grants bound to them. Grants first, so no refresh can slip between.
export function revokeStatements(db: any, userId: string, sessionIds: string[] | 'all', exceptId?: string) {
  const at = nowIso();
  if (sessionIds === 'all') {
    const except = exceptId ? ' AND id <> ?' : '';
    const exceptSession = exceptId ? ' AND session_id <> ?' : '';
    const extra = exceptId ? [exceptId] : [];
    return [
      db.prepare(`UPDATE auth_v2_grants SET revoked_at = ? WHERE revoked_at IS NULL AND device_kind = 'user'
        AND device_id IN (SELECT id FROM auth_sessions WHERE user_id = ?${except})`).bind(unix(), userId, ...extra),
      db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL${except}`).bind(at, userId, ...extra),
      db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE uuid = ? AND revoked_at IS NULL${exceptSession}`).bind(at, userId, ...extra),
    ];
  }
  return sessionIds.flatMap((id) => [
    db.prepare(`UPDATE auth_v2_grants SET revoked_at = ? WHERE revoked_at IS NULL AND device_kind = 'user' AND device_id = ?
      AND device_id IN (SELECT id FROM auth_sessions WHERE user_id = ?)`).bind(unix(), id, userId),
    db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(at, id, userId),
    db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL').bind(at, id, userId),
  ]);
}

async function sessionOverview(c: any, userId: string, currentId: string | null) {
  const db = c.env.DB;
  const { results: rows } = await db.prepare(`SELECT session_id, login_at, last_seen_at, ip_address, user_agent, app_id, expires_at, revoked_at
    FROM user_sessions WHERE uuid = ? ORDER BY COALESCE(revoked_at, '9999') DESC, last_seen_at DESC LIMIT 100`).bind(userId).all();
  const { results: activity } = await db.prepare(`SELECT a.session_id, a.app_id, a.last_seen_at, COALESCE(p.app_name, a.app_id) AS app_name
    FROM session_app_activity a LEFT JOIN apps p ON p.app_id = a.app_id WHERE a.user_id = ? ORDER BY a.last_seen_at DESC`).bind(userId).all();
  const { results: grants } = await db.prepare(`SELECT g.device_id, g.app_id FROM auth_v2_grants g
    JOIN auth_sessions s ON s.id = g.device_id WHERE s.user_id = ? AND g.device_kind = 'user' AND g.revoked_at IS NULL AND g.expires_at > ?`)
    .bind(userId, unix()).all();
  const appsBySession = new Map<string, { app_id: string; name: string; last_seen_at: string; connected: boolean }[]>();
  for (const a of activity || []) {
    const list = appsBySession.get(a.session_id) || [];
    list.push({ app_id: a.app_id, name: a.app_name, last_seen_at: a.last_seen_at, connected: false });
    appsBySession.set(a.session_id, list);
  }
  for (const g of grants || []) {
    const list = appsBySession.get(g.device_id) || [];
    const hit = list.find((x) => x.app_id === g.app_id);
    if (hit) hit.connected = true; else list.push({ app_id: g.app_id, name: g.app_id, last_seen_at: '', connected: true });
    appsBySession.set(g.device_id, list);
  }
  const sessions = await Promise.all((rows || []).map(async (r: any) => {
    const env = parseClientEnv(r.user_agent);
    return {
      session_id: r.session_id,
      current: r.session_id === currentId,
      status: sessionStatus(r),
      ip_address: r.ip_address || null,
      browser: env.browser,
      os: env.os,
      device_type: env.deviceType,
      device_label: deviceLabel(env),
      device_key: await deviceKey(userId, r.user_agent),
      login_at: r.login_at,
      last_activity_at: r.last_seen_at || r.login_at,
      expires_at: r.expires_at,
      revoked_at: r.revoked_at,
      apps: appsBySession.get(r.session_id) || [],
    };
  }));
  const devices = new Map<string, any>();
  for (const s of sessions) {
    const d = devices.get(s.device_key) || { device_key: s.device_key, label: s.device_label, device_type: s.device_type,
      browser: s.browser, os: s.os, active_sessions: 0, last_activity_at: '', current: false, last_ip: s.ip_address };
    if (s.status === 'active') d.active_sessions += 1;
    if (s.current) d.current = true;
    if (!d.last_activity_at || s.last_activity_at > d.last_activity_at) { d.last_activity_at = s.last_activity_at; d.last_ip = s.ip_address; }
    devices.set(s.device_key, d);
  }
  return { sessions, devices: [...devices.values()].sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at)) };
}

const eventLabels: Record<string, string> = {
  login_success: 'Signed in', login_failed: 'Failed sign-in attempt', login_otp_success: 'Signed in with an email code',
  oauth_login_success: 'Signed in with a linked provider', oauth_login_failed: 'Failed provider sign-in',
  passkey_login: 'Signed in with a passkey', password_changed: 'Password changed', password_reset_requested: 'Password reset requested',
  password_reset_success: 'Password reset', email_change_requested: 'Email change requested', email_change_success: 'Email address changed',
  email_changed: 'Email address changed', email_verify_success: 'Email address verified', oauth_linked: 'Sign-in provider linked',
  oauth_link_success: 'Sign-in provider linked', oauth_unlink: 'Sign-in provider removed', oauth_password_set: 'Password added',
  session_revoked: 'Session signed out', all_sessions_revoked: 'Signed out everywhere by an administrator', security_session_revoked: 'Session signed out', security_device_revoked: 'Device signed out',
  security_signed_out_everywhere: 'Signed out of all devices', mfa_enabled: 'Two-step verification turned on',
  mfa_disabled: 'Two-step verification turned off', admin_mfa_reset: 'Two-step verification reset by an administrator',
  admin_session_revoked: 'Session signed out by an administrator', admin_signed_out_everywhere: 'Signed out everywhere by an administrator',
  admin_update_user_role: 'Role changed by an administrator', admin_verify_email: 'Email verified by an administrator',
  admin_reset_password: 'Password reset by an administrator', account_disabled: 'Account disabled', account_enabled: 'Account restored',
};
const detailKeys = ['app_id', 'provider', 'method', 'reason_code', 'session_count', 'device_label', 'verification_method', 'role'];
const severity = (type: string, success: boolean) => !success || /failed|admin_mfa_reset|disabled/.test(type) ? 'warning'
  : /admin_|revoked|signed_out|password|email_change|unlink|mfa/.test(type) ? 'notice' : 'info';

async function securityEvents(c: any, userId: string, before: string | null, limit: number) {
  const { results } = await c.env.DB.prepare(`SELECT id, user_id, event_type, user_agent, success, detail, created_at FROM auth_audit_logs
    WHERE (user_id = ? OR (user_id = 'admin' AND json_valid(detail) AND COALESCE(json_extract(detail, '$.target_user_id'), json_extract(detail, '$.target_user')) = ?))
      AND created_at < ? ORDER BY created_at DESC LIMIT ?`)
    .bind(userId, userId, before || '9999-12-31', limit + 1).all();
  const list = (results || []).slice(0, limit).map((r: any) => {
    let raw: any = {};
    try { raw = JSON.parse(r.detail || '{}') || {}; } catch { raw = {}; }
    const detail: Record<string, unknown> = {};
    for (const k of detailKeys) if (raw[k] !== undefined && typeof raw[k] !== 'object') detail[k] = String(raw[k]).slice(0, 80);
    const env = parseClientEnv(r.user_agent);
    const success = Number(r.success) === 1;
    return {
      id: r.id, type: r.event_type, success, at: r.created_at,
      label: eventLabels[r.event_type] || r.event_type.replace(/_/g, ' ').replace(/^\w/, (m: string) => m.toUpperCase()),
      actor: r.user_id === 'admin' ? 'administrator' : 'you',
      device_label: r.user_agent ? deviceLabel(env) : null,
      severity: severity(r.event_type, success),
      detail,
    };
  });
  return { events: list, next_before: (results || []).length > limit ? list[list.length - 1]?.at : null };
}

async function mfaState(db: any, userId: string) {
  const state = await db.prepare('SELECT 1 FROM auth_mfa_state WHERE user_id = ?').bind(userId).first();
  const totp = await db.prepare('SELECT 1 FROM auth_mfa_totp WHERE user_id = ?').bind(userId).first();
  const methods: any = await db.prepare('SELECT email_otp, passkey FROM auth_mfa_methods WHERE user_id = ?').bind(userId).first();
  const passkeys: any = await db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE uuid = ?').bind(userId).first().catch(() => null);
  const recovery: any = await db.prepare('SELECT COUNT(*) AS n FROM auth_mfa_recovery WHERE user_id = ?').bind(userId).first();
  return { enabled: Boolean(state), authenticator: Boolean(totp), email_otp: Boolean(methods?.email_otp),
    passkey: Number(passkeys?.n || 0) > 0 && (methods ? Boolean(methods.passkey) : true), recovery_codes_left: Number(recovery?.n || 0) };
}

const verificationMethods = ['government_id', 'video_call', 'verified_email_reply', 'in_person', 'support_ticket'] as const;

export function registerAccountSecurity(app: Hono<any>, deps: Deps) {
  const owner = async (c: any) => {
    const s = await deps.userSession(c);
    return s?.user?.uuid ? s : null;
  };
  const unauth = (c: any) => c.json({ error: 'Sign in to continue.', code: 'authentication_required' }, 401, noStore);

  app.get('/api/user/security/overview', async (c) => {
    const s = await owner(c);
    if (!s) return unauth(c);
    const overview = await sessionOverview(c, s.user.uuid, s.payload.session_id);
    return c.json({ current_session_id: s.payload.session_id, ...overview, mfa: await mfaState(c.env.DB, s.user.uuid) }, 200, noStore);
  });

  app.get('/api/user/security/events', async (c) => {
    const s = await owner(c);
    if (!s) return unauth(c);
    const limit = Math.max(5, Math.min(100, Number(c.req.query('limit') || 30) || 30));
    return c.json(await securityEvents(c, s.user.uuid, c.req.query('before') || null, limit), 200, noStore);
  });

  app.post('/api/user/security/sessions/:id/revoke', async (c) => {
    const s = await owner(c);
    if (!s) return unauth(c);
    const id = c.req.param('id');
    const row: any = await c.env.DB.prepare('SELECT session_id, user_agent FROM user_sessions WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL')
      .bind(id, s.user.uuid).first();
    if (!row) return c.json({ error: 'This session is already signed out or does not belong to your account.', code: 'session_not_found' }, 404, noStore);
    await c.env.DB.batch(revokeStatements(c.env.DB, s.user.uuid, [id]));
    await securityAudit(c, s.user.uuid, 'security_session_revoked', { device_label: deviceLabel(parseClientEnv(row.user_agent)), session_count: 1 });
    const current = id === s.payload.session_id;
    if (current) deps.clearCookies(c);
    return c.json({ ok: true, revoked: 1, signed_out_current: current }, 200, noStore);
  });

  app.post('/api/user/security/devices/:key/revoke', async (c) => {
    const s = await owner(c);
    if (!s) return unauth(c);
    const key = c.req.param('key');
    const { results } = await c.env.DB.prepare('SELECT session_id, user_agent FROM user_sessions WHERE uuid = ? AND revoked_at IS NULL')
      .bind(s.user.uuid).all();
    const ids: string[] = [];
    let label = '';
    for (const r of results || []) if (await deviceKey(s.user.uuid, r.user_agent) === key) { ids.push(r.session_id); label = deviceLabel(parseClientEnv(r.user_agent)); }
    if (!ids.length) return c.json({ error: 'No active sessions were found for this device.', code: 'device_not_found' }, 404, noStore);
    await c.env.DB.batch(revokeStatements(c.env.DB, s.user.uuid, ids));
    await securityAudit(c, s.user.uuid, 'security_device_revoked', { device_label: label, session_count: ids.length });
    const current = ids.includes(s.payload.session_id);
    if (current) deps.clearCookies(c);
    return c.json({ ok: true, revoked: ids.length, signed_out_current: current }, 200, noStore);
  });

  app.post('/api/user/security/sign-out-all', async (c) => {
    const s = await owner(c);
    if (!s) return unauth(c);
    const body: any = await c.req.json().catch(() => ({}));
    const includeCurrent = body.include_current === true;
    const before: any = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions WHERE uuid = ? AND revoked_at IS NULL' + (includeCurrent ? '' : ' AND session_id <> ?'))
      .bind(...(includeCurrent ? [s.user.uuid] : [s.user.uuid, s.payload.session_id])).first();
    await c.env.DB.batch(revokeStatements(c.env.DB, s.user.uuid, 'all', includeCurrent ? undefined : s.payload.session_id));
    await securityAudit(c, s.user.uuid, 'security_signed_out_everywhere', { session_count: Number(before?.n || 0), reason_code: includeCurrent ? 'including_current' : 'other_devices' });
    if (s.user.email && s.user.email_verified) await deps.notify(c, s.user.email, 'signed_out_everywhere', { username: s.user.username }).catch(() => null);
    if (includeCurrent) deps.clearCookies(c);
    return c.json({ ok: true, revoked: Number(before?.n || 0), signed_out_current: includeCurrent }, 200, noStore);
  });

  // Administrator views and actions. '/admin/*' is already behind the administrator guard.
  const targetUser = (c: any) => c.env.DB.prepare('SELECT uuid, username, email, email_verified, status FROM users WHERE uuid = ?').bind(c.req.param('uuid')).first();

  app.get('/admin/users/:uuid/security', async (c) => {
    const user: any = await targetUser(c);
    if (!user) return c.json({ error: 'User not found', code: 'user_not_found' }, 404, noStore);
    const overview = await sessionOverview(c, user.uuid, null);
    const events = await securityEvents(c, user.uuid, c.req.query('before') || null, 40);
    return c.json({ user: { uuid: user.uuid, username: user.username, status: user.status }, ...overview, ...events,
      mfa: await mfaState(c.env.DB, user.uuid), verification_methods: verificationMethods }, 200, noStore);
  });

  app.post('/admin/users/:uuid/security/sessions/:id/revoke', async (c) => {
    const user: any = await targetUser(c);
    if (!user) return c.json({ error: 'User not found', code: 'user_not_found' }, 404, noStore);
    const row: any = await c.env.DB.prepare('SELECT user_agent FROM user_sessions WHERE session_id = ? AND uuid = ? AND revoked_at IS NULL')
      .bind(c.req.param('id'), user.uuid).first();
    if (!row) return c.json({ error: 'This session is already signed out.', code: 'session_not_found' }, 404, noStore);
    await c.env.DB.batch(revokeStatements(c.env.DB, user.uuid, [c.req.param('id')]));
    await securityAudit(c, 'admin', 'admin_session_revoked', { target_user_id: user.uuid, device_label: deviceLabel(parseClientEnv(row.user_agent)), session_count: 1 });
    return c.json({ ok: true, revoked: 1 }, 200, noStore);
  });

  app.post('/admin/users/:uuid/security/sign-out-all', async (c) => {
    const user: any = await targetUser(c);
    if (!user) return c.json({ error: 'User not found', code: 'user_not_found' }, 404, noStore);
    const body: any = await c.req.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    if (reason.length < 10 || reason.length > 500) return c.json({ error: 'Describe the reason in 10 to 500 characters.', code: 'reason_required', field: 'reason' }, 400, noStore);
    const before: any = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions WHERE uuid = ? AND revoked_at IS NULL').bind(user.uuid).first();
    await c.env.DB.batch(revokeStatements(c.env.DB, user.uuid, 'all'));
    await securityAudit(c, 'admin', 'admin_signed_out_everywhere', { target_user_id: user.uuid, session_count: Number(before?.n || 0), reason });
    if (user.email && user.email_verified) await deps.notify(c, user.email, 'sessions_revoked_by_admin', { username: user.username }).catch(() => null);
    return c.json({ ok: true, revoked: Number(before?.n || 0) }, 200, noStore);
  });

  app.post('/admin/users/:uuid/security/mfa-reset', async (c) => {
    const user: any = await targetUser(c);
    if (!user) return c.json({ error: 'User not found', code: 'user_not_found' }, 404, noStore);
    const body: any = await c.req.json().catch(() => ({}));
    const reason = String(body.reason || '').trim();
    const method = String(body.verification_method || '');
    if (!(verificationMethods as readonly string[]).includes(method)) {
      return c.json({ error: 'Choose how you verified the person\'s identity.', code: 'verification_required', field: 'verification_method' }, 400, noStore);
    }
    if (reason.length < 10 || reason.length > 500) return c.json({ error: 'Describe the reason in 10 to 500 characters.', code: 'reason_required', field: 'reason' }, 400, noStore);
    if (String(body.confirm_username || '') !== user.username) {
      return c.json({ error: 'Type the username exactly as shown to confirm.', code: 'confirmation_mismatch', field: 'confirm_username' }, 400, noStore);
    }
    const db = c.env.DB;
    if (!await db.prepare('SELECT 1 FROM auth_mfa_state WHERE user_id = ?').bind(user.uuid).first()) {
      return c.json({ error: 'Two-step verification is not turned on for this account.', code: 'mfa_not_enabled' }, 409, noStore);
    }
    const sessions: any = await db.prepare('SELECT COUNT(*) AS n FROM user_sessions WHERE uuid = ? AND revoked_at IS NULL').bind(user.uuid).first();
    // Turn 2-Step Verification off and remove its factors (passkeys stay: they are sign-in credentials), then end all
    // sessions so the next sign-in starts clean.
    await db.batch([
      db.prepare('DELETE FROM auth_mfa_state WHERE user_id = ?').bind(user.uuid),
      db.prepare('DELETE FROM auth_mfa_challenges WHERE user_id = ?').bind(user.uuid),
      db.prepare('DELETE FROM auth_mfa_recovery WHERE user_id = ?').bind(user.uuid),
      db.prepare('DELETE FROM auth_mfa_methods WHERE user_id = ?').bind(user.uuid),
      db.prepare('DELETE FROM auth_mfa_enrollments WHERE user_id = ?').bind(user.uuid),
      db.prepare('DELETE FROM auth_mfa_attempts WHERE user_id = ?').bind(user.uuid),
      db.prepare('DELETE FROM auth_mfa_totp WHERE user_id = ?').bind(user.uuid),
      ...revokeStatements(db, user.uuid, 'all'),
    ]);
    await securityAudit(c, 'admin', 'admin_mfa_reset', { target_user_id: user.uuid, verification_method: method, reason, session_count: Number(sessions?.n || 0) });
    await import('./v2/mcp/extras').then(m => m.revokeUserMcpGrants(c.env, user.uuid, 'mfa_reset')).catch(() => 0);
    if (user.email && user.email_verified) await deps.notify(c, user.email, 'mfa_reset_by_admin', { username: user.username }).catch(() => null);
    return c.json({ ok: true, revoked: Number(sessions?.n || 0) }, 200, noStore);
  });
}
