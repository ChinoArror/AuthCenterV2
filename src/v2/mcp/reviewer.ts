// Directory reviewer access through the existing Test Identity system (decision D22 / Q6).
// A test identity may authorize MCP clients only when an administrator enabled it for MCP, only for its permitted
// Apps, with scopes filtered by its data scope, and never beyond its own validity. Test identities have no rows in
// `users`, so they can never reach real account data; SubApps see their identity ID as `sub`.
import { signedInAccountCount } from '../../multiAccount';
import type { Context as HonoContext, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { jwtVerify, SignJWT } from 'jose';
import { authenticateAdministrator } from '../../durableSession';
import { centralSession, config, createLoginIntent, validAuthorizeResume } from '../authRoutes';
import { safeJson, type ScopeDef } from './policy';

type Context = HonoContext<any, any, any>;
const now = () => Math.floor(Date.now() / 1000);
const encoder = new TextEncoder();
const sha256Hex = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))].map(b => b.toString(16).padStart(2, '0')).join('');
const cookieName = (c: Context) => new URL(c.req.url).protocol === 'https:' ? '__Host-mcp_reviewer' : 'mcp_reviewer';
const sessionTtl = 1800;

export type OAuthSession = { userId: string; deviceId: string; kind: 'user' | 'admin' | 'test'; identity?: any };

const key = (c: Context) => crypto.subtle.digest('SHA-256', encoder.encode('aryuki-mcp-reviewer:' + config(c).receiptKey)).then(b => new Uint8Array(b));

export async function activeTestIdentity(env: any, id: string) {
  const row: any = await env.DB.prepare(`SELECT * FROM test_identities WHERE id=? AND deleted_at IS NULL`).bind(id).first().catch(() => null);
  if (!row || row.status !== 'active' || row.disabled_at || Date.parse(row.expires_at) <= Date.now() || row.mcp_enabled !== 1) return null;
  return row;
}

export function testIdentityAllowsApp(identity: any, appId: string) {
  const allowed = safeJson<string[]>(identity?.allowed_subapps, []);
  return Array.isArray(allowed) && (allowed.includes('*') || allowed.includes('all') || allowed.includes(appId));
}

/** The same expansion as the Test Identity console (public_write implies all four). */
function effectiveDataScopes(scope: string) {
  return ({ public_read: ['public_read', 'private_read'], public_write: ['public_read', 'public_write', 'private_read', 'private_write'],
    private_write: ['private_read', 'private_write'], private_read: ['private_read'] } as Record<string, string[]>)[scope] ?? ['private_read'];
}

/** A test identity may receive a scope only when its data scope covers the scope's data class and action. */
export function testIdentityAllowsScope(identity: any, def: ScopeDef) {
  if (def.risk === 'critical' || def.requires_role) return false;
  // Test identities have no email address; their profile comes from the test identity itself (never a real account).
  if (def.reserved && def.capability === 'email') return false;
  const granted = effectiveDataScopes(String(identity?.data_scope || 'public_read'));
  const read = def.classification === 'read';
  return granted.includes(`${def.data_class}_${read ? 'read' : 'write'}`);
}

export const testIdentityExpiry = (identity: any) => Math.floor(Date.parse(identity.expires_at) / 1000);

/** The person or reviewer behind an OAuth request: the central session first, then a reviewer session. */
export async function oauthSession(c: Context): Promise<OAuthSession | null> {
  const central = await centralSession(c);
  if (central) return central as OAuthSession;
  const token = getCookie(c, cookieName(c));
  if (!token) return null;
  const verified = await jwtVerify(token, await key(c), { issuer: 'mcp-reviewer', algorithms: ['HS256'] }).catch(() => null);
  const id = verified?.payload.sub;
  if (typeof id !== 'string') return null;
  const identity = await activeTestIdentity(c.env, id);
  return identity ? { userId: identity.id, deviceId: 'test:' + identity.id, kind: 'test', identity } : null;
}

