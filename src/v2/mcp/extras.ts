// App profiles and icons, AI client icons, and MCP phase 3: RFC 7662 introspection, RFC 8693 token exchange,
// personal MCP tokens, restricted DCR, SubApp connection listing, revocation events, account-wide revocation.
// Design: design/mcp-authorization/05, 08, 10, 11, 15.
import type { Context as HonoContext, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { base64url, jwtVerify, SignJWT } from 'jose';
import { authenticateAdministrator } from '../../durableSession';
import { appCommercialAccess, assurance, authenticatedGrant, authenticateClient, centralSession, config, keys, profileClaims } from '../authRoutes';
import { readStorageApp } from '../storageApp';
import { allowedDownstream, canonicalResource, DAY, isLoopback, parseScope, riskRank, safeJson, trustTier, validRedirectUri, type Manifest } from './policy';

type Context = HonoContext<any, any, any>;
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const encoder = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const digest = async (value: string) => base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const randomToken = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const apiError = (c: Context, code: string, status: 400 | 401 | 403 | 404 | 409 | 429 | 503 = 400) => c.json({ code }, status, noStore);
const oauthError = (c: Context, error: string, status: 400 | 401 | 403 = 400, description?: string) => c.json({ error, ...(description ? { error_description: description } : {}) }, status, noStore);
const publicOrigin = (c: Context) => (c as any).get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
const appIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const MAX_ICON_BYTES = 256 * 1024;

// ---------------------------------------------------------------------------------------------------------------------
// PNG icons (stored in D1 as base64; served with a content hash as cache key).

export function pngInfo(bytes: Uint8Array) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || bytes.length > MAX_ICON_BYTES || sig.some((b, i) => bytes[i] !== b)) return null;
  if (String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const width = view.getUint32(16); const height = view.getUint32(20);
  if (width < 16 || height < 16 || width > 2048 || height > 2048) return null;
  return { width, height };
}

const toBase64 = (bytes: Uint8Array) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const fromBase64 = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));

/** Accepts `data:image/png;base64,...` or bare base64. */
export async function decodePng(input: unknown) {
  if (typeof input !== 'string' || input.length > MAX_ICON_BYTES * 1.4) return null;
  const raw = input.replace(/^data:image\/png;base64,/, '');
  let bytes: Uint8Array;
  try { bytes = fromBase64(raw); } catch { return null; }
  if (!pngInfo(bytes)) return null;
  return { base64: toBase64(bytes), key: (await digest(raw)).slice(0, 22) };
}

