import type { Hono } from 'hono';
import { parseClientEnv } from './clientEnv';

// Risk assessment. Every sign-in and sensitive action is scored from server-side signals (location and network
// changes, new device, failed attempts, automation, Tor, bursts of security changes). Scores are never shown to the
// user: they decide how strict re-verification is, raise orange/red alerts, and are listed for administrators.
// An optional AI review (Gemini through the Billing AI gateway) can only raise a score, never lower it.

export type RiskLevel = 'low' | 'elevated' | 'high';
export type Restriction = 'none' | 'sensitive' | 'apps' | 'all';

type RiskDeps = {
  sendEmail(c: any, to: string, template: string, payload: Record<string, unknown>): Promise<unknown>;
  adminEmail(c: any): string | null;
  /** Calls the Billing AI gateway over the private service binding. Null when unavailable. */
  aiReview?(c: any, input: string, model: string, operationId: string): Promise<{ text: string } | { error: string }>;
  aiModels?(c: any): Promise<{ gateway_enabled: boolean; items: any[] } | { error: string }>;
};

let deps: RiskDeps | null = null;

const unix = () => Math.floor(Date.now() / 1000);
const enc = new TextEncoder();
const noStore = { 'Cache-Control': 'no-store' };
const ORDER: Record<RiskLevel, number> = { low: 0, elevated: 1, high: 2 };
export const levelFor = (score: number): RiskLevel => score >= 70 ? 'high' : score >= 40 ? 'elevated' : 'low';
export const maxLevel = (a: RiskLevel, b: RiskLevel) => ORDER[a] >= ORDER[b] ? a : b;
const AUTOMATION = /HeadlessChrome|PhantomJS|Selenium|puppeteer|playwright|python-requests|python-urllib|Go-http-client|curl\/|wget\/|libwww|okhttp|axios\//i;

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function clientIp(c: any) {
  return c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || '';
}

/** Pseudonymous request context: no raw IP address, name or email is stored or sent anywhere. */
export async function requestContext(c: any) {
  const cf: any = (c.req.raw as any)?.cf || {};
  const ua = c.req.header('User-Agent') || '';
  const env = parseClientEnv(ua);
  const ip = clientIp(c);
  return {
    country: typeof cf.country === 'string' ? cf.country : null,
    asn: typeof cf.asn === 'number' ? cf.asn : null,
    as_org: typeof cf.asOrganization === 'string' ? cf.asOrganization.slice(0, 60) : null,
    browser: env.browser, os: env.os, device: env.deviceType,
    automation: AUTOMATION.test(ua) || !ua,
    bot_score: typeof cf.botManagement?.score === 'number' ? cf.botManagement.score : null,
    ip_hash: ip ? (await sha256Hex(`${c.env.PASSWORD_PEPPER || ''}:risk:${ip}`)).slice(0, 16) : null,
  };
}

const eventLabels: Record<string, string> = {
  signin: 'a sign-in', signin_failed: 'repeated failed sign-in attempts', reauth_failed: 'failed identity checks',
};
const describeEvent = (event: string) => eventLabels[event]
  || (event.startsWith('sensitive:') ? 'a security change' : 'account activity');

type Signal = { id: string; weight: number; label: string };

