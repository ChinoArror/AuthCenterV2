import type { Hono } from 'hono';
import { authenticateAdministrator } from '../durableSession';
import { defaultRegistrationConfig, externalRegistrationEnabled, publicRegistrationRulesAsync } from '../emailAuthFeature';

// Administration insights: the System audit log (with filters) and System health (live figures, computed when asked).

const noStore = { 'Cache-Control': 'no-store' };
const PAGE = 100;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

async function requireConsole(c: any) {
  return await authenticateAdministrator(c);
}

/** Records the outcome of a scheduled run for System health (one small row, overwritten each time). */
export async function recordScheduledRun(db: any, failed: string[], startedAt: number) {
  const value = JSON.stringify({ at: new Date().toISOString(), duration_ms: Date.now() - startedAt, failed });
  await db.prepare(`INSERT INTO auth_settings (key, value, updated_at) VALUES ('scheduled_last_run', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(value, new Date().toISOString()).run().catch(() => null);
}

export function registerAdminInsights(app: Hono<any>) {
  // System audit: auth_audit_logs with filters by person, event, outcome, date and IP; newest first, 100 per page.
  app.get('/admin/audit', async (c: any) => {
    if (!await requireConsole(c)) return c.json({ error: 'Admin authentication required' }, 401, noStore);
    const q = (name: string) => (c.req.query(name) || '').trim();
    const where: string[] = []; const values: any[] = [];
    const user = q('user');
    if (user) {
      const found: any = user === 'admin' ? { uuid: 'admin' } : await c.env.DB.prepare('SELECT uuid FROM users WHERE uuid = ? OR lower(username) = lower(?) OR lower(email) = lower(?)').bind(user, user.replace(/^@/, ''), user).first();
      const id = found?.uuid ?? user;
      // Entries by the person, or about them (target_user in the details).
      where.push(`(l.user_id = ? OR l.detail LIKE ?)`); values.push(id, `%"target_user":"${id.replace(/[%_"]/g, '')}"%`);
    }
    const event = q('event'); if (event) { where.push('l.event_type = ?'); values.push(event); }
    const outcome = q('outcome'); if (outcome === 'success' || outcome === 'failure') { where.push('l.success = ?'); values.push(outcome === 'success' ? 1 : 0); }
    const from = q('from'); if (isoDay.test(from)) { where.push('l.created_at >= ?'); values.push(from + 'T00:00:00'); }
    const to = q('to'); if (isoDay.test(to)) { where.push('l.created_at <= ?'); values.push(to + 'T23:59:59.999Z'); }
    const ip = q('ip');
    if (ip) { where.push('(l.ip_prefix LIKE ? OR l.ip_hash = ?)'); values.push(ip.replace(/[%_]/g, '') + '%', ip); }
    const before = q('before'); if (before) { where.push('l.created_at < ?'); values.push(before); }
    const sql = `SELECT l.id, l.user_id, l.event_type, l.success, l.detail, l.created_at, l.ip_prefix, substr(l.ip_hash, 1, 12) AS ip_hash_short, l.user_agent,
        CASE WHEN l.user_id = 'admin' THEN 'admin' ELSE u.username END AS username
      FROM auth_audit_logs l LEFT JOIN users u ON u.uuid = l.user_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.created_at DESC LIMIT ${PAGE + 1}`;
    const { results } = await c.env.DB.prepare(sql).bind(...values).all();
    const rows = (results as any[]) ?? [];
    const events: any = await c.env.DB.prepare('SELECT DISTINCT event_type FROM auth_audit_logs ORDER BY event_type').all().catch(() => ({ results: [] }));
    return c.json({ items: rows.slice(0, PAGE), next_before: rows.length > PAGE ? rows[PAGE - 1].created_at : null,
      events: (events.results as any[]).map(r => r.event_type) }, 200, noStore);
  });

  // System health: live figures for the platform, plus the registration rules (read-only, from the deployment).
  app.get('/admin/health', async (c: any) => {
    if (!await requireConsole(c)) return c.json({ error: 'Admin authentication required' }, 401, noStore);
    const db = c.env.DB; const t = Math.floor(Date.now() / 1000); const iso = new Date().toISOString();
    const dayAgoIso = new Date(Date.now() - 86400e3).toISOString();
    const started = Date.now();
    await db.prepare('SELECT 1').first();
    const dbLatency = Date.now() - started;
    const one = async (sql: string, ...args: any[]) => { const r: any = await db.prepare(sql).bind(...args).first().catch(() => null); return r ? Number(Object.values(r)[0] ?? 0) : null; };
    const [users, activeUsers, sessions, v2Apps, grants, resources, events, jobsPending, jobsFailed, jobsSent, suppressed, restricted, highRisk, managers] = await Promise.all([
      one('SELECT COUNT(*) FROM users'),
      one(`SELECT COUNT(*) FROM users WHERE status = 'active'`),
      one('SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ?', iso),
      one(`SELECT COUNT(*) FROM apps WHERE app_version = 'v2' AND status = 'active'`),
      one(`SELECT COUNT(*) FROM mcp_grants WHERE status = 'active'`),
      one(`SELECT COUNT(*) FROM mcp_resources WHERE status = 'active'`),
      one('SELECT COUNT(*) FROM mcp_revocation_outbox WHERE delivered_at IS NULL'),
      one(`SELECT COUNT(*) FROM email_jobs WHERE status IN ('pending', 'sending')`),
      one(`SELECT COUNT(*) FROM email_jobs WHERE status = 'failed' AND created_at > ?`, dayAgoIso),
      one(`SELECT COUNT(*) FROM email_jobs WHERE status = 'sent' AND created_at > ?`, dayAgoIso),
      one('SELECT COUNT(*) FROM email_suppressions WHERE released_at IS NULL'),
      one('SELECT COUNT(*) FROM risk_user_state WHERE restriction IS NOT NULL'),
      one(`SELECT COUNT(DISTINCT user_id) FROM risk_events WHERE level = 'high' AND created_at > ?`, t - 7 * 86400),
      one('SELECT COUNT(*) FROM admin_delegations WHERE revoked_at IS NULL AND expires_at > ?', t),
    ]);
    const lastRun: any = await db.prepare(`SELECT value FROM auth_settings WHERE key = 'scheduled_last_run'`).first().catch(() => null);
    const scheduled = (() => { try { return lastRun ? JSON.parse(lastRun.value) : null; } catch { return null; } })();
    // Billing: a live check through the service binding (2-second limit).
    let billing: { status: 'ok' | 'error' | 'not_configured'; latency_ms: number | null } = { status: 'not_configured', latency_ms: null };
    if (c.env.BILLING_SERVICE) {
      const b0 = Date.now();
      const res = await c.env.BILLING_SERVICE.fetch(new Request('https://billing.internal/healthz'), { signal: AbortSignal.timeout(2000) } as any).catch(() => null);
      billing = { status: res?.ok ? 'ok' : 'error', latency_ms: Date.now() - b0 };
    }
    const rules = await Promise.all([publicRegistrationRulesAsync(c).catch(() => null), defaultRegistrationConfig(c).catch(() => null), externalRegistrationEnabled(c).catch(() => null)]);
    const scheduledAge = scheduled?.at ? Math.round((Date.now() - Date.parse(scheduled.at)) / 1000) : null;
    return c.json({
      generated_at: iso, environment: c.env.ENVIRONMENT || 'unknown',
      checks: [
        { id: 'database', label: 'Database', status: dbLatency < 500 ? 'ok' : 'warning', detail: `${dbLatency} ms round trip` },
        { id: 'scheduled', label: 'Scheduled job (every 5 minutes)', status: scheduledAge === null ? 'warning' : scheduledAge > 900 || scheduled?.failed?.length ? 'warning' : 'ok',
          detail: scheduledAge === null ? 'No run recorded yet' : `Last run ${scheduledAge} s ago${scheduled?.failed?.length ? ` · failed steps: ${scheduled.failed.join(', ')}` : ''}` },
        { id: 'billing', label: 'Billing service', status: billing.status === 'ok' ? 'ok' : billing.status === 'not_configured' ? 'warning' : 'error',
          detail: billing.status === 'ok' ? `${billing.latency_ms} ms` : billing.status === 'not_configured' ? 'Not connected' : 'Not responding' },
        { id: 'email', label: 'Email delivery', status: (jobsFailed ?? 0) > 0 ? 'warning' : 'ok', detail: `${jobsSent ?? 0} sent and ${jobsFailed ?? 0} failed in 24 hours · ${jobsPending ?? 0} waiting` },
        { id: 'revocation', label: 'AI agent revocation events', status: (events ?? 0) > 0 ? 'warning' : 'ok', detail: `${events ?? 0} waiting to be delivered` },
        { id: 'managers', label: 'Managers with dashboard access', status: (managers ?? 0) > 0 ? 'warning' : 'ok', detail: `${managers ?? 0} active` },
      ],
      figures: { users, active_users: activeUsers, active_sessions: sessions, v2_apps: v2Apps, mcp_grants: grants, mcp_resources: resources,
        suppressed_addresses: suppressed, restricted_accounts: restricted, high_risk_accounts_7d: highRisk },
      scheduled,
      registration: { rules: rules[0], default_registration_config: rules[1], external_registration_enabled: rules[2] },
    }, 200, noStore);
  });
}