function pngResponse(base64: string) {
  return new Response(fromBase64(base64), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cross-Origin-Resource-Policy': 'cross-origin' } });
}

export const appIconUrl = (origin: string, appId: string, key: string | null) => key ? `${origin}/api/public/app-icon/${encodeURIComponent(appId)}?v=${key}` : null;
export const clientIconUrl = (origin: string, key: string | null) => key ? `${origin}/api/public/client-icon/${key}` : null;

/** Imports a known client's logo from the logo_uri its vendor publishes in the official client metadata (scheduled). */
export async function importKnownClientIcons(env: any) {
  const { results } = await env.DB.prepare(`SELECT client_id, logo_source_url FROM oauth_known_clients WHERE icon_png IS NULL AND logo_source_url IS NOT NULL AND status='active' LIMIT 5`).all().catch(() => ({ results: [] }));
  for (const row of results as any[]) {
    const url = canonicalResource(row.logo_source_url) ? new URL(row.logo_source_url) : null;
    if (!url) continue;
    const response = await (env.MCP_CIMD_FETCH ?? fetch)(url.href, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!response || response.status !== 200 || !/^image\/png\b/.test(response.headers.get('content-type') || 'image/png')) continue;
    const bytes = new Uint8Array(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
    if (!pngInfo(bytes)) { await env.DB.prepare('UPDATE oauth_known_clients SET logo_source_url=NULL WHERE client_id=?').bind(row.client_id).run(); continue; }
    const base64 = toBase64(bytes);
    await env.DB.prepare('UPDATE oauth_known_clients SET icon_png=?, icon_key=? WHERE client_id=? AND icon_png IS NULL').bind(base64, (await digest(base64)).slice(0, 22), row.client_id).run();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// App profiles: icon, homepage, privacy policy and terms (shown on the consent screen and in the Billing store).

export async function readAppProfile(env: any, appId: string, origin: string) {
  const row: any = await env.DB.prepare('SELECT icon_key, homepage_url, privacy_url, terms_url, description FROM app_profiles WHERE app_id=?').bind(appId).first().catch(() => null);
  return { icon_url: appIconUrl(origin, appId, row?.icon_key ?? null), homepage_url: row?.homepage_url ?? null, privacy_url: row?.privacy_url ?? null,
    terms_url: row?.terms_url ?? null, description: row?.description ?? null };
}

const optionalUrl = (value: unknown) => value === null || value === undefined || value === '' ? null : canonicalResource(value) === null ? undefined : String(value);

async function saveProfile(c: Context, appId: string, body: any, actor: string) {
  const app: any = await c.env.DB.prepare('SELECT app_version FROM apps WHERE app_id=?').bind(appId).first();
  if (!app) return apiError(c, 'app_not_found', 404);
  const homepage = optionalUrl(body.homepage_url); const privacy = optionalUrl(body.privacy_url); const terms = optionalUrl(body.terms_url);
  if ([homepage, privacy, terms].includes(undefined)) return apiError(c, 'invalid_url');
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 300) : null;
  const current: any = await c.env.DB.prepare('SELECT icon_png, icon_key FROM app_profiles WHERE app_id=?').bind(appId).first();
  let icon = { base64: current?.icon_png ?? null, key: current?.icon_key ?? null };
  if (body.icon_png === null) icon = { base64: null, key: null };
  else if (body.icon_png !== undefined) {
    const decoded = await decodePng(body.icon_png);
    if (!decoded) return apiError(c, 'invalid_icon');
    icon = decoded;
  }
  await c.env.DB.prepare(`INSERT INTO app_profiles (app_id,icon_png,icon_key,homepage_url,privacy_url,terms_url,description,updated_by,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(app_id) DO UPDATE SET icon_png=excluded.icon_png, icon_key=excluded.icon_key, homepage_url=excluded.homepage_url, privacy_url=excluded.privacy_url,
    terms_url=excluded.terms_url, description=excluded.description, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .bind(appId, icon.base64, icon.key, homepage, privacy, terms, description, actor, now()).run();
  return c.json(await readAppProfile(c.env, appId, publicOrigin(c)), 200, noStore);
}

async function admin(c: Context, mutate: boolean) {
  const principal: any = await authenticateAdministrator(c);
  if (!principal || (mutate && c.req.header('Origin') !== publicOrigin(c))) return null;
  return 'admin:' + String(principal.sub || 'admin');
}

// ---------------------------------------------------------------------------------------------------------------------
// Grants: revocation events and account-wide revocation.

/** Queues a revocation event for SubApps that registered an events URL (05 §9). */
export async function queueRevocationEvent(env: any, grantId: string, event: 'grant_revoked' | 'grant_suspended' | 'grant_narrowed' | 'client_blocked') {
  const row: any = await env.DB.prepare(`SELECT g.grant_id, g.version, g.resource_id, r.events_url FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.grant_id=?`)
    .bind(grantId).first().catch(() => null);
  if (!row?.events_url) return;
  const policy: any = await env.DB.prepare(`SELECT access_ttl FROM mcp_policies WHERE scope_key='platform'`).first();
  await env.DB.prepare(`INSERT INTO mcp_revocation_outbox (event_id,resource_id,grant_id,grant_version,event,not_after,created_at,next_attempt_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), row.resource_id, grantId, row.version, event, now() + Number(policy?.access_ttl ?? 900) + 60, now(), now()).run();
}

/** Delivers queued events, signed with HMAC-SHA256 keyed by the App's service credential hash (the SubApp derives it). */
export async function deliverRevocationEvents(env: any) {
  const { results } = await env.DB.prepare(`SELECT o.*, r.events_url, r.app_id, v.service_hash FROM mcp_revocation_outbox o JOIN mcp_resources r USING(resource_id)
    JOIN auth_v2_clients v ON v.app_id=r.app_id WHERE o.delivered_at IS NULL AND o.next_attempt_at<=? AND o.not_after>? ORDER BY o.created_at LIMIT 25`).bind(now(), now()).all().catch(() => ({ results: [] }));
  for (const row of results as any[]) {
    const body = JSON.stringify({ event_id: row.event_id, event: row.event, grant_id: row.grant_id, grant_version: row.grant_version, not_after: row.not_after, occurred_at: row.created_at });
    const key = await crypto.subtle.importKey('raw', encoder.encode(row.service_hash), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = base64url.encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body))));
    const response = await (env.MCP_EVENTS_FETCH ?? fetch)(row.events_url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'x-mcp-auth-signature': 'sha256=' + signature }, body }).catch(() => null);
    if (response && response.status >= 200 && response.status < 300) await env.DB.prepare('UPDATE mcp_revocation_outbox SET delivered_at=? WHERE event_id=?').bind(now(), row.event_id).run();
    else await env.DB.prepare('UPDATE mcp_revocation_outbox SET attempts=attempts+1, next_attempt_at=? WHERE event_id=?').bind(now() + Math.min(300, 15 * 2 ** row.attempts), row.event_id).run();
  }
  await env.DB.prepare('DELETE FROM mcp_revocation_outbox WHERE not_after <= ? OR delivered_at <= ?').bind(now() - DAY, now() - DAY).run().catch(() => null);
}

/** Password reset, sign out everywhere, MFA reset, account disabled or paused, risk hold 'all' (10 §8.1). */
export async function revokeUserMcpGrants(env: any, userId: string, reason: string) {
  const { results } = await env.DB.prepare(`SELECT grant_id FROM mcp_grants WHERE user_id=? AND status IN ('active','suspended')`).bind(userId).all().catch(() => ({ results: [] }));
  const { revokeGrant } = await import('./routes');
  for (const row of results as any[]) await revokeGrant(env, row.grant_id, 'system', reason);
  return results.length;
}