/** Scores one event and records it. Never throws: risk assessment must not break sign-in. */
export async function assessRisk(c: any, userId: string, sessionId: string | null, event: string): Promise<{ id: string; score: number; level: RiskLevel } | null> {
  if (!userId || userId === 'admin') return null;
  try {
    const db = c.env.DB;
    const ctx = await requestContext(c);
    const now = unix();
    const signals: Signal[] = [];
    const add = (id: string, weight: number, label: string) => signals.push({ id, weight, label });

    const { results: history } = await db.prepare(`SELECT context, created_at FROM risk_events WHERE user_id = ? AND event = 'signin'
      AND created_at > ? ORDER BY created_at DESC LIMIT 60`).bind(userId, now - 90 * 86400).all();
    const past = (history || []).map((r: any) => { try { return { ...JSON.parse(r.context), at: Number(r.created_at) }; } catch { return null; } }).filter(Boolean) as any[];
    const { results: sessions } = await db.prepare(`SELECT user_agent FROM user_sessions WHERE uuid = ? AND login_at > datetime('now', '-90 days') LIMIT 100`)
      .bind(userId).all().catch(() => ({ results: [] }));
    const knownDevices = new Set<string>([
      ...past.map((p) => `${p.browser}|${p.os}|${p.device}`),
      ...(sessions || []).map((s: any) => { const e = parseClientEnv(s.user_agent); return `${e.browser}|${e.os}|${e.deviceType}`; }),
    ]);
    // The current session's own row is already present for a sign-in; compare with earlier ones only.
    const seenBefore = past.length > 0 || (sessions || []).length > 1;

    if (seenBefore && ctx.country && past.length && !past.some((p) => p.country === ctx.country)) add('new_country', 20, 'Sign-in from a new country');
    if (seenBefore && ctx.asn && past.length && !past.some((p) => p.asn === ctx.asn)) add('new_network', 10, 'New network provider');
    if (seenBefore && !knownDevices.has(`${ctx.browser}|${ctx.os}|${ctx.device}`)) add('new_device', 15, 'New device or browser');
    const last = past[0];
    if (event === 'signin' && last && ctx.country && last.country && last.country !== ctx.country && now - last.at < 7200
      && !['T1', 'XX'].includes(ctx.country) && !['T1', 'XX'].includes(last.country)) add('fast_travel', 25, 'Country changed within two hours');
    if (ctx.country === 'T1') add('tor', 40, 'Tor network');
    if (ctx.automation) add('automation', 30, 'Automated client');
    if (ctx.bot_score !== null && ctx.bot_score < 30) add('bot_score', 25, 'Low Cloudflare bot score');

    const since = new Date((now - 3600) * 1000).toISOString();
    const failed: any = await db.prepare(`SELECT COUNT(*) AS n FROM auth_audit_logs WHERE user_id = ? AND event_type IN ('login_failed','account_locked') AND created_at > ?`)
      .bind(userId, since).first().catch(() => null);
    const failures = Number(failed?.n || 0);
    if (failures >= 8) add('failed_signins', 30, `${failures} failed sign-ins in the last hour`);
    else if (failures >= 3) add('failed_signins', 15, `${failures} failed sign-ins in the last hour`);
    const reauth: any = await db.prepare(`SELECT COUNT(*) AS n FROM auth_audit_logs WHERE user_id = ? AND event_type = 'reauth_failed' AND created_at > ?`)
      .bind(userId, since).first().catch(() => null);
    if (Number(reauth?.n || 0) >= 3) add('failed_reauth', 20, 'Repeated failed identity checks');
    if (event.startsWith('sensitive:')) {
      const burst: any = await db.prepare(`SELECT COUNT(*) AS n FROM risk_events WHERE user_id = ? AND event LIKE 'sensitive:%' AND created_at > ?`)
        .bind(userId, now - 3600).first();
      if (Number(burst?.n || 0) >= 5) add('change_burst', 15, 'Many security changes in a short time');
    }

    const score = Math.min(100, signals.reduce((sum, s) => sum + s.weight, 0));
    const level = levelFor(score);
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO risk_events (id, user_id, session_id, event, score, level, signals, context, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(id, userId, sessionId, event.slice(0, 60), score, level, JSON.stringify(signals), JSON.stringify(ctx), now).run();
    if (level !== 'low') await alert(c, userId, level, event).catch(() => null);
    queueAiReview(c, id, userId, event, signals, ctx, level);
    return { id, score, level };
  } catch {
    return null;
  }
}

/** Effective level: the highest internal or AI score of the last 24 hours, ignoring events an administrator reviewed. */
export async function currentRisk(db: any, userId: string): Promise<{ level: RiskLevel; score: number; restriction: Restriction }> {
  if (!userId || userId === 'admin') return { level: 'low', score: 0, restriction: 'none' };
  const state: any = await db.prepare('SELECT restriction, reviewed_at FROM risk_user_state WHERE user_id = ?').bind(userId).first().catch(() => null);
  const since = Math.max(unix() - 86400, Number(state?.reviewed_at || 0));
  const row: any = await db.prepare('SELECT MAX(MAX(score, COALESCE(ai_score, 0))) AS s FROM risk_events WHERE user_id = ? AND created_at > ?')
    .bind(userId, since).first().catch(() => null);
  const score = Number(row?.s || 0);
  return { level: levelFor(score), score, restriction: (state?.restriction || 'none') as Restriction };
}

export async function restrictionFor(db: any, userId: string): Promise<Restriction> {
  if (!userId || userId === 'admin') return 'none';
  const row: any = await db.prepare('SELECT restriction FROM risk_user_state WHERE user_id = ?').bind(userId).first().catch(() => null);
  return (row?.restriction || 'none') as Restriction;
}

/** User notification (in-app and email, orange or red) and administrator alert for high risk. Deduplicated per 6 hours. */
async function alert(c: any, userId: string, level: RiskLevel, event: string) {
  const db = c.env.DB;
  const now = unix();
  await db.prepare('INSERT INTO risk_user_state (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING').bind(userId).run();
  const state: any = await db.prepare('SELECT user_alerted_at, user_alert_level, admin_alerted_at FROM risk_user_state WHERE user_id = ?').bind(userId).first();
  const user: any = await db.prepare('SELECT username, email, email_verified FROM users WHERE uuid = ?').bind(userId).first();
  if (!user) return;
  const recent = state?.user_alerted_at && now - Number(state.user_alerted_at) < 6 * 3600;
  if (!recent || ORDER[level] > ORDER[(state?.user_alert_level || 'low') as RiskLevel]) {
    const critical = level === 'high';
    const what = describeEvent(event);
    const title = critical ? 'Suspicious activity on your account' : 'Unusual activity on your account';
    const body = critical
      ? `We noticed ${what} that does not look like you. We now ask for extra verification before important changes. If you don't recognize this activity, change your password and sign out of devices you don't know.`
      : `We noticed ${what} from a device, place or network you don't usually use. If this was you, no action is needed. If not, change your password and review your devices.`;
    await db.batch([
      db.prepare('INSERT INTO account_security_alerts (id, user_id, severity, title, body, created_at) VALUES (?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), userId, critical ? 'critical' : 'warning', title, body, now),
      db.prepare('UPDATE risk_user_state SET user_alerted_at = ?, user_alert_level = ? WHERE user_id = ?').bind(now, level, userId),
    ]);
    if (deps && user.email && user.email_verified) {
      await deps.sendEmail(c, user.email, 'security_alert', { username: user.username, severity: critical ? 'critical' : 'warning', title, body,
        action_url: `${publicOrigin(c)}/user?to=security/activity` }).catch(() => null);
    }
  }
  if (level === 'high' && (!state?.admin_alerted_at || now - Number(state.admin_alerted_at) > 6 * 3600)) {
    await db.prepare('UPDATE risk_user_state SET admin_alerted_at = ? WHERE user_id = ?').bind(now, userId).run();
    const to = deps?.adminEmail(c);
    if (deps && to) await deps.sendEmail(c, to, 'admin_risk_alert', { username: user.username, event: describeEvent(event),
      action_url: `${publicOrigin(c)}/dash?tab=risk&user=${encodeURIComponent(userId)}` }).catch(() => null);
  }
}

function publicOrigin(c: any) {
  return c.get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
}

async function setting(db: any, key: string, fallback: any) {
  const row: any = await db.prepare('SELECT value FROM auth_settings WHERE key = ?').bind(key).first().catch(() => null);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
}

async function riskSettings(db: any) {
  const mode = await setting(db, 'risk_ai_mode', 'elevated');
  const model = await setting(db, 'risk_ai_model', 'risk-review');
  return { ai_mode: ['off', 'elevated', 'all'].includes(mode) ? mode : 'elevated', ai_model: typeof model === 'string' ? model : 'risk-review' };
}

function reviewPrompt(event: string, signals: string[], ctx: any) {
  return [
    'You review account-security events for an identity provider. Answer with JSON only: {"score": <0-100>, "summary": "<one sentence>"}.',
    'Score the likelihood that this event is account takeover or abuse. Signals and context are pseudonymous.',
    JSON.stringify({ event, signals, context: { country: ctx.country, network: ctx.as_org, browser: ctx.browser,
      os: ctx.os, device: ctx.device, automation: ctx.automation, bot_score: ctx.bot_score } }),
  ].join('\n');
}

function parseReview(text: string) {
  const match = /\{[\s\S]*\}/.exec(text);
  let parsed: any = null;
  try { parsed = match ? JSON.parse(match[0]) : null; } catch { parsed = null; }
  const score = Number(parsed?.score);
  return Number.isFinite(score) ? { score: Math.max(0, Math.min(100, Math.round(score))), summary: String(parsed.summary || '').slice(0, 300) } : null;
}

/** Runs one AI review and stores the outcome on the event; returns the stored status. */
async function reviewEvent(c: any, id: string, userId: string, event: string, signals: string[], ctx: any, model: string, operationId: string) {
  const db = c.env.DB;
  const result = await deps!.aiReview!(c, reviewPrompt(event, signals, ctx), model, operationId).catch(() => ({ error: 'ai_unavailable' }));
  if ('error' in result) {
    const status = String(result.error).slice(0, 40);
    await db.prepare('UPDATE risk_events SET ai_status = ? WHERE id = ?').bind(status, id).run();
    return { status };
  }
  const review = parseReview(result.text);
  if (!review) {
    await db.prepare("UPDATE risk_events SET ai_status = 'unparsed' WHERE id = ?").bind(id).run();
    return { status: 'unparsed' };
  }
  await db.prepare("UPDATE risk_events SET ai_score = ?, ai_summary = ?, ai_status = 'reviewed' WHERE id = ?").bind(review.score, review.summary, id).run();
  const internal: any = await db.prepare('SELECT level FROM risk_events WHERE id = ?').bind(id).first();
  if (ORDER[levelFor(review.score)] > ORDER[(internal?.level || 'low') as RiskLevel]) await alert(c, userId, levelFor(review.score), event).catch(() => null);
  return { status: 'reviewed', score: review.score, summary: review.summary };
}

function queueAiReview(c: any, id: string, userId: string, event: string, signals: Signal[], ctx: any, level: RiskLevel) {
  if (!deps?.aiReview) return;
  const work = (async () => {
    const settings = await riskSettings(c.env.DB);
    if (settings.ai_mode === 'off' || (settings.ai_mode === 'elevated' && level === 'low')) return;
    await reviewEvent(c, id, userId, event, signals.map((s) => s.id), ctx, settings.ai_model, `risk-${id}`);
  })().catch(() => null);
  try { c.executionCtx.waitUntil(work); } catch { /* tests without an execution context */ }
}

// ---------------------------------------------------------------------------------------------------------------
// Routes: the user's own security alerts (merged into notifications) and the administrator risk console.

export function registerRisk(app: Hono<any>, d: RiskDeps & { revokeAll(c: any, userId: string): Promise<number>; audit(c: any, event: string, detail: Record<string, unknown>): Promise<void> }) {
  deps = d;

  app.get('/admin/risk/overview', async (c) => {
    const db = c.env.DB;
    const now = unix();
    const filter = String(c.req.query('level') || 'all');
    const q = String(c.req.query('q') || '').trim().toLowerCase().slice(0, 64);
    const { results } = await db.prepare(`SELECT e.user_id, u.username, u.email, u.status,
        MAX(MAX(e.score, COALESCE(e.ai_score, 0))) AS score, COUNT(*) AS events, MAX(e.created_at) AS last_at,
        COALESCE(s.restriction, 'none') AS restriction, s.reviewed_at, s.admin_alerted_at
      FROM risk_events e JOIN users u ON u.uuid = e.user_id LEFT JOIN risk_user_state s ON s.user_id = e.user_id
      WHERE e.created_at > MAX(? , COALESCE(s.reviewed_at, 0))
      GROUP BY e.user_id ORDER BY score DESC, last_at DESC LIMIT 300`).bind(now - 7 * 86400).all();
    const { results: restricted } = await db.prepare(`SELECT s.user_id, u.username, u.email, u.status, s.restriction, s.restricted_at, s.reviewed_at
      FROM risk_user_state s JOIN users u ON u.uuid = s.user_id WHERE s.restriction <> 'none'`).all();
    const map = new Map<string, any>();
    for (const r of results || []) map.set(r.user_id, { ...r, level: levelFor(Number(r.score)) });
    for (const r of restricted || []) if (!map.has(r.user_id)) map.set(r.user_id, { ...r, score: 0, events: 0, last_at: r.restricted_at, level: 'low' });
    let users = [...map.values()].map((r) => ({ user_id: r.user_id, username: r.username, email: r.email, status: r.status, score: Number(r.score || 0),
      level: r.level, events: Number(r.events || 0), last_at: Number(r.last_at || 0), restriction: r.restriction || 'none',
      alert: r.level === 'high' && Number(r.admin_alerted_at || 0) > Number(r.reviewed_at || 0) }));
    const counts = { high: users.filter((u) => u.level === 'high').length, elevated: users.filter((u) => u.level === 'elevated').length,
      restricted: users.filter((u) => u.restriction !== 'none').length, alerts: users.filter((u) => u.alert).length };
    if (filter !== 'all') users = filter === 'restricted' ? users.filter((u) => u.restriction !== 'none') : users.filter((u) => u.level === filter);
    if (q) users = users.filter((u) => `${u.username} ${u.email || ''}`.toLowerCase().includes(q));
    return c.json({ users, counts, settings: await riskSettings(db), window_days: 7 }, 200, noStore);
  });

  app.get('/admin/risk/users/:uuid', async (c) => {
    const db = c.env.DB;
    const uuid = c.req.param('uuid');
    const user: any = await db.prepare('SELECT uuid, username, email, status FROM users WHERE uuid = ?').bind(uuid).first();
    if (!user) return c.json({ error: 'User not found', code: 'user_not_found' }, 404, noStore);
    const { results } = await db.prepare(`SELECT id, event, score, level, signals, context, ai_score, ai_summary, ai_status, created_at
      FROM risk_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 60`).bind(uuid).all();
    const state: any = await db.prepare('SELECT * FROM risk_user_state WHERE user_id = ?').bind(uuid).first();
    const risk = await currentRisk(db, uuid);
    const events = (results || []).map((r: any) => {
      let signals: Signal[] = []; let context: any = {};
      try { signals = JSON.parse(r.signals); } catch { /* keep empty */ }
      try { context = JSON.parse(r.context); } catch { /* keep empty */ }
      return { id: r.id, event: r.event, label: describeEvent(r.event), score: r.score, level: r.level, ai_score: r.ai_score, ai_summary: r.ai_summary,
        ai_status: r.ai_status, created_at: r.created_at, signals: signals.map((s) => s.label),
        context: { country: context.country, network: context.as_org, device: [context.browser, context.os].filter(Boolean).join(' on ') } };
    });
    return c.json({ user, current: risk, state: state ? { restriction: state.restriction, restriction_reason: state.restriction_reason,
      restricted_at: state.restricted_at, reviewed_at: state.reviewed_at } : null, events }, 200, noStore);
  });

  app.post('/admin/risk/users/:uuid/restriction', async (c) => {
    const db = c.env.DB;
    const uuid = c.req.param('uuid');
    const user: any = await db.prepare('SELECT uuid, username, email, email_verified FROM users WHERE uuid = ?').bind(uuid).first();
    if (!user) return c.json({ error: 'User not found', code: 'user_not_found' }, 404, noStore);
    const body: any = await c.req.json().catch(() => ({}));
    const restriction = String(body.restriction || '') as Restriction;
    const reason = String(body.reason || '').trim();
    if (!['none', 'sensitive', 'apps', 'all'].includes(restriction)) return c.json({ error: 'Choose what to pause.', code: 'invalid_restriction', field: 'restriction' }, 400, noStore);
    if (restriction !== 'none' && (reason.length < 10 || reason.length > 500)) return c.json({ error: 'Describe the reason in 10 to 500 characters.', code: 'reason_required', field: 'reason' }, 400, noStore);
    const now = unix();
    await db.prepare(`INSERT INTO risk_user_state (user_id, restriction, restriction_reason, restricted_by, restricted_at) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET restriction = excluded.restriction, restriction_reason = excluded.restriction_reason,
      restricted_by = excluded.restricted_by, restricted_at = excluded.restricted_at`)
      .bind(uuid, restriction, restriction === 'none' ? null : reason, 'admin', now).run();
    const revoked = restriction === 'all' ? await d.revokeAll(c, uuid) : 0;
    await d.audit(c, restriction === 'none' ? 'admin_risk_restriction_lifted' : 'admin_risk_restriction_set', { target_user_id: uuid, restriction, reason, session_count: revoked });
    if (restriction !== 'none') {
      const what = restriction === 'all' ? 'Signing in and all account functions are' : restriction === 'apps' ? 'Signing in to Apps is' : 'Security changes are';
      const body2 = `${what} temporarily paused to protect your account. Contact support if you need help.`;
      await db.prepare('INSERT INTO account_security_alerts (id, user_id, severity, title, body, created_at) VALUES (?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), uuid, 'critical', 'Some account functions are paused', body2, now).run();
      if (user.email && user.email_verified) await d.sendEmail(c, user.email, 'security_alert', { username: user.username, severity: 'critical',
        title: 'Some account functions are paused', body: body2, action_url: `${publicOrigin(c)}/user?to=security` }).catch(() => null);
    }
    return c.json({ ok: true, restriction, revoked }, 200, noStore);
  });

  app.post('/admin/risk/users/:uuid/review', async (c) => {
    const uuid = c.req.param('uuid');
    await c.env.DB.prepare('INSERT INTO risk_user_state (user_id, reviewed_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET reviewed_at = excluded.reviewed_at')
      .bind(uuid, unix()).run();
    await d.audit(c, 'admin_risk_reviewed', { target_user_id: uuid });
    return c.json({ ok: true }, 200, noStore);
  });

  app.get('/admin/risk/ai-models', async (c) => {
    if (!d.aiModels) return c.json({ error: 'Billing is not connected.', code: 'ai_unavailable' }, 503, noStore);
    const result = await d.aiModels(c).catch(() => ({ error: 'ai_unavailable' }));
    if ('error' in result) return c.json({ error: 'The list of Billing aliases could not be loaded.', code: result.error }, 502, noStore);
    return c.json(result, 200, noStore);
  });

  // Sends a made-up sample event (no account data) to check the alias end to end.
  app.post('/admin/risk/ai-test', async (c) => {
    if (!d.aiReview) return c.json({ ok: false, code: 'ai_unavailable' }, 200, noStore);
    const settings = await riskSettings(c.env.DB);
    const input = reviewPrompt('sign-in', ['new_country', 'new_network'], { country: 'ZZ', as_org: 'Example network', browser: 'Chrome', os: 'Windows' });
    const result = await d.aiReview(c, input, settings.ai_model, `risk-test-${crypto.randomUUID()}`).catch(() => ({ error: 'ai_unavailable' }));
    await d.audit(c, 'admin_risk_ai_test', { reason_code: settings.ai_model, method: 'error' in result ? String(result.error).slice(0, 40) : 'ok' });
    if ('error' in result) return c.json({ ok: false, code: String(result.error).slice(0, 40), model: settings.ai_model }, 200, noStore);
    const review = parseReview(result.text);
    return c.json(review ? { ok: true, model: settings.ai_model, ...review } : { ok: false, code: 'unparsed', model: settings.ai_model }, 200, noStore);
  });

  app.post('/admin/risk/events/:id/ai-review', async (c) => {
    if (!d.aiReview) return c.json({ error: 'Billing is not connected.', code: 'ai_unavailable' }, 503, noStore);
    const row: any = await c.env.DB.prepare('SELECT id, user_id, event, signals, context FROM risk_events WHERE id = ?').bind(c.req.param('id')).first();
    if (!row) return c.json({ error: 'Event not found.', code: 'event_not_found' }, 404, noStore);
    let signals: Signal[] = []; let ctx: any = {};
    try { signals = JSON.parse(row.signals); } catch { /* keep empty */ }
    try { ctx = JSON.parse(row.context); } catch { /* keep empty */ }
    const settings = await riskSettings(c.env.DB);
    const outcome = await reviewEvent(c, row.id, row.user_id, row.event, signals.map((s) => s.id), ctx, settings.ai_model, `risk-${row.id}-${Date.now().toString(36)}`);
    await d.audit(c, 'admin_risk_ai_rerun', { target_user_id: row.user_id, method: outcome.status });
    return c.json({ ok: outcome.status === 'reviewed', ...outcome }, 200, noStore);
  });

  app.put('/admin/risk/settings', async (c) => {
    const body: any = await c.req.json().catch(() => ({}));
    const mode = String(body.ai_mode || '');
    const model = String(body.ai_model || '').trim();
    if (!['off', 'elevated', 'all'].includes(mode)) return c.json({ error: 'Choose when to use AI review.', code: 'invalid_mode', field: 'ai_mode' }, 400, noStore);
    if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(model)) return c.json({ error: 'Enter a Billing model alias, for example risk-review.', code: 'invalid_model', field: 'ai_model' }, 400, noStore);
    const at = new Date().toISOString();
    for (const [key, value] of [['risk_ai_mode', mode], ['risk_ai_model', model]]) {
      await c.env.DB.prepare('INSERT INTO auth_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .bind(key, JSON.stringify(value), at).run();
    }
    await d.audit(c, 'admin_risk_settings', { method: mode, reason_code: model });
    return c.json({ ok: true, settings: await riskSettings(c.env.DB) }, 200, noStore);
  });
}

/** The user's own security alerts in the notification feed format (ids prefixed sec_). */
export async function securityAlertFeed(db: any, userId: string, summary: boolean) {
  const { results } = await db.prepare(`SELECT id, severity, title, body, created_at, read_at FROM account_security_alerts
    WHERE user_id = ? ${summary ? 'AND read_at IS NULL' : ''} ORDER BY created_at DESC LIMIT 50`).bind(userId).all();
  return (results || []).map((r: any) => ({ id: 'sec_' + r.id, title: r.title, body: r.body, created_at: new Date(Number(r.created_at) * 1000).toISOString(),
    category: 'security', important: true, severity: r.severity, read: Boolean(r.read_at) }));
}

export async function markSecurityAlertsRead(db: any, userId: string, id: string | null) {
  if (id) await db.prepare('UPDATE account_security_alerts SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').bind(unix(), id, userId).run();
  else await db.prepare('UPDATE account_security_alerts SET read_at = ? WHERE user_id = ? AND read_at IS NULL').bind(unix(), userId).run();
}
