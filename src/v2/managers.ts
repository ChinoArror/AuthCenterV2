import type { Hono } from 'hono';
import { authenticateAdministrator } from '../durableSession';
import { requireTrust } from '../trust';
import { securityAudit } from '../accountSecurity';

// Time-limited dashboard managers. A manager is an ordinary user (role 'user' in every token and in introspection for
// SubApps) with a delegation that lets them use the administration console until it expires or is revoked. Managers
// cannot delete anything, grant or revoke managers, or change security and AI-agent policy; the guard below enforces
// that on the server for every administration route, whatever the interface shows.

export const MANAGER_DURATIONS_DAYS = [1, 7, 14, 30] as const;
const DAY = 86400;
const noStore = { 'Cache-Control': 'no-store' };
const now = () => Math.floor(Date.now() / 1000);

type Rule = { method: string; path: RegExp; reason: 'delete' | 'policy' };
const MANAGER_BLOCKED: Rule[] = [
  { method: 'DELETE', path: /^\/(api\/)?admin\//, reason: 'delete' },                       // every deletion route
  { method: 'POST', path: /^\/admin\/users\/[^/]+\/security\/mfa-reset$/, reason: 'delete' }, // removes a person's second steps
  { method: '*', path: /^\/admin\/managers(\/|$)/, reason: 'policy' },                       // granting or revoking managers
  { method: 'PUT', path: /^\/admin\/mcp\/policy$/, reason: 'policy' },
  { method: 'PUT', path: /^\/admin\/risk\/settings$/, reason: 'policy' },
  { method: 'PUT', path: /^\/admin\/auth\/default-registration-config$/, reason: 'policy' },
  { method: 'PUT', path: /^\/admin\/mcp\/known-clients(\/icon)?$/, reason: 'policy' },        // client trust registry
  { method: 'POST', path: /^\/admin\/mcp\/known-clients\/import-icons$/, reason: 'policy' },
  { method: 'POST', path: /^\/admin\/mcp\/clients\/tier$/, reason: 'policy' },               // client trust overrides
];

/** Why a manager may not make this request, or null. Bulk code actions are checked by their body. */
export async function managerBlockedReason(c: any, path: string): Promise<'delete' | 'policy' | null> {
  const method = c.req.method;
  const rule = MANAGER_BLOCKED.find(r => (r.method === '*' || r.method === method) && r.path.test(path));
  if (rule) return rule.reason;
  if (method === 'POST' && /^\/admin\/register-codes\/bulk-action$/.test(path)) {
    const body: any = await c.req.raw.clone().json().catch(() => null);
    if (body?.action === 'delete') return 'delete';
  }
  return null;
}

function adminIdentityFor(c: any, principal: any) {
  return { userId: 'admin', sessionId: String(principal.session_id || ''), email: c.env.ADMIN_EMAIL || null, emailVerified: !!c.env.ADMIN_EMAIL, name: 'Administrator' };
}

export function registerManagers(app: Hono<any>) {
  // Guard: registered before every administration route, so it also covers routes outside '/admin/*' middleware.
  app.use('*', async (c: any, next) => {
    const path = new URL(c.req.url).pathname;
    if (!/^\/(api\/)?admin(\/|$)/.test(path) || ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
    const principal: any = await authenticateAdministrator(c);
    if (principal?.admin_scope !== 'manager') return next();
    const reason = await managerBlockedReason(c, path);
    if (!reason) return next();
    await securityAudit(c, String(principal.sub), 'manager_action_refused', { method: c.req.method, path, reason }, false).catch(() => null);
    return c.json({ error: reason === 'delete' ? 'Managers cannot delete anything.' : 'Managers cannot change this setting.', code: 'manager_not_allowed', reason }, 403, noStore);
  });

  // Who is using the console: the platform administrator, an administrator account, or a manager (with end time).
  app.get('/admin/access', async (c: any) => {
    const principal: any = await authenticateAdministrator(c);
    if (!principal) return c.json({ error: 'Admin authentication required' }, 401, noStore);
    return c.json({ scope: principal.admin_scope ?? 'admin', manager_until: principal.manager_until ?? null, user_id: principal.sub ?? null }, 200, noStore);
  });

  app.get('/admin/managers', async (c: any) => {
    const principal: any = await authenticateAdministrator(c);
    if (!principal) return c.json({ error: 'Admin authentication required' }, 401, noStore);
    const { results } = await c.env.DB.prepare(`SELECT d.user_id, d.granted_by, d.granted_at, d.expires_at, d.revoked_at, d.revoked_by, u.username, u.name,
        CASE WHEN d.revoked_at IS NULL AND d.expires_at > ? THEN 1 ELSE 0 END AS active
      FROM admin_delegations d LEFT JOIN users u ON u.uuid = d.user_id ORDER BY active DESC, d.granted_at DESC LIMIT 50`).bind(now()).all();
    return c.json({ items: results, durations: MANAGER_DURATIONS_DAYS, can_manage: principal.admin_scope === 'admin' }, 200, noStore);
  });

  app.post('/admin/managers', async (c: any) => {
    const principal: any = await authenticateAdministrator(c);
    if (principal?.admin_scope !== 'admin') return c.json({ error: 'Only an administrator can do this.', code: 'admin_required' }, 403, noStore);
    const origin = c.req.header('Origin');
    if (origin && origin !== (c.get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin)) return c.json({ error: 'Invalid origin' }, 403, noStore);
    const body: any = await c.req.json().catch(() => null);
    const userId = typeof body?.user_id === 'string' ? body.user_id : '';
    const days = Number(body?.days);
    if (!userId || userId === 'admin' || !(MANAGER_DURATIONS_DAYS as readonly number[]).includes(days)) return c.json({ error: 'Choose a person and a duration of up to 30 days.', code: 'invalid_request' }, 400, noStore);
    // "Verify it's you" first: the server checks a recent strong verification of this administrator session.
    if (!principal.session_id) return c.json({ error: 'Verify it’s you to continue.', code: 'reauth_required' }, 403, noStore);
    const gate = await requireTrust(c, adminIdentityFor(c, principal) as any, 'manager_grant');
    if (gate) return gate;
    const user: any = await c.env.DB.prepare(`SELECT uuid, role, status FROM users WHERE uuid = ?`).bind(userId).first();
    if (!user || user.status !== 'active') return c.json({ error: 'This account is not active.', code: 'invalid_user' }, 409, noStore);
    const t = now(); const until = t + days * DAY;
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO admin_delegations (user_id, granted_by, granted_at, expires_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET granted_by = excluded.granted_by, granted_at = excluded.granted_at, expires_at = excluded.expires_at, revoked_at = NULL, revoked_by = NULL`)
        .bind(userId, String(principal.sub || 'admin'), t, until),
      // A manager stays an ordinary user everywhere else, including any account that used to have role 'admin'.
      c.env.DB.prepare(`UPDATE users SET role = 'user', updated_at = ? WHERE uuid = ? AND role = 'admin'`).bind(new Date().toISOString(), userId),
    ]);
    await securityAudit(c, String(principal.sub || 'admin'), 'admin_manager_granted', { target_user: userId, days, expires_at: until, previous_role: user.role });
    return c.json({ ok: true, user_id: userId, expires_at: until }, 200, noStore);
  });

  app.post('/admin/managers/:uuid/revoke', async (c: any) => {
    const principal: any = await authenticateAdministrator(c);
    if (principal?.admin_scope !== 'admin') return c.json({ error: 'Only an administrator can do this.', code: 'admin_required' }, 403, noStore);
    const userId = c.req.param('uuid');
    const result = await c.env.DB.prepare(`UPDATE admin_delegations SET revoked_at = ?, revoked_by = ? WHERE user_id = ? AND revoked_at IS NULL`)
      .bind(now(), String(principal.sub || 'admin'), userId).run();
    if (!result.meta?.changes) return c.json({ error: 'This person is not a manager.', code: 'not_found' }, 404, noStore);
    await securityAudit(c, String(principal.sub || 'admin'), 'admin_manager_revoked', { target_user: userId });
    return c.json({ ok: true }, 200, noStore);
  });
}