// ---------------------------------------------------------------------------------------------------------------------
// Service authentication for SubApps: existing header, or HTTP Basic (App ID : service credential).

async function serviceApp(c: Context, formClientId?: string | null) {
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(c.req.header('authorization') || '');
  if (basic) {
    const raw = atob(basic[1]); const split = raw.indexOf(':');
    if (split < 1) return null;
    const appId = decodeURIComponent(raw.slice(0, split)); const secret = decodeURIComponent(raw.slice(split + 1));
    if (!appIdPattern.test(appId) || secret.length < 24) return null;
    const row: any = await c.env.DB.prepare(`SELECT v.app_id FROM auth_v2_clients v JOIN apps a ON a.app_id=v.app_id WHERE v.app_id=? AND v.service_hash=? AND v.enabled=1 AND a.status='active'`)
      .bind(appId, await digest(secret)).first();
    return row?.app_id ?? null;
  }
  const client = await authenticateClient(c, formClientId);
  return client?.app_id ?? null;
}

async function activeManifestFor(env: any, resourceId: string): Promise<Manifest | null> {
  const row: any = await env.DB.prepare(`SELECT m.manifest_json FROM mcp_resources r JOIN mcp_manifest_revisions m ON m.resource_id=r.resource_id AND m.revision=r.active_revision WHERE r.resource_id=?`)
    .bind(resourceId).first();
  return row ? safeJson<Manifest | null>(row.manifest_json, null) : null;
}

type Verified = { kind: 'mcp' | 'manual'; grant: any; resource: any; scopes: string[]; exp: number; clientId: string; acr: string };

/** Verifies an MCP access token or personal MCP token presented to a resource of `appId`. */
async function verifySubject(c: Context, token: string, appId: string): Promise<Verified | null> {
  const env = c.env;
  const pat = /^mcp_pat_([0-9a-f-]{36})\.[A-Za-z0-9_-]{43}$/.exec(token);
  if (pat) {
    const grant: any = await env.DB.prepare(`SELECT g.*, r.app_id, r.resource_uri, r.status AS resource_status FROM mcp_grants g JOIN mcp_resources r USING(resource_id)
      WHERE g.grant_id=? AND g.token_hash=? AND g.kind='manual'`).bind(pat[1], await digest(token)).first();
    if (!grant || grant.app_id !== appId || grant.status !== 'active' || grant.authorized_expires_at <= now() || !['active', 'retiring'].includes(grant.resource_status)) return null;
    const { results } = await env.DB.prepare(`SELECT scope FROM mcp_grant_scopes WHERE grant_id=? AND state='active' AND expires_at>?`).bind(grant.grant_id, now()).all();
    return { kind: 'manual', grant, resource: { resource_id: grant.resource_id, resource_uri: grant.resource_uri, app_id: grant.app_id },
      scopes: results.map((r: any) => r.scope), exp: grant.authorized_expires_at, clientId: 'personal-token', acr: grant.acr };
  }
  const conf = config(c);
  const key = await keys(conf);
  const verified = await jwtVerify(token, key.publicKey, { issuer: conf.issuer, typ: 'at+jwt', algorithms: ['ES256'] }).catch(() => null);
  const p: any = verified?.payload;
  if (!p || p.token_use !== 'mcp' || typeof p.gid !== 'string') return null;
  const grant: any = await env.DB.prepare(`SELECT g.*, r.app_id, r.resource_uri FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.grant_id=?`).bind(p.gid).first();
  if (!grant || grant.app_id !== appId || grant.resource_uri !== p.aud || !['active', 'suspended'].includes(grant.status)) return null;
  // Scopes removed or ended since issuance are no longer honoured by status checks.
  const { results } = await env.DB.prepare(`SELECT scope FROM mcp_grant_scopes WHERE grant_id=? AND state='active'`).bind(p.gid).all();
  const live = new Set(results.map((r: any) => r.scope));
  const scopes = String(p.scope || '').split(' ').filter(s => live.has(s));
  return { kind: 'mcp', grant, resource: { resource_id: grant.resource_id, resource_uri: grant.resource_uri, app_id: grant.app_id }, scopes, exp: p.exp, clientId: String(p.client_id), acr: String(p.acr || 'aal1') };
}

async function markActivity(env: any, grantId: string, source: 'exchange' | 'manual_token') {
  const hour = Math.floor(now() / 3600) * 3600;
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO mcp_activity_marks (grant_id,hour,source) VALUES (?,?,?)').bind(grantId, hour, source),
    env.DB.prepare(`UPDATE mcp_grants SET last_meaningful_activity_at=MAX(last_meaningful_activity_at, ?) WHERE grant_id=?`).bind(now(), grantId),
  ]).catch(() => null);
}

// ---------------------------------------------------------------------------------------------------------------------
// RFC 7662 introspection for resource servers (status checks, personal tokens).