const page = (body: string) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Sign in · Aryuki Account</title><style>
body{font:15px/1.5 system-ui,sans-serif;background:#f6f8fb;color:#1f2430;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border:1px solid #e3e7ee;border-radius:16px;padding:28px;width:min(440px,92vw)}h1{font-size:1.3rem;margin:0 0 6px}
p{color:#5b6472;margin:0 0 16px}form{display:grid;gap:10px;margin:0 0 18px}label{display:grid;gap:4px;font-size:.85rem}
input{padding:10px;border:1px solid #cfd6e0;border-radius:10px;font:inherit}button{padding:11px;border:0;border-radius:10px;font:inherit;font-weight:600;cursor:pointer}
.primary{background:#4f46e5;color:#fff}.secondary{background:#eef0f6;color:#1f2430}hr{border:0;border-top:1px solid #e3e7ee;margin:18px 0}
.error{color:#b42318}</style></head><body><main>${body}</main></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", 'X-Robots-Tag': 'noindex' } });
const escape = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[ch]);

function signInPage(resume: string, error = '') {
  return page(`<h1>Sign in to continue</h1><p>An AI app is asking for access to an App. Sign in to review the request.</p>
<form method="post" action="/oauth/sign-in/account"><input type="hidden" name="continue" value="${escape(resume)}"><button class="primary" type="submit">Continue with your Aryuki account</button></form>
<hr><p><strong>Reviewers</strong> with a test identity can sign in here. Test identities only see sample data.</p>
${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}
<form method="post" action="/oauth/sign-in/reviewer"><input type="hidden" name="continue" value="${escape(resume)}">
<label>Test identity name<input name="name" autocomplete="username" required maxlength="80"></label>
<label>Test identity secret<input name="secret" type="password" autocomplete="current-password" required maxlength="200"></label>
<button class="secondary" type="submit">Sign in as reviewer</button></form>`);
}

export function registerReviewer(app: Hono<{ Bindings: any; Variables: any }>) {
  app.get('/oauth/sign-in', c => {
    const resume = c.req.query('continue') || '';
    return validAuthorizeResume(resume) && resume.startsWith('/oauth/authorize?') ? signInPage(resume) : c.text('Start again from your AI app.', 400);
  });
  app.post('/oauth/sign-in/account', bodyLimit({ maxSize: 4096 }), async c => {
    const form = new URLSearchParams(await c.req.text());
    const resume = form.get('continue') || '';
    if (!resume.startsWith('/oauth/authorize?') || !validAuthorizeResume(resume)) return c.text('Start again from your AI app.', 400);
    // Other accounts still signed in on this browser: offer them (the chooser also has "Sign in to another account").
    if (await signedInAccountCount(c) > 0) return c.redirect('/accounts/choose?' + new URLSearchParams({ continue: resume }), 303);
    if (!await createLoginIntent(c, resume)) return c.text('Start again from your AI app.', 400);
    return c.redirect('/login', 303);
  });
  app.post('/oauth/sign-in/reviewer', bodyLimit({ maxSize: 4096 }), async c => {
    const form = new URLSearchParams(await c.req.text());
    const resume = form.get('continue') || '';
    if (!resume.startsWith('/oauth/authorize?') || !validAuthorizeResume(resume)) return c.text('Start again from your AI app.', 400);
    const name = String(form.get('name') || '').trim().toLowerCase().replace(/^@/, '');
    const secret = String(form.get('secret') || '').trim();
    const row: any = name && secret ? await c.env.DB.prepare(`SELECT ti.*, tis.secret_hash FROM test_identities ti JOIN test_identity_secrets tis ON tis.test_identity_id=ti.id AND tis.status='active'
      WHERE ti.name=? AND ti.deleted_at IS NULL ORDER BY tis.created_at DESC LIMIT 1`).bind(name).first() : null;
    const valid = row && row.secret_hash === await sha256Hex('test-auth:' + secret) && await activeTestIdentity(c.env, row.id);
    await c.env.DB.prepare(`INSERT INTO test_auth_audit_logs (id, test_identity_id, event_type, target_subapp, success, detail, created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(), row?.id ?? null, valid ? 'mcp_reviewer_sign_in' : 'mcp_reviewer_sign_in_failed', null, valid ? 1 : 0, '{}', new Date().toISOString()).run().catch(() => null);
    if (!valid) return signInPage(resume, 'The name or secret is wrong, or this test identity is not enabled for AI agent review.');
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setIssuer('mcp-reviewer').setSubject(row.id).setIssuedAt()
      .setExpirationTime(Math.min(now() + sessionTtl, Math.floor(Date.parse(row.expires_at) / 1000))).sign(await key(c));
    setCookie(c, cookieName(c), token, { path: '/', httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', maxAge: sessionTtl });
    return c.redirect(resume, 303);
  });
  app.get('/admin/mcp/test-identities', async c => {
    if (!await authenticateAdministrator(c)) return c.json({ code: 'admin_authentication_required' }, 401);
    const { results } = await c.env.DB.prepare(`SELECT id, name, display_name, status, allowed_subapps, data_scope, expires_at, mcp_enabled FROM test_identities WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 200`).all();
    return c.json({ items: results }, 200, { 'Cache-Control': 'no-store' });
  });
  app.post('/admin/mcp/test-identities/:id', bodyLimit({ maxSize: 1024 }), async c => {
    const admin: any = await authenticateAdministrator(c);
    const origin = (c as any).get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
    if (!admin || c.req.header('Origin') !== origin) return c.json({ code: 'admin_authentication_required' }, 401);
    const body: any = await c.req.json().catch(() => null);
    if (typeof body?.mcp_enabled !== 'boolean') return c.json({ code: 'invalid_request' }, 400);
    const changed = await c.env.DB.prepare('UPDATE test_identities SET mcp_enabled=?, updated_at=? WHERE id=? AND deleted_at IS NULL').bind(Number(body.mcp_enabled), new Date().toISOString(), c.req.param('id')).run();
    if (!changed.meta.changes) return c.json({ code: 'not_found' }, 404);
    if (!body.mcp_enabled) await import('./extras').then(m => m.revokeUserMcpGrants(c.env, c.req.param('id'), 'test_identity_mcp_disabled'));
    return c.json({ mcp_enabled: body.mcp_enabled }, 200, { 'Cache-Control': 'no-store' });
  });
}