async function introspect(c: Context) {
  const form = new URLSearchParams(await c.req.text());
  const appId = await serviceApp(c, form.get('client_id'));
  if (!appId) return oauthError(c, 'invalid_client', 401);
  const inactive = () => c.json({ active: false }, 200, noStore);
  if (form.get('token_type_hint') === 'grant_status') {
    const grant: any = await c.env.DB.prepare(`SELECT g.status, g.version FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.grant_id=? AND r.app_id=?`)
      .bind(form.get('gid') || '', appId).first();
    return c.json({ active: grant?.status === 'active', gv: grant?.version ?? null }, 200, noStore);
  }
  const subject = await verifySubject(c, form.get('token') || '', appId);
  if (!subject || subject.grant.status !== 'active' || !subject.scopes.length) return inactive();
  if (subject.kind === 'manual') await markActivity(c.env, subject.grant.grant_id, 'manual_token');
  const manifest = await activeManifestFor(c.env, subject.resource.resource_id);
  const defs = new Map((manifest?.scopes ?? []).map(s => [s.name, s]));
  const { results: states } = await c.env.DB.prepare('SELECT scope, state, expires_at FROM mcp_grant_scopes WHERE grant_id=?').bind(subject.grant.grant_id).all();
  const out: any = { active: true, sub: subject.grant.user_id, client_id: subject.clientId, aud: subject.resource.resource_uri, scope: subject.scopes.join(' '),
    exp: subject.exp, gid: subject.grant.grant_id, gv: subject.grant.version, token_use: subject.kind === 'manual' ? 'personal' : 'mcp', acr: subject.acr,
    scope_states: Object.fromEntries((states as any[]).map(s => [s.scope, { state: s.state, ends_at: s.expires_at, title: defs.get(s.scope)?.text.en?.title ?? s.scope }])) };
  const client: any = await c.env.DB.prepare('SELECT claimed_name, registration, trust_override FROM oauth_clients WHERE client_id=?').bind(subject.clientId).first();
  out.client = { name: client?.claimed_name ?? subject.clientId, registration: client?.registration ?? null };
  // Reserved identity scopes (independent): current values read from AuthCenter on every call, never stored by the SubApp.
  const wantsProfile = subject.scopes.includes(subject.resource.app_id + ':profile:read');
  const wantsEmail = subject.scopes.includes(subject.resource.app_id + ':email:read');
  if (wantsProfile || wantsEmail) {
    const identity = await identityFor(c, subject.grant);
    if (wantsProfile) out.profile = { account_id: identity.account_id, username: identity.username, name: identity.name, avatar_url: identity.avatar_url };
    if (wantsEmail) { out.email = identity.email; out.email_verified = identity.email_verified; }
  }
  return c.json(out, 200, noStore);
}

/** Profile and email for a grant's subject. Test identities expose only their own display data and never an email address. */
async function identityFor(c: Context, grant: any) {
  if (grant.identity_kind === 'test') {
    const row: any = await c.env.DB.prepare('SELECT name, display_name FROM test_identities WHERE id=?').bind(grant.user_id).first().catch(() => null);
    return { account_id: String(grant.user_id), username: row?.name ?? null, name: row?.display_name || row?.name || null, avatar_url: null, email: null, email_verified: false };
  }
  const p: any = await profileClaims(c, grant.user_id, grant.identity_kind === 'admin' ? 'admin' : 'user');
  return { account_id: String(p.uuid ?? grant.user_id), username: p.username ?? null, name: p.name ?? null, avatar_url: p.avatar_url ?? null,
    email: p.email ?? null, email_verified: Boolean(p.email_verified) };
}

// ---------------------------------------------------------------------------------------------------------------------
// RFC 8693 token exchange: MCP token (or personal token) -> short-lived delegated token for Billing (05 §4.3).

export async function tokenExchange(c: Context, form: URLSearchParams) {
  const appId = await serviceApp(c, form.get('client_id'));
  if (!appId) return oauthError(c, 'invalid_client', 401);
  if (form.get('subject_token_type') !== 'urn:ietf:params:oauth:token-type:access_token' || form.has('actor_token')) return oauthError(c, 'invalid_request');
  const audience = form.get('audience') || appId;
  if (audience !== appId) return oauthError(c, 'invalid_target');
  const subject = await verifySubject(c, form.get('subject_token') || '', appId);
  if (!subject) return oauthError(c, 'invalid_request', 400, 'subject token is not valid for this App');
  const manifest = await activeManifestFor(c.env, subject.resource.resource_id);
  const defs = new Map((manifest?.scopes ?? []).map(s => [s.name, s]));
  const registry: any = await c.env.DB.prepare(`SELECT config_json FROM app_version_commands WHERE app_id=? AND state='applied'`).bind(appId).first().catch(() => null);
  const allowed = allowedDownstream(registry ? safeJson<any>(registry.config_json, null) : null);
  const storage = await readStorageApp(c, appId);
  if (!storage) allowed.delete('storage:meter');
  let consented = new Set(subject.scopes.flatMap(s => defs.get(s)?.downstream ?? []));
  // Entitlement-only suspension (D17): only Billing status reads remain; any other suspension or lost access ends it.
  const access = subject.grant.user_id === 'admin' || await appCommercialAccess(c.env, appId, subject.grant.user_id);
  if (subject.grant.status === 'suspended' || !access) {
    if (subject.grant.status === 'suspended' && subject.grant.status_reason !== 'entitlement') return oauthError(c, 'invalid_request', 400, 'grant suspended');
    if (!subject.scopes.includes(`${appId}:billing:read`)) return oauthError(c, 'invalid_scope');
    consented = new Set(['billing:read']);
  }
  const requested = (form.get('scope') || '').split(' ').filter(Boolean);
  const capabilities = (requested.length ? requested : [...consented]).filter(cap => consented.has(cap) && allowed.has(cap));
  if (!capabilities.length) return oauthError(c, 'invalid_scope');
  const conf = config(c); const key = await keys(conf);
  const t = now(); const exp = Math.min(t + 300, subject.exp);
  if (exp <= t) return oauthError(c, 'invalid_request', 400, 'subject token expired');
  const token = await new SignJWT({ client_id: appId, scope: ['app:delegated', ...capabilities].join(' '), gid: subject.grant.grant_id, gv: subject.grant.version,
    token_use: 'delegated', act: { sub: 'client:' + subject.clientId } })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: key.jwk.kid }).setIssuer(conf.issuer).setAudience(appId).setSubject(subject.grant.user_id)
    .setJti(crypto.randomUUID()).setIssuedAt(t).setExpirationTime(exp).sign(key.privateKey);
  await markActivity(c.env, subject.grant.grant_id, 'exchange');
  return c.json({ access_token: token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: exp - t,
    scope: ['app:delegated', ...capabilities].join(' ') }, 200, noStore);
}

/**
 * Delegated tokens at the existing /v2/auth/introspect (Billing's contract unchanged): returns a Response for delegated
 * tokens, or null so the caller continues with the BFF token path. Identity-only introspection of a delegated token is refused.
 */
export async function delegatedIntrospection(c: Context, appId: string, requiredScope: unknown): Promise<Response | null> {
  const bearer = /^Bearer ([A-Za-z0-9._~-]{1,4096})$/.exec(c.req.header('authorization') || '')?.[1];
  if (!bearer) return null;
  const conf = config(c); const key = await keys(conf);
  const verified = await jwtVerify(bearer, key.publicKey, { issuer: conf.issuer, audience: appId, typ: 'at+jwt', algorithms: ['ES256'] }).catch(() => null);
  const p: any = verified?.payload;
  if (!p || p.token_use !== 'delegated') return null;
  const deny = (status: 401 | 403, code: string) => c.json({ code }, status, noStore);
  if (typeof requiredScope !== 'string') return deny(403, 'insufficient_scope');
  const capabilities = String(p.scope || '').split(' ');
  if (!capabilities.includes(requiredScope)) return deny(403, 'insufficient_scope');
  const grant: any = await c.env.DB.prepare(`SELECT g.status, g.status_reason, g.user_id, r.app_id FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.grant_id=?`).bind(p.gid).first();
  if (!grant || grant.app_id !== appId || grant.user_id !== p.sub) return deny(401, 'invalid_token');
  if (grant.status !== 'active' && !(grant.status === 'suspended' && grant.status_reason === 'entitlement' && requiredScope === 'billing:read')) return deny(401, 'invalid_token');
  const app: any = await c.env.DB.prepare(`SELECT app_version, status FROM apps WHERE app_id=?`).bind(appId).first();
  if (app?.app_version !== 'v2' || app.status !== 'active') return deny(403, 'insufficient_scope');
  const registry: any = await c.env.DB.prepare(`SELECT config_json FROM app_version_commands WHERE app_id=? AND state='applied'`).bind(appId).first().catch(() => null);
  if (!allowedDownstream(registry ? safeJson<any>(registry.config_json, null) : null).has(requiredScope)) return deny(403, 'insufficient_scope');
  const storage = requiredScope === 'storage:meter' ? await readStorageApp(c, appId) : null;
  if (requiredScope === 'storage:meter' && !storage) return deny(403, 'insufficient_scope');
  return c.json({ active: true, sub: p.sub, client_id: appId, sid: p.gid, act: p.act, ...(storage ? { storage } : {}) }, 200, noStore);
}

// ---------------------------------------------------------------------------------------------------------------------
// Restricted Dynamic Client Registration (RFC 7591; public clients only).

async function register(c: Context) {
  const body: any = await c.req.json().catch(() => null);
  const invalid = (description: string) => c.json({ error: 'invalid_client_metadata', error_description: description }, 400, noStore);
  if (!body || typeof body !== 'object') return invalid('JSON body required');
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 8 || !uris.every(validRedirectUri)) return c.json({ error: 'invalid_redirect_uri' }, 400, noStore);
  const type = body.application_type ?? (uris.every(isLoopback) ? 'native' : 'web');
  if (!['web', 'native'].includes(type)) return invalid('application_type must be web or native');
  if (type === 'web' && uris.some(isLoopback)) return c.json({ error: 'invalid_redirect_uri', error_description: 'web clients need HTTPS redirects' }, 400, noStore);
  if ((body.token_endpoint_auth_method ?? 'none') !== 'none') return invalid('only public clients (none) can register');
  if (body.grant_types && (!Array.isArray(body.grant_types) || body.grant_types.some((g: unknown) => !['authorization_code', 'refresh_token'].includes(String(g))))) return invalid('unsupported grant_types');
  if (body.response_types && (!Array.isArray(body.response_types) || body.response_types.some((r: unknown) => r !== 'code'))) return invalid('unsupported response_types');
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : null;
  if (!name) return invalid('client_name required');
  const ipHash = await digest('dcr:' + (c.req.header('cf-connecting-ip') || 'unknown'));
  const recent: any = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM oauth_dcr_registrations WHERE ip_hash=? AND created_at>?').bind(ipHash, now() - 3600).first();
  if (Number(recent?.n ?? 0) >= 10) return c.json({ error: 'temporarily_unavailable', error_description: 'too many registrations' }, 429, noStore);
  const clientId = 'dcr_' + crypto.randomUUID();
  const domain = uris.find((u: string) => !isLoopback(u)) ? new URL(uris.find((u: string) => !isLoopback(u))).hostname : null;
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO oauth_clients (client_id,registration,application_type,claimed_name,domain,token_auth_method,metadata_json,metadata_hash,created_at) VALUES (?,?,?,?,?,'none',?,?,?)`)
      .bind(clientId, 'dcr', type, name, domain, JSON.stringify({ client_uri: body.client_uri ?? null, software_id: body.software_id ?? null }), '', now()),
    ...uris.map((u: string) => c.env.DB.prepare('INSERT INTO oauth_client_redirects (client_id,redirect_uri) VALUES (?,?)').bind(clientId, u)),
    c.env.DB.prepare('INSERT INTO oauth_dcr_registrations (client_id,ip_hash,created_at) VALUES (?,?,?)').bind(clientId, ipHash, now()),
  ]);
  return c.json({ client_id: clientId, client_id_issued_at: now(), client_name: name, redirect_uris: uris, application_type: type, token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201, noStore);
}

// ---------------------------------------------------------------------------------------------------------------------
// Personal MCP tokens (grants of kind 'manual'): scoped, at most the policy maximum, MFA-verified session required.

async function createPersonalToken(c: Context) {
  if (c.req.header('Origin') !== publicOrigin(c)) return apiError(c, 'invalid_origin', 403);
  const session = await centralSession(c);
  if (!session) return apiError(c, 'login_required', 401);
  const context = await assurance(c, { device_id: session.deviceId, device_kind: session.kind as any });
  if (context.acr !== 'aal2') return apiError(c, 'two_step_verification_required', 403);
  const body: any = await c.req.json().catch(() => null);
  const resource: any = body && typeof body.resource_id === 'string' ? await c.env.DB.prepare(`SELECT * FROM mcp_resources WHERE resource_id=? AND status='active' AND allow_manual_tokens=1`).bind(body.resource_id).first() : null;
  if (!resource) return apiError(c, 'personal_tokens_not_allowed', 404);
  if (session.kind !== 'admin' && !await appCommercialAccess(c.env, resource.app_id, session.userId)) return apiError(c, 'no_app_access', 403);
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 60) : '';
  if (!label) return apiError(c, 'label_required');
  const policy: any = await c.env.DB.prepare(`SELECT * FROM mcp_policies WHERE scope_key='platform'`).first();
  const days = Number(body.expires_in_days);
  if (!Number.isSafeInteger(days) || days < 1 || days * DAY > policy.manual_max) return apiError(c, 'invalid_expiry');
  const manifest = await activeManifestFor(c.env, resource.resource_id);
  const defs = new Map((manifest?.scopes ?? []).map(s => [s.name, s]));
  const scopes: string[] = Array.isArray(body.scopes) ? body.scopes.filter((s: unknown) => typeof s === 'string' && defs.get(s)?.status === 'active' && defs.get(s)!.risk !== 'critical') : [];
  if (!scopes.length) return apiError(c, 'no_scopes_selected');
  const grantId = crypto.randomUUID(); const token = `mcp_pat_${grantId}.${randomToken()}`; const t = now(); const expires = t + days * DAY;
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO mcp_grants (grant_id,user_id,identity_kind,client_id,resource_id,kind,label,status,selected_duration,authorized_expires_at,idle_timeout,high_idle_timeout,
      last_meaningful_activity_at,policy_version,acr,consented_at,created_at,token_hash,token_prefix) VALUES (?,?,?,'personal-token',?,'manual',?,'active',?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(grantId, session.userId, session.kind === 'admin' ? 'admin' : 'user', resource.resource_id, label, `P${days}D`, expires, days * DAY, days * DAY, t, policy.version, context.acr, t, t,
        await digest(token), token.slice(0, 16)),
    ...scopes.map(s => c.env.DB.prepare(`INSERT INTO mcp_grant_scopes (grant_id,scope,consented_major,high_risk,expires_at,state,granted_at) VALUES (?,?,?,?,?,'active',?)`)
      .bind(grantId, s, defs.get(s)!.major, Number(riskRank[defs.get(s)!.risk] >= 2), riskRank[defs.get(s)!.risk] >= 2 ? Math.min(expires, t + policy.high_max) : expires, t)),
  ]);
  await c.env.DB.prepare(`INSERT INTO mcp_audit (id,occurred_at,actor,event,user_id,client_id,resource_id,grant_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), t, 'user:' + session.userId, 'personal_token_created', session.userId, 'personal-token', resource.resource_id, grantId, JSON.stringify({ scopes, days })).run();
  await notifyUser(c, session.userId, 'A personal MCP token was created', `A personal MCP token named "${label}" was created for ${resource.display_name}. If this wasn't you, remove it under Connected agents and change your password.`);
  return c.json({ token, grant_id: grantId, prefix: token.slice(0, 16), expires_at: expires }, 200, noStore);
}

/** E-mail notices for security-relevant MCP events (10 §9). Best effort; never blocks the operation. */
export async function notifyUser(c: Context, userId: string, title: string, message: string) {
  try {
    const user: any = await c.env.DB.prepare(`SELECT email, username, name FROM users WHERE uuid=? AND email IS NOT NULL AND email_verified=1 AND status='active'`).bind(userId).first();
    if (!user) return;
    const { enqueueEmail } = await import('../../emailAuthFeature');
    await enqueueEmail(c as any, String(user.email), 'app_notice', { username: user.name || user.username, title, body: message,
      action_url: `${publicOrigin(c)}/user?to=agents`, action_label: 'Review connected agents', product: 'Aryuki Account' }, '', { dedupeKey: 'mcp:' + (await digest(userId + title + message + Math.floor(now() / 600))).slice(0, 40) });
  } catch { /* notices are best effort */ }
}

// ---------------------------------------------------------------------------------------------------------------------
// SubApp API: the authorized person's agents connected to this App (icon, client identity, endpoint, permissions).

async function connections(c: Context) {
  const body: any = await c.req.json().catch(() => null);
  const client = await authenticateClient(c, body?.client_id);
  if (!client) return apiError(c, 'invalid_client', 401);
  const grant = await authenticatedGrant(c, client.app_id);
  if (!grant) return apiError(c, 'invalid_token', 401);
  const origin = publicOrigin(c);
  const { results } = await c.env.DB.prepare(`SELECT g.grant_id, g.client_id, g.kind, g.label, g.status, g.status_reason, g.created_at, g.last_meaningful_activity_at, g.authorized_expires_at,
      r.resource_uri, o.claimed_name, o.domain, o.registration, o.trust_override, k.product_name, k.vendor_name, k.icon_key
    FROM mcp_grants g JOIN mcp_resources r USING(resource_id) JOIN oauth_clients o ON o.client_id=g.client_id LEFT JOIN oauth_known_clients k ON k.client_id=g.client_id AND k.status='active'
    WHERE r.app_id=? AND g.user_id=? AND g.status IN ('active','suspended') ORDER BY g.created_at DESC LIMIT 100`).bind(client.app_id, grant.user_id).all();
  const items = [];
  for (const row of results as any[]) {
    const { results: scopes } = await c.env.DB.prepare(`SELECT scope, state, expires_at FROM mcp_grant_scopes WHERE grant_id=? AND state<>'removed'`).bind(row.grant_id).all();
    const redirects = (await c.env.DB.prepare('SELECT redirect_uri FROM oauth_client_redirects WHERE client_id=?').bind(row.client_id).all()).results.map((r: any) => r.redirect_uri);
    const tier = row.kind === 'manual' ? 'personal' : trustTier({ registration: row.registration, trust_override: row.trust_override, redirect: redirects[0] ?? 'http://localhost/', known: row.product_name ? { status: 'active', official_redirect_hosts_json: '[]' } as any : null });
    items.push({ grant_id: row.grant_id, kind: row.kind, label: row.kind === 'manual' ? row.label : null, status: row.status, status_reason: row.status_reason,
      client: { client_id: row.kind === 'manual' ? null : row.client_id, name: row.product_name ?? row.claimed_name, vendor: row.vendor_name ?? null, verified_by_registry: Boolean(row.product_name),
        tier, icon_url: clientIconUrl(origin, row.icon_key), domain: row.domain, redirect_hosts: [...new Set(redirects.map((u: string) => isLoopback(u) ? 'localhost' : new URL(u).hostname))] },
      resource: row.resource_uri, scopes, created_at: row.created_at, last_used_at: row.last_meaningful_activity_at, expires_at: row.authorized_expires_at });
  }
  return c.json({ items }, 200, noStore);
}

// ---------------------------------------------------------------------------------------------------------------------

export function registerMcpExtras(app: Hono<{ Bindings: any; Variables: any }>) {
  // Deliver revocation events as soon as a change that can queue them completes; the scheduled job retries failures.
  const deliverAfter = async (c: Context, next: () => Promise<void>) => {
    await next();
    if (c.req.method !== 'POST' || c.res.status >= 400) return;
    let ctx: any = null;
    try { ctx = c.executionCtx; } catch { return; } // no execution context (tests)
    ctx?.waitUntil?.(deliverRevocationEvents(c.env).catch(() => null));
  };
  for (const path of ['/api/account/agents/*', '/admin/mcp/*', '/oauth/revoke', '/oauth/token']) app.use(path, deliverAfter);
  app.get('/api/public/app-icon/:app_id', async c => {
    const row: any = await c.env.DB.prepare('SELECT icon_png FROM app_profiles WHERE app_id=?').bind(c.req.param('app_id')).first().catch(() => null);
    return row?.icon_png ? pngResponse(row.icon_png) : c.body(null, 404, { 'Cache-Control': 'public, max-age=300' });
  });
  app.get('/api/public/client-icon/:key', async c => {
    const row: any = await c.env.DB.prepare('SELECT icon_png FROM oauth_known_clients WHERE icon_key=?').bind(c.req.param('key')).first().catch(() => null);
    return row?.icon_png ? pngResponse(row.icon_png) : c.body(null, 404, { 'Cache-Control': 'public, max-age=300' });
  });
  app.get('/admin/mcp/app-profiles/:id', async c => {
    if (!await admin(c, false)) return apiError(c, 'admin_authentication_required', 401);
    return c.json(await readAppProfile(c.env, c.req.param('id'), publicOrigin(c)), 200, noStore);
  });
  app.put('/admin/mcp/app-profiles/:id', bodyLimit({ maxSize: 400 * 1024 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const body: any = await c.req.json().catch(() => null);
    return body ? saveProfile(c, c.req.param('id'), body, actor) : apiError(c, 'invalid_request');
  });
  app.put('/admin/mcp/known-clients/icon', bodyLimit({ maxSize: 400 * 1024 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const body: any = await c.req.json().catch(() => null);
    const decoded = body?.icon_png === null ? { base64: null, key: null } : await decodePng(body?.icon_png);
    if (!body || typeof body.client_id !== 'string' || !decoded) return apiError(c, 'invalid_icon');
    const changed = await c.env.DB.prepare('UPDATE oauth_known_clients SET icon_png=?, icon_key=?, version=version+1, updated_by=?, updated_at=? WHERE client_id=?')
      .bind(decoded.base64, decoded.key, actor, now(), body.client_id).run();
    return changed.meta.changes ? c.json({ icon_url: clientIconUrl(publicOrigin(c), decoded.key) }, 200, noStore) : apiError(c, 'client_not_found', 404);
  });
  app.post('/admin/mcp/known-clients/import-icons', async c => {
    if (!await admin(c, true)) return apiError(c, 'admin_authentication_required', 401);
    await importKnownClientIcons(c.env);
    return c.json({ done: true }, 200, noStore);
  });
  app.post('/oauth/introspect', bodyLimit({ maxSize: 8192 }), async c => {
    try { return await introspect(c); } catch { return oauthError(c, 'temporarily_unavailable' as any, 400); }
  });
  app.post('/oauth/register', bodyLimit({ maxSize: 8192 }), async c => {
    try { return await register(c); } catch { return c.json({ error: 'temporarily_unavailable' }, 503, noStore); }
  });
  app.post('/api/account/agents/tokens', bodyLimit({ maxSize: 4096 }), async c => {
    try { return await createPersonalToken(c); } catch { return apiError(c, 'agents_unavailable', 503); }
  });
  app.get('/api/account/agents/token-resources', async c => {
    const session = await centralSession(c);
    if (!session) return apiError(c, 'login_required', 401);
    const { results } = await c.env.DB.prepare(`SELECT r.resource_id, r.display_name, r.app_id, a.app_name, r.active_revision FROM mcp_resources r LEFT JOIN apps a USING(app_id)
      WHERE r.status='active' AND r.allow_manual_tokens=1`).all();
    const out = [];
    for (const row of results as any[]) {
      const manifest = await activeManifestFor(c.env, row.resource_id);
      out.push({ resource_id: row.resource_id, name: row.app_name ?? row.app_id, resource: row.display_name,
        scopes: (manifest?.scopes ?? []).filter(s => s.status === 'active' && s.risk !== 'critical').map(s => ({ name: s.name, title: s.text.en?.title ?? s.name, risk: s.risk })) });
    }
    const policy: any = await c.env.DB.prepare(`SELECT manual_max FROM mcp_policies WHERE scope_key='platform'`).first();
    return c.json({ resources: out, max_days: Math.floor(Number(policy?.manual_max ?? 90 * DAY) / DAY) }, 200, noStore);
  });
  app.post('/v2/auth/mcp-connections', bodyLimit({ maxSize: 4096 }), async c => {
    try { return await connections(c); } catch { return apiError(c, 'auth_v2_unavailable', 503); }
  });
}

export { parseScope };
