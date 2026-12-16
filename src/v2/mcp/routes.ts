// MCP authorization server: standard OAuth endpoints beside the unchanged /v2/auth/* contract.
// Design: design/mcp-authorization/05-architecture.md, 08-api-contracts.md, 10-lifecycle-and-security.md.
import type { Context as HonoContext, Hono } from 'hono';
type Context = HonoContext<any, any, any>;
import { bodyLimit } from 'hono/body-limit';
import { base64url, compactDecrypt, CompactEncrypt, createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import { authenticateAdministrator } from '../../durableSession';
import { restrictionFor } from '../../risk';
import { appCommercialAccess, assurance, authenticateClient, centralSession, config, createLoginIntent, keys } from '../authRoutes';
import { clientIconUrl, notifyUser, queueRevocationEvent, readAppProfile, tokenExchange } from './extras';
import { activeTestIdentity, oauthSession, testIdentityAllowsApp, testIdentityAllowsScope, testIdentityExpiry, type OAuthSession } from './reviewer';
import { methodsFor } from '../mfa';
import {
  allowedDownstream, canonicalResource, DAY, durationOptions, durationSeconds, evaluateGrant, expandImplied, isLoopback, needsSourceNotice,
  parseScope, policyLimits, redirectMatches, reservedGroup, riskRank, safeJson, scopeExpiry, tierAllowsRisk, trustTier, validateManifest, validPolicy,
  validRedirectUri, type KnownClient, type Manifest, type Policy, type ScopeDef, type Tier,
} from './policy';

const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const now = () => Math.floor(Date.now() / 1000);
const randomToken = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (value: string) => base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const codeTtl = 60;
const consentTtl = 600;
const appIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

type Env = any;
type Client = { client_id: string; registration: string; application_type: string; claimed_name: string; domain: string | null;
  token_auth_method: string; secret_hash: string | null; trust_override: string | null; metadata_json: string; metadata_expires_at: number | null };

function oauthError(c: Context, error: string, status: 400 | 401 | 403 | 503 = 400, description?: string) {
  return c.json({ error, ...(description ? { error_description: description } : {}) }, status, noStore);
}
const apiError = (c: Context, code: string, status: 400 | 401 | 403 | 404 | 409 | 503 = 400) => c.json({ code }, status, noStore);
const publicOrigin = (c: Context) => (c as any).get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
const sameOrigin = (c: Context) => c.req.header('Origin') === publicOrigin(c);
const devLoopback = (c: Context) => c.env.ENVIRONMENT !== 'production';

async function audit(env: Env, actor: string, event: string, ids: { user?: string | null; client?: string | null; resource?: string | null; grant?: string | null }, detail?: unknown) {
  await env.DB.prepare(`INSERT INTO mcp_audit (id,occurred_at,actor,event,user_id,client_id,resource_id,grant_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), now(), actor, event, ids.user ?? null, ids.client ?? null, ids.resource ?? null, ids.grant ?? null,
      detail === undefined ? null : JSON.stringify(detail)).run().catch(() => null);
}

export async function readPolicy(env: Env, resourceId?: string): Promise<Policy> {
  const platform: any = await env.DB.prepare(`SELECT * FROM mcp_policies WHERE scope_key='platform'`).first();
  const base: Policy = platform ?? { access_ttl: 600, std_idle: 90 * DAY, std_max: 365 * DAY, high_idle: 14 * DAY, high_max: 90 * DAY,
    manual_max: 90 * DAY, replay_window: 10, consent_reuse: 180 * DAY, version: 1 };
  if (!resourceId) return base;
  const override: any = await env.DB.prepare(`SELECT * FROM mcp_policies WHERE scope_key=?`).bind('resource:' + resourceId).first();
  if (!override) return base;
  // Resource overrides may only tighten platform policy.
  const out: any = { ...base };
  for (const key of Object.keys(policyLimits)) if (key !== 'replay_window') out[key] = Math.min(base[key as keyof Policy] as number, override[key]);
  out.replay_window = Math.min(base.replay_window, override.replay_window);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Clients: pre-registered or Client ID Metadata Documents (CIMD). DCR is a later phase.

function privateHost(hostname: string) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.') && !h.includes(':')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return h.includes(':');   // IPv6 literals are not accepted as CIMD hosts
}

export function cimdUrl(value: string) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.pathname === '/' || url.hash || url.username || url.password || privateHost(url.hostname)) return null;
  return url;
}

async function fetchCimd(env: Env, clientId: string) {
  const url = cimdUrl(clientId);
  if (!url) return null;
  const fetcher: typeof fetch = env.MCP_CIMD_FETCH ?? fetch;
  const response = await fetcher(url.href, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!response || response.status !== 200) return null;
  const length = Number(response.headers.get('content-length') || 0);
  if (length > 5120) return null;
  const text = await response.text().catch(() => '');
  if (text.length > 5120) return null;
  const doc = safeJson<any>(text, null);
  if (!doc || doc.client_id !== clientId || typeof doc.client_name !== 'string' || !doc.client_name.trim()
      || !Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || doc.redirect_uris.length > 16 || !doc.redirect_uris.every(validRedirectUri)) return null;
  const method = doc.token_endpoint_auth_method ?? 'none';
  if (!['none', 'private_key_jwt'].includes(method) || (method === 'private_key_jwt' && typeof doc.jwks_uri !== 'string')) return null;
  const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') || '')?.[1] ?? 3600);
  return { doc, method, ttl: Math.max(300, Math.min(86400, maxAge)) };
}

async function resolveClient(env: Env, clientId: string): Promise<{ client: Client; redirects: string[] } | null> {
  if (typeof clientId !== 'string' || clientId.length > 512) return null;
  let client: Client | null = await env.DB.prepare('SELECT * FROM oauth_clients WHERE client_id=?').bind(clientId).first();
  if (cimdUrl(clientId) && (!client || client.registration === 'cimd' && (client.metadata_expires_at ?? 0) <= now())) {
    const fetched = await fetchCimd(env, clientId);
    if (!fetched) return client && (client.metadata_expires_at ?? 0) > now() - DAY ? { client, redirects: await redirectsOf(env, clientId) } : null;
    const { doc, method, ttl } = fetched;
    const hash = await digest(JSON.stringify(doc));
    const changed = client && client.metadata_json !== '{}' && (client as any).metadata_hash !== hash;
    const appType = doc.redirect_uris.every(isLoopback) ? 'native' : doc.redirect_uris.some(isLoopback) ? 'native' : 'web';
    const metadata = JSON.stringify({ client_name: doc.client_name, client_uri: doc.client_uri ?? null, logo_uri: doc.logo_uri ?? null, jwks_uri: doc.jwks_uri ?? null });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO oauth_clients (client_id,registration,application_type,claimed_name,domain,token_auth_method,metadata_json,metadata_hash,metadata_fetched_at,metadata_expires_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET application_type=excluded.application_type, claimed_name=excluded.claimed_name,
        domain=excluded.domain, token_auth_method=excluded.token_auth_method, metadata_json=excluded.metadata_json, metadata_hash=excluded.metadata_hash,
        metadata_fetched_at=excluded.metadata_fetched_at, metadata_expires_at=excluded.metadata_expires_at`)
        .bind(clientId, 'cimd', appType, String(doc.client_name).slice(0, 100), new URL(clientId).hostname, method, metadata, hash, now(), now() + ttl, now()),
      env.DB.prepare('DELETE FROM oauth_client_redirects WHERE client_id=?').bind(clientId),
      ...doc.redirect_uris.map((uri: string) => env.DB.prepare('INSERT OR IGNORE INTO oauth_client_redirects (client_id,redirect_uri) VALUES (?,?)').bind(clientId, uri)),
    ]);
    if (changed) await audit(env, 'system', 'client_metadata_changed', { client: clientId });
    client = await env.DB.prepare('SELECT * FROM oauth_clients WHERE client_id=?').bind(clientId).first();
  }
  if (!client) return null;
  return { client, redirects: await redirectsOf(env, clientId) };
}

async function redirectsOf(env: Env, clientId: string) {
  const { results } = await env.DB.prepare('SELECT redirect_uri FROM oauth_client_redirects WHERE client_id=?').bind(clientId).all();
  return results.map((row: any) => String(row.redirect_uri));
}

async function knownClient(env: Env, clientId: string): Promise<KnownClient | null> {
  return env.DB.prepare(`SELECT * FROM oauth_known_clients WHERE client_id=? AND status='active'`).bind(clientId).first();
}

async function clientDisplay(env: Env, client: Client, redirect: string, tier: Tier, lang = 'en') {
  const known = await knownClient(env, client.client_id);
  const reauth = known ? safeJson<Record<string, string>>(known.reauth_text_json, {}) : {};
  return {
    client_id: client.client_id, tier,
    title: tier === 'verified' || tier === 'known_local' || tier === 'first_party' ? (known ? known.product_name : client.claimed_name)
      : tier === 'domain' ? client.domain : 'Unverified app',
    vendor: known && (tier === 'verified' || tier === 'known_local') ? known.vendor_name : null,
    claimed_name: client.claimed_name, domain: client.domain,
    redirect_host: isLoopback(redirect) ? 'this computer (localhost)' : new URL(redirect).hostname,
    source_notice: needsSourceNotice(tier), distribution_url: known?.distribution_url ?? null,
    reauth: reauth[lang] ?? reauth.en ?? null,
    icon_url: (tier === 'verified' || tier === 'known_local') && known ? clientIconUrl('', (known as any).icon_key ?? null) : null,
  };
}

/** Client authentication at the token and revocation endpoints. */
async function authenticateTokenClient(c: Context, form: URLSearchParams): Promise<Client | null> {
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(c.req.header('authorization') || '');
  let id = form.get('client_id') || '';
  let secret: string | null = form.get('client_secret');
  if (basic) {
    const raw = atob(basic[1]); const split = raw.indexOf(':');
    if (split < 1) return null;
    id = decodeURIComponent(raw.slice(0, split)); secret = decodeURIComponent(raw.slice(split + 1));
  }
  if (!id) return null;
  const resolved = await resolveClient(c.env, id);
  if (!resolved || resolved.client.trust_override === 'blocked') return null;
  const client = resolved.client;
  if (client.token_auth_method === 'none') return secret ? null : client;
  if (client.token_auth_method === 'client_secret_basic' || client.token_auth_method === 'client_secret_post') {
    return secret && client.secret_hash && await digest(secret) === client.secret_hash ? client : null;
  }
  if (client.token_auth_method === 'private_key_jwt') {
    const assertion = form.get('client_assertion');
    if (form.get('client_assertion_type') !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' || !assertion) return null;
    const jwksUri = safeJson<any>(client.metadata_json, {}).jwks_uri;
    if (typeof jwksUri !== 'string' || !cimdUrl(jwksUri)) return null;
    const issuer = config(c).issuer;
    const verified = await jwtVerify(assertion, createRemoteJWKSet(new URL(jwksUri)), { issuer: client.client_id, subject: client.client_id,
      audience: [issuer, issuer + '/oauth/token'], maxTokenAge: 300 }).catch(() => null);
    return verified ? client : null;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Resources and manifests.

type Resource = { resource_id: string; app_id: string; resource_uri: string; display_name: string; status: string; active_revision: number | null;
  allow_unverified_clients: number; allow_critical_local: number; privacy_url: string | null };

async function activeManifest(env: Env, resource: Resource): Promise<Manifest | null> {
  if (!resource.active_revision) return null;
  const row: any = await env.DB.prepare(`SELECT manifest_json FROM mcp_manifest_revisions WHERE resource_id=? AND revision=?`)
    .bind(resource.resource_id, resource.active_revision).first();
  return row ? safeJson<Manifest | null>(row.manifest_json, null) : null;
}

/** Resource identification fallback chain (04 A2): explicit resource, origin-only resource, then scope inference. */
async function resolveResource(c: Context, rawResource: string | null, scopes: string[]): Promise<Resource | null> {
  const env = c.env;
  if (rawResource) {
    const canonical = canonicalResource(rawResource, devLoopback(c));
    if (!canonical) return null;
    const exact: Resource | null = await env.DB.prepare(`SELECT * FROM mcp_resources WHERE resource_uri=? AND status IN ('active','retiring')`).bind(canonical).first();
    if (exact) return exact;
    if (new URL(canonical).pathname === '/' || !new URL(canonical).pathname.slice(1)) {
      const { results } = await env.DB.prepare(`SELECT * FROM mcp_resources WHERE (resource_uri=? OR resource_uri LIKE ?) AND status IN ('active','retiring')`)
        .bind(canonical, canonical.replace(/[%_]/g, '') + '/%').all();
      return results.length === 1 ? results[0] : null;
    }
    return null;
  }
  const apps = new Set(scopes.map(s => parseScope(s)?.app).filter(Boolean));
  if (apps.size !== 1) return null;
  const { results } = await env.DB.prepare(`SELECT * FROM mcp_resources WHERE app_id=? AND status IN ('active','retiring')`).bind([...apps][0]).all();
  return results.length === 1 ? results[0] : null;
}

async function appRegistryConfig(env: Env, appId: string) {
  const row: any = await env.DB.prepare(`SELECT config_json FROM app_version_commands WHERE app_id=? AND state='applied'`).bind(appId).first().catch(() => null);
  return row ? safeJson<any>(row.config_json, null) : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Grants and tokens.

type Grant = { grant_id: string; version: number; user_id: string; identity_kind: string; client_id: string; resource_id: string; kind: string;
  status: string; status_reason: string | null; selected_duration: string; authorized_expires_at: number; idle_timeout: number; high_idle_timeout: number;
  last_meaningful_activity_at: number; policy_version: number; acr: string; consented_at: number; created_at: number };

export async function revokeGrant(env: Env, grantId: string, actor: string, reason: string) {
  const grant: Grant | null = await env.DB.prepare('SELECT * FROM mcp_grants WHERE grant_id=?').bind(grantId).first();
  if (!grant || grant.status === 'revoked') return false;
  await env.DB.batch([
    env.DB.prepare(`UPDATE mcp_grants SET status='revoked', status_reason=?, version=version+1, revoked_at=?, revoked_by=? WHERE grant_id=? AND status<>'revoked'`)
      .bind(reason, now(), actor, grantId),
    env.DB.prepare(`UPDATE mcp_refresh_tokens SET state='revoked', replay_ciphertext=NULL WHERE grant_id=?`).bind(grantId),
  ]);
  await audit(env, actor, 'grant_revoked', { user: grant.user_id, client: grant.client_id, resource: grant.resource_id, grant: grantId }, { reason });
  await queueRevocationEvent(env, grantId, reason === 'client_blocked' ? 'client_blocked' : 'grant_revoked').catch(() => null);
  return true;
}

async function grantScopes(env: Env, grantId: string) {
  const { results } = await env.DB.prepare('SELECT * FROM mcp_grant_scopes WHERE grant_id=?').bind(grantId).all();
  return results as any[];
}

/**
 * Re-checks a grant before issuing tokens (refresh or code exchange). Applies scope state changes, account and risk
 * restrictions, commercial access (entitlement-only suspension keeps the reserved Billing status scope, decision D17).
 */
async function checkGrant(c: Context, grant: Grant, resource: Resource) {
  const env = c.env;
  const manifest = await activeManifest(env, resource);
  const t = now();
  const evaluation = evaluateGrant(grant, await grantScopes(env, grant.grant_id), manifest, t);
  if (evaluation.changes.length) {
    await env.DB.batch([
      ...evaluation.changes.map(change => env.DB.prepare(`UPDATE mcp_grant_scopes SET state=? WHERE grant_id=? AND scope=? AND state='active'`)
        .bind(change.state, grant.grant_id, change.scope)),
      env.DB.prepare('UPDATE mcp_grants SET version=version+1 WHERE grant_id=?').bind(grant.grant_id),
    ]);
    grant.version += 1;
  }
  if (!evaluation.usable) {
    if (evaluation.reason === 'expired' || evaluation.reason === 'idle') {
      await env.DB.prepare(`UPDATE mcp_grants SET status='expired', status_reason=?, version=version+1 WHERE grant_id=? AND status IN ('active','suspended')`)
        .bind(evaluation.reason, grant.grant_id).run();
    }
    return { ok: false as const, reason: evaluation.reason };
  }
  if (!['active', 'retiring'].includes(resource.status)) return { ok: false as const, reason: 'resource_unavailable' };
  const client: any = await env.DB.prepare('SELECT trust_override FROM oauth_clients WHERE client_id=?').bind(grant.client_id).first();
  if (!client || client.trust_override === 'blocked') return { ok: false as const, reason: 'client_blocked' };
  if (grant.identity_kind === 'test') {
    // Reviewer grants end with the test identity (disabled, expired, MCP turned off or App no longer permitted).
    const identity = await activeTestIdentity(env, grant.user_id);
    if (!identity || !testIdentityAllowsApp(identity, resource.app_id)) {
      await env.DB.prepare(`UPDATE mcp_grants SET status='expired', status_reason='test_identity_inactive', version=version+1 WHERE grant_id=? AND status IN ('active','suspended')`).bind(grant.grant_id).run();
      return { ok: false as const, reason: 'test_identity_inactive' };
    }
  } else if (grant.identity_kind !== 'admin') {
    const user: any = await env.DB.prepare('SELECT status FROM users WHERE uuid=?').bind(grant.user_id).first();
    if (user?.status !== 'active') return { ok: false as const, reason: 'account_inactive' };
  }
  if (['apps', 'all'].includes(await restrictionFor(env.DB, grant.user_id))) {
    await setSuspended(env, grant, 'risk_hold');
    return { ok: false as const, reason: 'risk_hold' };
  }
  let scopes = evaluation.active;
  if (!await appCommercialAccess(env, resource.app_id, grant.user_id)) {
    // Decision D17: only an entitlement-only suspension keeps the previously granted Billing status scope.
    await setSuspended(env, grant, 'entitlement');
    const billing = `${resource.app_id}:billing:read`;
    if (!scopes.includes(billing)) return { ok: false as const, reason: 'entitlement' };
    scopes = [billing];
  } else if (grant.status === 'suspended') {
    await env.DB.prepare(`UPDATE mcp_grants SET status='active', status_reason=NULL, version=version+1 WHERE grant_id=? AND status='suspended'`).bind(grant.grant_id).run();
    grant.version += 1;
  }
  return { ok: true as const, scopes, exp: evaluation.exp, manifest };
}

async function setSuspended(env: Env, grant: Grant, reason: string) {
  if (grant.status === 'suspended' && grant.status_reason === reason) return;
  await env.DB.prepare(`UPDATE mcp_grants SET status='suspended', status_reason=?, version=version+1 WHERE grant_id=? AND status IN ('active','suspended')`)
    .bind(reason, grant.grant_id).run();
  grant.version += 1; grant.status = 'suspended'; grant.status_reason = reason;
  await queueRevocationEvent(env, grant.grant_id, 'grant_suspended').catch(() => null);
}

async function issueAccess(c: Context, grant: Grant, resource: Resource, scopes: string[], scopeExp: number) {
  const conf = config(c);
  const key = await keys(conf);
  const policy = await readPolicy(c.env, resource.resource_id);
  const t = now();
  const exp = Math.min(t + policy.access_ttl, scopeExp, grant.authorized_expires_at);
  const token = await new SignJWT({ client_id: grant.client_id, scope: scopes.join(' '), gid: grant.grant_id, gv: grant.version,
    app_id: resource.app_id, token_use: 'mcp', acr: grant.acr, auth_time: grant.consented_at, manifest_rev: resource.active_revision ?? 0 })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: key.jwk.kid }).setIssuer(conf.issuer).setAudience(resource.resource_uri)
    .setSubject(grant.user_id).setJti(crypto.randomUUID()).setIssuedAt(t).setExpirationTime(exp).sign(key.privateKey);
  return { token, expires_in: exp - t };
}

async function bumpDaily(env: Env, grantId: string, column: 'token_issues' | 'refreshes') {
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare(`INSERT INTO mcp_activity_daily (grant_id,day,${column}) VALUES (?,?,1) ON CONFLICT(grant_id,day) DO UPDATE SET ${column}=${column}+1`)
    .bind(grantId, day).run().catch(() => null);
}

const receiptKey = async (c: Context) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('aryuki-mcp-refresh-replay:' + config(c).receiptKey)));

async function newRefreshToken(env: Env, grantId: string, generation: number, fingerprint: string) {
  const token = `mrt_${grantId}.${randomToken()}`;
  return { token, statement: env.DB.prepare(`INSERT INTO mcp_refresh_tokens (token_hash,grant_id,generation,state,request_fingerprint,created_at) VALUES (?,?,?,'current',?,?)`)
    .bind(await digest(token), grantId, generation, fingerprint, now()) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Authorization endpoint.

function errorRedirect(redirect: string, state: string, issuer: string, error: string, description?: string) {
  const url = new URL(redirect);
  url.searchParams.set('error', error);
  if (description) url.searchParams.set('error_description', description);
  url.searchParams.set('state', state);
  url.searchParams.set('iss', issuer);
  return url.href;
}

async function authorize(c: Context) {
  const conf = config(c);
  const params = new URL(c.req.url).searchParams;
  const single = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type', 'resource', 'scope', 'prompt', 'account_chosen'];
  if (single.some(name => params.getAll(name).length > 1)) return oauthError(c, 'invalid_request', 400, 'duplicate parameter');
  const clientId = params.get('client_id') || ''; const redirect = params.get('redirect_uri') || '';
  const resolved = clientId ? await resolveClient(c.env, clientId) : null;
  if (!resolved) return oauthError(c, 'invalid_client', 400, 'unknown client');
  if (!resolved.redirects.some(uri => redirectMatches(uri, redirect))) return oauthError(c, 'invalid_request', 400, 'redirect_uri not registered');
  const state = params.get('state') || '';
  const fail = (error: string, description?: string) => c.redirect(errorRedirect(redirect, state, conf.issuer, error, description), 302);
  if (!state || state.length > 1024 || /[^\x20-\x7e]/.test(state)) return oauthError(c, 'invalid_request', 400, 'state required');
  if (params.get('response_type') !== 'code') return fail('unsupported_response_type');
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')) return fail('invalid_request', 'PKCE S256 required');
  const known = await knownClient(c.env, clientId);
  const tier = trustTier({ registration: resolved.client.registration, trust_override: resolved.client.trust_override, redirect, known });
  if (tier === 'blocked') return fail('unauthorized_client');
  const requested = (params.get('scope') || '').split(' ').filter(Boolean).slice(0, 50);
  const resource = await resolveResource(c, params.get('resource'), requested);
  if (!resource) return fail('invalid_target', 'unknown resource');
  if (tier === 'unverified' && resource.allow_unverified_clients !== 1) return fail('unauthorized_client', 'this resource does not accept unverified clients');
  const manifest = await activeManifest(c.env, resource);
  if (!manifest) return fail('invalid_target', 'resource has no active capability manifest');
  const prompt = params.get('prompt');
  if (prompt && !['login', 'consent', 'select_account', 'none'].includes(prompt)) return fail('invalid_request');
  const resume = new URL(c.req.url); resume.searchParams.delete('prompt'); resume.searchParams.delete('account_chosen');
  const resumePath = '/oauth/authorize?' + resume.searchParams.toString();
  // After the chooser (or "use another account"), this request resumes marked as chosen, so the chooser can't loop.
  const chosenPath = resumePath + '&account_chosen=1';
  const session = await oauthSession(c);
  if (prompt === 'none' && !session) return fail('login_required');
  if (prompt === 'select_account') return c.redirect('/accounts/choose?' + new URLSearchParams({ continue: chosenPath }));
  // A person connecting an AI app always picks the account explicitly, like the rest of Aryuki Account: the browser's
  // default account may not be the one they mean (another may have just been signed out). Reviewers and the platform
  // administrator are not listed in the chooser, so they continue as before.
  if (session && session.kind === 'user' && prompt !== 'none' && params.get('account_chosen') !== '1') {
    return c.redirect('/accounts/choose?' + new URLSearchParams({ continue: chosenPath }));
  }
  if (prompt === 'login') {
    await createLoginIntent(c, chosenPath);
    return c.redirect(session ? '/login?add_account=1' : '/login');
  }
  // Not signed in: choose between the person's account and a reviewer test identity (D22).
  // Signing in here is the account choice, so the resumed request skips the chooser.
  if (!session) return c.redirect('/oauth/sign-in?' + new URLSearchParams({ continue: chosenPath }));
  if (session.kind === 'test' && !testIdentityAllowsApp(session.identity, resource.app_id)) return fail('access_denied', 'this test identity is not permitted for this App');
  if (['apps', 'all'].includes(await restrictionFor(c.env.DB, session.userId))) return fail('access_denied', 'account access to Apps is paused');
  if (!await appCommercialAccess(c.env, resource.app_id, session.userId)) return fail('access_denied', 'no access to this App; see the App access page');
  // Scopes: active ones only; unknown requested scopes are dropped; none left means the manifest's initial scopes.
  const active = manifest.scopes.filter(s => s.status === 'active');
  let scopes = requested.filter(s => active.some(d => d.name === s));
  if (!scopes.length) scopes = active.filter(s => s.initial).map(s => s.name);
  if (session.kind === 'test') scopes = scopes.filter(s => testIdentityAllowsScope(session.identity, active.find(d => d.name === s)!));
  if (!scopes.length) return fail('access_denied', 'no requested permission is available to this test identity');
  const context = session.kind === 'test' ? { acr: 'aal1' as const, amr: [] as string[] } : await assurance(c, { device_id: session.deviceId, device_kind: session.kind as any });
  const request = { client_id: clientId, redirect_uri: redirect, state, code_challenge: params.get('code_challenge'), resource_uri: resource.resource_uri,
    scopes, tier, acr: context.acr, prompt: prompt ?? null, resume: chosenPath };
  // Consent reuse: identical, still-valid consent and a client that is not unverified.
  const existing: Grant | null = await c.env.DB.prepare(`SELECT * FROM mcp_grants WHERE user_id=? AND client_id=? AND resource_id=? AND kind='oauth' AND status='active'`)
    .bind(session.userId, clientId, resource.resource_id).first();
  const policy = await readPolicy(c.env, resource.resource_id);
  if (existing && prompt !== 'consent' && tier !== 'unverified' && existing.consented_at + policy.consent_reuse > now()) {
    const granted = (await grantScopes(c.env, existing.grant_id)).filter(r => r.state === 'active');
    const covers = scopes.every(s => granted.some(r => r.scope === s && r.consented_major === (active.find(d => d.name === s)?.major ?? 1)));
    const fresh = (await c.env.DB.prepare('SELECT metadata_fetched_at FROM oauth_clients WHERE client_id=?').bind(clientId).first() as any);
    const changed = await c.env.DB.prepare(`SELECT 1 FROM mcp_audit WHERE client_id=? AND event='client_metadata_changed' AND occurred_at>?`).bind(clientId, existing.consented_at).first();
    if (covers && !changed && fresh) return c.redirect(await createCode(c, existing.grant_id, request), 302);
  }
  const id = randomToken();
  await c.env.DB.prepare(`INSERT INTO mcp_consent_requests (request_id,user_id,device_id,device_kind,client_id,resource_id,request_json,created_at,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(await digest(id), session.userId, session.deviceId, session.kind, clientId, resource.resource_id,
    JSON.stringify(request), now(), now() + consentTtl).run();
  return c.redirect('/oauth/consent?' + new URLSearchParams({ request: id }), 302);
}

async function createCode(c: Context, grantId: string, request: any) {
  const code = randomToken();
  await c.env.DB.prepare(`INSERT INTO mcp_codes (code_hash,grant_id,client_id,redirect_uri,challenge,resource_uri,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(await digest(code), grantId, request.client_id, request.redirect_uri, request.code_challenge, request.resource_uri, now(), now() + codeTtl).run();
  const url = new URL(request.redirect_uri);
  url.searchParams.set('code', code);
  url.searchParams.set('state', request.state);
  url.searchParams.set('iss', config(c).issuer);
  return url.href;
}

async function loadConsent(c: Context, id: string) {
  const session = await oauthSession(c);
  if (!session || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
  const row: any = await c.env.DB.prepare(`SELECT * FROM mcp_consent_requests WHERE request_id=? AND expires_at>? AND consumed_at IS NULL`)
    .bind(await digest(id), now()).first();
  if (!row || row.user_id !== session.userId || row.device_id !== session.deviceId) return null;
  const resource: Resource | null = await c.env.DB.prepare('SELECT * FROM mcp_resources WHERE resource_id=?').bind(row.resource_id).first();
  const client: Client | null = await c.env.DB.prepare('SELECT * FROM oauth_clients WHERE client_id=?').bind(row.client_id).first();
  if (!resource || !client) return null;
  return { row, session, request: JSON.parse(row.request_json), resource, client, manifest: await activeManifest(c.env, resource) };
}

function scopeView(def: ScopeDef, lang: string, tier: Tier, resource: Resource, acr: string, identity?: any) {
  const text = def.text[lang] ?? def.text.en;
  const allowed = tierAllowsRisk(tier, def.risk, resource) && (!identity || testIdentityAllowsScope(identity, def));
  const aalMissing = def.requires_aal === 'aal2' && acr !== 'aal2';
  return { name: def.name, title: text?.title, description: text?.description, risk: def.risk, data_class: def.data_class,
    group: reservedGroup(def) ?? def.capability, high_risk: riskRank[def.risk] >= 2, critical: def.risk === 'critical',
    available: allowed && !aalMissing, unavailable_reason: !allowed ? 'client_not_trusted_for_this_permission' : aalMissing ? 'requires_two_step_verification' : null,
    default_selected: !def.reserved && riskRank[def.risk] < 2 };
}

/** Who is connecting, and where to go to use another account instead. */
async function consentAccount(c: Context, session: OAuthSession, resume: unknown) {
  const switchUrl = typeof resume === 'string' && resume.startsWith('/oauth/authorize?')
    ? '/accounts/choose?' + new URLSearchParams({ continue: resume }) : null;
  if (session.kind === 'admin') return { kind: 'admin', name: 'Administrator', username: null, email: null, switch_url: null };
  if (session.kind !== 'user') return null;
  const user: any = await c.env.DB.prepare('SELECT username, name, email FROM users WHERE uuid = ?').bind(session.userId).first();
  return user ? { kind: 'user', name: user.name || user.username, username: user.username, email: user.email || null, switch_url: switchUrl } : null;
}

async function consentDetails(c: Context) {
  const loaded = await loadConsent(c, c.req.param('id'));
  if (!loaded?.manifest) return apiError(c, 'consent_request_not_found', 404);
  const { request, resource, client, manifest } = loaded;
  const lang = c.req.query('lang') === 'ja' ? 'ja' : 'en';
  const policy = await readPolicy(c.env, resource.resource_id);
  const app: any = await c.env.DB.prepare('SELECT app_name FROM apps WHERE app_id=?').bind(resource.app_id).first();
  const existing: Grant | null = await c.env.DB.prepare(`SELECT * FROM mcp_grants WHERE user_id=? AND client_id=? AND resource_id=? AND kind='oauth' AND status='active'`)
    .bind(loaded.row.user_id, client.client_id, resource.resource_id).first();
  const granted = existing ? (await grantScopes(c.env, existing.grant_id)).filter(r => r.state === 'active').map(r => r.scope) : [];
  const offered = manifest.scopes.filter(s => s.status === 'active' && (request.scopes.includes(s.name) || s.reserved));
  const acr = await effectiveAcr(c, loaded.session, request);
  const twoStep = loaded.session.kind === 'user' ? { enabled: (await methodsFor(c.env.DB, loaded.session.userId).catch(() => ({ enabled: false }))).enabled, verified: acr === 'aal2' } : null;
  return c.json({
    two_step: twoStep,
    client: await clientDisplay(c.env, client, request.redirect_uri, request.tier, lang),
    app: { app_id: resource.app_id, name: app?.app_name ?? resource.app_id, resource: resource.display_name, resource_uri: resource.resource_uri,
      ...(await readAppProfile(c.env, resource.app_id, publicOrigin(c))), privacy_url: (await readAppProfile(c.env, resource.app_id, publicOrigin(c))).privacy_url ?? resource.privacy_url,
      retiring: resource.status === 'retiring' },
    account: await consentAccount(c, loaded.session, request.resume),
    reviewer: loaded.session.kind === 'test' ? { name: loaded.session.identity.display_name || loaded.session.identity.name, expires_at: testIdentityExpiry(loaded.session.identity) } : null,
    scopes: offered.map(def => ({ ...scopeView(def, lang, request.tier, resource, acr, loaded.session.kind === 'test' ? loaded.session.identity : undefined), already_granted: granted.includes(def.name),
      requested: request.scopes.includes(def.name) })),
    durations: durationOptions.filter(option => (durationSeconds(option, policy, now()) ?? Infinity) <= policy.std_max),
    policy: { std_max_days: policy.std_max / DAY, std_idle_days: policy.std_idle / DAY, high_max_days: policy.high_max / DAY, high_idle_days: policy.high_idle / DAY },
    existing_grant: existing ? { authorized_expires_at: existing.authorized_expires_at, adds_scopes: request.scopes.some((s: string) => !granted.includes(s)) } : null,
  }, 200, noStore);
}

/**
 * The sign-in level for a consent: the session's current level, so 2-step verification completed after the AI app
 * started the request (set up, or "verify it's you") unlocks permissions that need it. Never lower than at the start.
 */
async function effectiveAcr(c: Context, session: OAuthSession, request: { acr: string }): Promise<'aal1' | 'aal2'> {
  if (request.acr === 'aal2') return 'aal2';
  if (session.kind !== 'user') return 'aal1';
  const live = await assurance(c, { device_id: session.deviceId, device_kind: 'user' } as any).catch(() => ({ acr: 'aal1' as const }));
  return live.acr === 'aal2' ? 'aal2' : 'aal1';
}

async function consentDecision(c: Context) {
  if (!sameOrigin(c)) return apiError(c, 'invalid_origin', 403);
  const body: any = await c.req.json().catch(() => null);
  const loaded = body && typeof body.request_id === 'string' ? await loadConsent(c, body.request_id) : null;
  if (!loaded?.manifest) return apiError(c, 'consent_request_not_found', 404);
  const { row, request, resource, manifest, session } = loaded;
  const claimed = await c.env.DB.prepare('UPDATE mcp_consent_requests SET consumed_at=? WHERE request_id=? AND consumed_at IS NULL').bind(now(), row.request_id).run();
  if (!claimed.meta.changes) return apiError(c, 'consent_request_not_found', 404);
  const issuer = config(c).issuer;
  if (body.decision !== 'allow') {
    await audit(c.env, 'user:' + session.userId, 'consent_denied', { user: session.userId, client: request.client_id, resource: resource.resource_id });
    return c.json({ redirect: errorRedirect(request.redirect_uri, request.state, issuer, 'access_denied') }, 200, noStore);
  }
  const lang = 'en';
  const offered = manifest.scopes.filter(s => s.status === 'active' && (request.scopes.includes(s.name) || s.reserved));
  const acr = await effectiveAcr(c, session, request);
  const views = new Map(offered.map(def => [def.name, scopeView(def, lang, request.tier, resource, acr, session.kind === 'test' ? session.identity : undefined)]));
  const selected: string[] = Array.isArray(body.scopes) ? body.scopes.filter((s: unknown) => typeof s === 'string' && views.get(s)?.available) : [];
  if (!selected.length) return apiError(c, 'no_scopes_selected', 400);
  const policy = await readPolicy(c.env, resource.resource_id);
  const t = now();
  const existing: Grant | null = await c.env.DB.prepare(`SELECT * FROM mcp_grants WHERE user_id=? AND client_id=? AND resource_id=? AND kind='oauth'`)
    .bind(session.userId, request.client_id, resource.resource_id).first();
  const live = existing && ['active', 'suspended'].includes(existing.status) && existing.authorized_expires_at > t ? existing : null;
  const grantedNow = live ? (await grantScopes(c.env, live.grant_id)).filter(r => r.state === 'active').map(r => r.scope) : [];
  const addsScopes = selected.some(s => !grantedNow.includes(s));
  // Escalation never extends a grant (10 §3); re-approving the same scopes is a renewal and may set a new duration.
  let authorizedExpiry: number; let duration: string;
  if (live && addsScopes) { authorizedExpiry = live.authorized_expires_at; duration = live.selected_duration; }
  else {
    duration = typeof body.duration === 'string' ? body.duration : 'default';
    const seconds = durationSeconds(duration, policy, t);
    if (seconds === null) return apiError(c, 'invalid_duration', 400);
    authorizedExpiry = t + seconds;
  }
  // A reviewer grant never outlives its test identity.
  if (session.kind === 'test') authorizedExpiry = Math.min(authorizedExpiry, testIdentityExpiry(session.identity));
  if (authorizedExpiry <= t) return apiError(c, 'invalid_duration', 400);
  const identity = session.kind === 'admin' ? 'admin' : session.kind === 'test' ? 'test' : 'user';
  const grantId = live?.grant_id ?? existing?.grant_id ?? crypto.randomUUID();
  const defs = new Map(manifest.scopes.map(s => [s.name, s]));
  const statements: any[] = [];
  if (existing) {
    statements.push(c.env.DB.prepare(`UPDATE mcp_grants SET status='active', status_reason=NULL, version=version+1, selected_duration=?, authorized_expires_at=?,
      idle_timeout=?, high_idle_timeout=?, last_meaningful_activity_at=?, policy_version=?, acr=?, consented_at=?, revoked_at=NULL, revoked_by=? WHERE grant_id=?`)
      .bind(duration, authorizedExpiry, policy.std_idle, policy.high_idle, t, policy.version, acr, t, null, grantId));
    if (!live) statements.push(c.env.DB.prepare('DELETE FROM mcp_grant_scopes WHERE grant_id=?').bind(grantId));
    else if (!addsScopes) statements.push(c.env.DB.prepare(`UPDATE mcp_grant_scopes SET expires_at=MIN(?, CASE WHEN high_risk=1 THEN ? ELSE ? END) WHERE grant_id=? AND state='active'`)
      .bind(authorizedExpiry, t + policy.high_max, authorizedExpiry, grantId));
  } else {
    statements.push(c.env.DB.prepare(`INSERT INTO mcp_grants (grant_id,user_id,identity_kind,client_id,resource_id,kind,status,selected_duration,authorized_expires_at,
      idle_timeout,high_idle_timeout,last_meaningful_activity_at,policy_version,acr,consented_at,created_at) VALUES (?,?,?,?,?,'oauth','active',?,?,?,?,?,?,?,?,?)`)
      .bind(grantId, session.userId, identity, request.client_id, resource.resource_id, duration, authorizedExpiry, policy.std_idle, policy.high_idle, t, policy.version, acr, t, t));
  }
  for (const name of selected) {
    const def = defs.get(name)!; const high = riskRank[def.risk] >= 2;
    statements.push(c.env.DB.prepare(`INSERT INTO mcp_grant_scopes (grant_id,scope,consented_major,high_risk,expires_at,state,granted_at) VALUES (?,?,?,?,?,'active',?)
      ON CONFLICT(grant_id,scope) DO UPDATE SET consented_major=excluded.consented_major, high_risk=excluded.high_risk, expires_at=excluded.expires_at, state='active', granted_at=excluded.granted_at`)
      .bind(grantId, name, def.major, Number(high), scopeExpiry(high, authorizedExpiry, policy, t), t));
  }
  statements.push(c.env.DB.prepare(`INSERT OR IGNORE INTO mcp_activity_marks (grant_id,hour,source) VALUES (?,?,'consent')`).bind(grantId, Math.floor(t / 3600) * 3600));
  await c.env.DB.batch(statements);
  await c.env.DB.prepare(`UPDATE oauth_clients SET last_used_at=? WHERE client_id=?`).bind(t, request.client_id).run();
  if (selected.some(name => defs.get(name)!.data_class === 'private' || riskRank[defs.get(name)!.risk] >= 2)) {
    const app: any = await c.env.DB.prepare('SELECT app_name FROM apps WHERE app_id=?').bind(resource.app_id).first();
    const clientRow: any = await c.env.DB.prepare('SELECT claimed_name FROM oauth_clients WHERE client_id=?').bind(request.client_id).first();
    await notifyUser(c, session.userId, 'An AI app can now use ' + (app?.app_name ?? resource.app_id),
      `You allowed "${clientRow?.claimed_name ?? 'an AI app'}" to use ${app?.app_name ?? resource.app_id} with ${selected.length} permission(s). If this wasn't you, remove it under Connected agents.`);
  }
  await audit(c.env, 'user:' + session.userId, live && addsScopes ? 'scopes_added' : existing ? 'grant_renewed' : 'consent_granted',
    { user: session.userId, client: request.client_id, resource: resource.resource_id, grant: grantId }, { scopes: selected, duration, tier: request.tier });
  return c.json({ redirect: await createCode(c, grantId, request) }, 200, noStore);
}

// ---------------------------------------------------------------------------------------------------------------------
// Token endpoint.

async function tokenEndpoint(c: Context) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(c.req.header('content-type') || '')) return oauthError(c, 'invalid_request', 400, 'form encoding required');
  const form = new URLSearchParams(await c.req.text());
  // RFC 8693: only SubApps (their V2 service credential) may exchange; agents never can.
  if (form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:token-exchange') return tokenExchange(c, form);
  const client = await authenticateTokenClient(c, form);
  if (!client) return oauthError(c, 'invalid_client', 401);
  const grantType = form.get('grant_type');
  if (grantType === 'authorization_code') return exchangeCode(c, client, form);
  if (grantType === 'refresh_token') return refresh(c, client, form);
  return oauthError(c, 'unsupported_grant_type');
}

async function exchangeCode(c: Context, client: Client, form: URLSearchParams) {
  const code = form.get('code') || ''; const verifier = form.get('code_verifier') || '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return oauthError(c, 'invalid_grant');
  const row: any = await c.env.DB.prepare('SELECT * FROM mcp_codes WHERE code_hash=?').bind(await digest(code)).first();
  if (!row) return oauthError(c, 'invalid_grant');
  if (row.consumed_at) { await revokeGrant(c.env, row.grant_id, 'system', 'code_reuse'); return oauthError(c, 'invalid_grant'); }
  const resourceParam = form.get('resource');
  if (row.expires_at <= now() || row.client_id !== client.client_id || row.redirect_uri !== form.get('redirect_uri')
      || row.challenge !== await digest(verifier) || (resourceParam && canonicalResource(resourceParam, devLoopback(c)) !== row.resource_uri)) return oauthError(c, 'invalid_grant');
  const claimed = await c.env.DB.prepare('UPDATE mcp_codes SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL').bind(now(), row.code_hash).run();
  if (!claimed.meta.changes) return oauthError(c, 'invalid_grant');
  const grant: Grant | null = await c.env.DB.prepare('SELECT * FROM mcp_grants WHERE grant_id=?').bind(row.grant_id).first();
  const resource: Resource | null = grant ? await c.env.DB.prepare('SELECT * FROM mcp_resources WHERE resource_id=?').bind(grant.resource_id).first() : null;
  if (!grant || !resource) return oauthError(c, 'invalid_grant');
  const checked = await checkGrant(c, grant, resource);
  if (!checked.ok) return oauthError(c, 'invalid_grant', 400, checked.reason ?? undefined);
  const access = await issueAccess(c, grant, resource, checked.scopes, checked.exp);
  const response: any = { access_token: access.token, token_type: 'Bearer', expires_in: access.expires_in, scope: checked.scopes.join(' ') };
  // A new code starts a new refresh family; earlier families of this grant end.
  const generation: any = await c.env.DB.prepare('SELECT COALESCE(MAX(generation),0) AS g FROM mcp_refresh_tokens WHERE grant_id=?').bind(grant.grant_id).first();
  const fresh = await newRefreshToken(c.env, grant.grant_id, Number(generation?.g ?? 0) + 1, client.client_id + '|' + resource.resource_uri);
  await c.env.DB.batch([c.env.DB.prepare(`UPDATE mcp_refresh_tokens SET state='revoked', replay_ciphertext=NULL WHERE grant_id=? AND state<>'revoked'`).bind(grant.grant_id), fresh.statement]);
  response.refresh_token = fresh.token;
  await bumpDaily(c.env, grant.grant_id, 'token_issues');
  return c.json(response, 200, noStore);
}

async function refresh(c: Context, client: Client, form: URLSearchParams) {
  const token = form.get('refresh_token') || '';
  const match = /^mrt_([0-9a-f-]{36})\.[A-Za-z0-9_-]{43}$/.exec(token);
  if (!match) return oauthError(c, 'invalid_grant');
  const hash = await digest(token);
  const row: any = await c.env.DB.prepare('SELECT * FROM mcp_refresh_tokens WHERE token_hash=? AND grant_id=?').bind(hash, match[1]).first();
  if (!row) return oauthError(c, 'invalid_grant');
  const grant: Grant | null = await c.env.DB.prepare('SELECT * FROM mcp_grants WHERE grant_id=?').bind(row.grant_id).first();
  if (!grant || grant.client_id !== client.client_id) return oauthError(c, 'invalid_grant');
  const resource: Resource | null = await c.env.DB.prepare('SELECT * FROM mcp_resources WHERE resource_id=?').bind(grant.resource_id).first();
  if (!resource) return oauthError(c, 'invalid_grant');
  const resourceParam = form.get('resource');
  if (resourceParam && canonicalResource(resourceParam, devLoopback(c)) !== resource.resource_uri) return oauthError(c, 'invalid_target');
  const fingerprint = client.client_id + '|' + resource.resource_uri + '|' + (form.get('scope') || '');
  const policy = await readPolicy(c.env, resource.resource_id);
  if (row.state !== 'current') return replay(c, row, grant, fingerprint, policy);
  const checked = await checkGrant(c, grant, resource);
  if (!checked.ok) return oauthError(c, 'invalid_grant', 400, checked.reason ?? undefined);
  let scopes = checked.scopes;
  const narrow = (form.get('scope') || '').split(' ').filter(Boolean);
  if (narrow.length) scopes = scopes.filter(s => narrow.includes(s));
  if (!scopes.length) return oauthError(c, 'invalid_scope');
  const access = await issueAccess(c, grant, resource, scopes, checked.exp);
  const response: any = { access_token: access.token, token_type: 'Bearer', expires_in: access.expires_in, scope: scopes.join(' ') };
  const rotate = client.token_auth_method === 'none';
  const statements: any[] = [c.env.DB.prepare('UPDATE mcp_grants SET last_refreshed_at=? WHERE grant_id=?').bind(now(), grant.grant_id)];
  if (rotate) {
    const fresh = await newRefreshToken(c.env, grant.grant_id, row.generation + 1, fingerprint);
    response.refresh_token = fresh.token;
    const replayCipher = await new CompactEncrypt(encoder.encode(JSON.stringify({ grant_id: grant.grant_id, old_hash: hash, issued_at: now(), response })))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(await receiptKey(c));
    const [changed] = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE mcp_refresh_tokens SET state='rotated', rotated_at=?, replay_ciphertext=?, replay_expires_at=?, request_fingerprint=? WHERE token_hash=? AND state='current'`)
        .bind(now(), policy.replay_window > 0 ? replayCipher : null, now() + policy.replay_window, fingerprint, hash),
      fresh.statement, ...statements,
    ]);
    if (!changed.meta.changes) {
      // Lost a race with a concurrent refresh: undo our new token and serve the winner's response via the replay rule.
      await c.env.DB.prepare(`DELETE FROM mcp_refresh_tokens WHERE token_hash=?`).bind(await digest(fresh.token)).run();
      const latest: any = await c.env.DB.prepare('SELECT * FROM mcp_refresh_tokens WHERE token_hash=?').bind(hash).first();
      return replay(c, latest, grant, fingerprint, policy);
    }
  } else await c.env.DB.batch(statements);
  await bumpDaily(c.env, grant.grant_id, 'refreshes');
  return c.json(response, 200, noStore);
}

/** Idempotent replay window (10 §5): the identical stored response, bounded by time and count; anything else is reuse. */
async function replay(c: Context, row: any, grant: Grant, fingerprint: string, policy: Policy) {
  const withinWindow = row.state === 'rotated' && row.replay_ciphertext && row.replay_expires_at > now() && row.replay_count < 2
    && row.request_fingerprint === fingerprint && grant.status !== 'revoked';
  if (withinWindow) {
    const counted = await c.env.DB.prepare(`UPDATE mcp_refresh_tokens SET replay_count=replay_count+1 WHERE token_hash=? AND replay_count<2`).bind(row.token_hash).run();
    if (counted.meta.changes) {
      const { plaintext } = await compactDecrypt(row.replay_ciphertext, await receiptKey(c));
      const stored = JSON.parse(decoder.decode(plaintext));
      if (stored.grant_id === grant.grant_id && stored.old_hash === row.token_hash) {
        // The retry window can outlast the access token: report only the time it has left (0 means refresh again with the new refresh token).
        const response = { ...stored.response };
        if (typeof stored.issued_at === 'number' && typeof response.expires_in === 'number') response.expires_in = Math.max(0, response.expires_in - (now() - stored.issued_at));
        return c.json(response, 200, noStore);
      }
    }
  }
  await revokeGrant(c.env, grant.grant_id, 'system', 'refresh_reuse_detected');
  await notifyUser(c, grant.user_id, 'An AI app connection was stopped for your safety', 'A connection token was used twice, which can mean it was copied. We removed that AI app connection. Reconnect it if this was expected.');
  return oauthError(c, 'invalid_grant');
}

async function revokeEndpoint(c: Context) {
  const form = new URLSearchParams(await c.req.text());
  const client = await authenticateTokenClient(c, form);
  if (!client) return oauthError(c, 'invalid_client', 401);
  const token = form.get('token') || '';
  let grantId: string | null = null;
  const refreshMatch = /^mrt_([0-9a-f-]{36})\./.exec(token);
  if (refreshMatch) {
    const row: any = await c.env.DB.prepare('SELECT grant_id FROM mcp_refresh_tokens WHERE token_hash=?').bind(await digest(token)).first();
    grantId = row?.grant_id ?? null;
  } else if (token) {
    const key = await keys(config(c));
    const verified = await jwtVerify(token, key.publicKey, { issuer: config(c).issuer, typ: 'at+jwt' }).catch(() => null);
    if (verified?.payload.token_use === 'mcp' && typeof verified.payload.gid === 'string') grantId = verified.payload.gid;
  }
  if (grantId) {
    const grant: any = await c.env.DB.prepare('SELECT client_id FROM mcp_grants WHERE grant_id=?').bind(grantId).first();
    if (grant?.client_id === client.client_id) await revokeGrant(c.env, grantId, 'client:' + client.client_id, 'client_revoked');
  }
  return c.body(null, 200, noStore);
}

// ---------------------------------------------------------------------------------------------------------------------
// SubApp service operations: manifest submission, meaningful-activity marks, configuration.

async function serviceApp(c: Context, body: any) {
  const client = await authenticateClient(c, body?.client_id);
  return client?.app_id ?? null;
}

async function submitManifest(c: Context) {
  const body: any = await c.req.json().catch(() => null);
  const appId = await serviceApp(c, body);
  if (!appId) return apiError(c, 'invalid_client', 401);
  const uri = canonicalResource(body.resource, devLoopback(c));
  const resource: Resource | null = uri ? await c.env.DB.prepare('SELECT * FROM mcp_resources WHERE resource_uri=? AND app_id=?').bind(uri, appId).first() : null;
  if (!resource) return apiError(c, 'unknown_resource', 404);
  return c.json(await recordManifest(c.env, resource, body.manifest, 'app:' + appId), 202, noStore);
}

export async function recordManifest(env: Env, resource: Resource, raw: unknown, actor: string) {
  const previous = await activeManifest(env, resource);
  const result = validateManifest(raw, { appId: resource.app_id, resource: resource.resource_uri,
    downstream: allowedDownstream(await appRegistryConfig(env, resource.app_id)), previous, billingApp: resource.app_id === 'billing' });
  // Idempotent: resubmitting the manifest of the latest submitted or active revision returns that revision.
  if (result.manifest) {
    const same: any = await env.DB.prepare(`SELECT revision, state, diff_json, validation_json FROM mcp_manifest_revisions WHERE resource_id=? AND manifest_hash=? AND state IN ('submitted','approved','active')
      ORDER BY revision DESC LIMIT 1`).bind(resource.resource_id, await digest(JSON.stringify(result.manifest))).first();
    if (same) return { revision: same.revision, state: same.state, diff: safeJson(same.diff_json, {}), validation: safeJson(same.validation_json, {}), duplicate: true };
  }
  const last: any = await env.DB.prepare('SELECT COALESCE(MAX(revision),0) AS r FROM mcp_manifest_revisions WHERE resource_id=?').bind(resource.resource_id).first();
  const revision = Number(last?.r ?? 0) + 1;
  const json = JSON.stringify(result.manifest ?? raw);
  await env.DB.prepare(`INSERT INTO mcp_manifest_revisions (resource_id,revision,manifest_json,manifest_hash,diff_json,validation_json,state,submitted_by,submitted_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(resource.resource_id, revision, json, await digest(json), JSON.stringify(result.diff),
    JSON.stringify({ errors: result.errors, warnings: result.warnings }), result.errors.length ? 'rejected' : 'submitted', actor, now()).run();
  await audit(env, actor, 'manifest_submitted', { resource: resource.resource_id }, { revision, errors: result.errors.length });
  return { revision, state: result.errors.length ? 'rejected' : 'submitted', diff: result.diff, validation: { errors: result.errors, warnings: result.warnings } };
}

async function activityMarks(c: Context) {
  const body: any = await c.req.json().catch(() => null);
  const appId = await serviceApp(c, body);
  if (!appId) return apiError(c, 'invalid_client', 401);
  const marks = Array.isArray(body.marks) ? body.marks.slice(0, 100) : [];
  const daily = Array.isArray(body.daily) ? body.daily.slice(0, 100) : [];
  const t = now(); let accepted = 0;
  for (const mark of marks) {
    if (typeof mark?.gid !== 'string' || !Number.isSafeInteger(mark.hour) || !['tool', 'resource', 'prompt'].includes(mark.source)) continue;
    const hour = Math.floor(mark.hour / 3600) * 3600;
    if (hour < t - 48 * 3600 || hour > t + 3600) continue;
    const owned = await c.env.DB.prepare(`SELECT 1 FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.grant_id=? AND r.app_id=?`).bind(mark.gid, appId).first();
    if (!owned) continue;
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT OR IGNORE INTO mcp_activity_marks (grant_id,hour,source) VALUES (?,?,?)').bind(mark.gid, hour, mark.source),
      // Activity never extends absolute expiry; it only moves the inactivity clock forward.
      c.env.DB.prepare(`UPDATE mcp_grants SET last_meaningful_activity_at=MAX(last_meaningful_activity_at, ?) WHERE grant_id=? AND status IN ('active','suspended')`).bind(Math.min(hour, t), mark.gid),
    ]);
    accepted += 1;
  }
  for (const item of daily) {
    if (typeof item?.gid !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.day || '')) continue;
    const owned = await c.env.DB.prepare(`SELECT 1 FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.grant_id=? AND r.app_id=?`).bind(item.gid, appId).first();
    if (!owned) continue;
    const calls = Math.max(0, Math.min(1e7, Number(item.tool_calls) || 0)); const denied = Math.max(0, Math.min(1e7, Number(item.denied_calls) || 0));
    // 'increment' (the SDK): counts since the previous send, added up. Default: running totals for the day, kept at the maximum.
    const merge = body.daily_mode === 'increment'
      ? 'tool_calls=tool_calls+excluded.tool_calls, denied_calls=denied_calls+excluded.denied_calls'
      : 'tool_calls=MAX(tool_calls, excluded.tool_calls), denied_calls=MAX(denied_calls, excluded.denied_calls)';
    await c.env.DB.prepare(`INSERT INTO mcp_activity_daily (grant_id,day,tool_calls,denied_calls) VALUES (?,?,?,?) ON CONFLICT(grant_id,day) DO UPDATE SET ${merge}`)
      .bind(item.gid, item.day, calls, denied).run();
  }
  return c.json({ accepted }, 200, noStore);
}

/** MCP section of /v2/auth/app-config: what the SDK needs to build PRM and enforce tool scopes. */
export async function mcpAppConfig(env: Env, appId: string) {
  const { results } = await env.DB.prepare(`SELECT * FROM mcp_resources WHERE app_id=? AND status IN ('active','retiring','suspended')`).bind(appId).all().catch(() => ({ results: [] }));
  const out = [];
  for (const resource of results as Resource[]) {
    const manifest = await activeManifest(env, resource);
    out.push({ resource: resource.resource_uri, status: resource.status, revision: resource.active_revision,
      scopes_supported: manifest?.scopes.filter(s => s.status === 'active').map(s => s.name) ?? [],
      initial_scopes: manifest?.scopes.filter(s => s.status === 'active' && s.initial).map(s => s.name) ?? [],
      tools: manifest?.tools ?? [], implies: Object.fromEntries((manifest?.scopes ?? []).map(s => [s.name, s.implies])) });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Account APIs (the signed-in person's own grants).

async function accountAgents(c: Context) {
  const session = await centralSession(c);
  if (!session) return apiError(c, 'login_required', 401);
  const lang = c.req.query('lang') === 'ja' ? 'ja' : 'en';
  const { results } = await c.env.DB.prepare(`SELECT g.*, r.app_id, r.display_name AS resource_name, r.resource_uri, r.status AS resource_status, a.app_name,
      o.claimed_name, o.domain, o.registration, o.trust_override FROM mcp_grants g JOIN mcp_resources r USING(resource_id) LEFT JOIN apps a ON a.app_id=r.app_id
      JOIN oauth_clients o ON o.client_id=g.client_id WHERE g.user_id=? AND (g.status IN ('active','suspended') OR g.revoked_at>? OR g.status='expired')
      ORDER BY a.app_name, g.created_at DESC LIMIT 200`).bind(session.userId, now() - 30 * DAY).all();
  const groups = new Map<string, any>();
  for (const row of results as any[]) {
    const resource = { resource_id: row.resource_id, app_id: row.app_id, active_revision: null } as any;
    const manifestRow: any = await c.env.DB.prepare(`SELECT m.manifest_json FROM mcp_resources r JOIN mcp_manifest_revisions m ON m.resource_id=r.resource_id AND m.revision=r.active_revision WHERE r.resource_id=?`).bind(row.resource_id).first();
    const manifest = manifestRow ? safeJson<Manifest | null>(manifestRow.manifest_json, null) : null;
    const defs = new Map((manifest?.scopes ?? []).map(s => [s.name, s]));
    const scopes = (await grantScopes(c.env, row.grant_id)).filter(s => s.state !== 'removed').map(s => {
      const def = defs.get(s.scope); const text = def?.text[lang] ?? def?.text.en;
      return { scope: s.scope, title: text?.title ?? s.scope, description: text?.description ?? '', risk: def?.risk ?? 'medium',
        state: s.state, expires_at: s.expires_at, billing: def ? reservedGroup(def) === 'billing' : false, account: def ? reservedGroup(def) === 'account' : false, high_risk: s.high_risk === 1 };
    });
    const redirects = await redirectsOf(c.env, row.client_id);
    const known = await knownClient(c.env, row.client_id);
    const tier = trustTier({ registration: row.registration, trust_override: row.trust_override, redirect: redirects[0] ?? 'http://localhost/', known });
    const display = await clientDisplay(c.env, row as any, redirects[0] ?? 'http://localhost/', tier, lang);
    const last: any = await c.env.DB.prepare('SELECT COALESCE(SUM(tool_calls),0) AS calls, COALESCE(SUM(refreshes),0) AS refreshes, COALESCE(SUM(denied_calls),0) AS denied FROM mcp_activity_daily WHERE grant_id=? AND day>=?')
      .bind(row.grant_id, new Date(Date.now() - 30 * DAY * 1000).toISOString().slice(0, 10)).first();
    const highDeadline = row.last_meaningful_activity_at + row.high_idle_timeout;
    const entry = { grant_id: row.grant_id, client: row.kind === 'manual' ? { ...display, title: 'Personal token “' + row.label + '”', source_notice: false } : display, kind: row.kind, label: row.label, status: row.status, status_reason: row.status_reason,
      created_at: row.created_at, last_used_at: row.last_meaningful_activity_at, selected_duration: row.selected_duration,
      authorized_expires_at: row.authorized_expires_at, revoked_at: row.revoked_at ?? null, inactivity_deadline: Math.min(row.authorized_expires_at, row.last_meaningful_activity_at + row.idle_timeout),
      high_risk_lapse_at: scopes.some(s => s.high_risk && s.state === 'active') ? Math.min(highDeadline, ...scopes.filter(s => s.high_risk && s.state === 'active').map(s => s.expires_at)) : null,
      scopes, activity_30d: { tool_calls: Number(last?.calls ?? 0), refreshes: Number(last?.refreshes ?? 0), denied_calls: Number(last?.denied ?? 0) } };
    const key = row.app_id;
    if (!groups.has(key)) groups.set(key, { app: { app_id: row.app_id, name: row.app_name ?? row.app_id, resource: row.resource_name, resource_status: row.resource_status }, grants: [] });
    groups.get(key).grants.push(entry);
    void resource;
  }
  return c.json({ groups: [...groups.values()] }, 200, noStore);
}

async function ownGrant(c: Context, grantId: string) {
  const session = await centralSession(c);
  if (!session) return null;
  const grant: Grant | null = await c.env.DB.prepare('SELECT * FROM mcp_grants WHERE grant_id=? AND user_id=?').bind(grantId, session.userId).first();
  return grant ? { grant, session } : null;
}

async function accountMutation(c: Context) {
  if (!sameOrigin(c)) return apiError(c, 'invalid_origin', 403);
  const session = await centralSession(c);
  if (!session) return apiError(c, 'login_required', 401);
  const action = c.req.param('action');
  const body: any = await c.req.json().catch(() => ({}));
  const actor = 'user:' + session.userId;
  if (action === 'revoke-app') {
    if (typeof body.app_id !== 'string' || !appIdPattern.test(body.app_id)) return apiError(c, 'invalid_request');
    const { results } = await c.env.DB.prepare(`SELECT g.grant_id FROM mcp_grants g JOIN mcp_resources r USING(resource_id) WHERE g.user_id=? AND r.app_id=? AND g.status IN ('active','suspended')`)
      .bind(session.userId, body.app_id).all();
    for (const row of results as any[]) await revokeGrant(c.env, row.grant_id, actor, 'user_revoked_app');
    return c.json({ revoked: results.length }, 200, noStore);
  }
  if (action === 'revoke-client') {
    if (typeof body.client_id !== 'string') return apiError(c, 'invalid_request');
    const { results } = await c.env.DB.prepare(`SELECT grant_id FROM mcp_grants WHERE user_id=? AND client_id=? AND status IN ('active','suspended')`).bind(session.userId, body.client_id).all();
    for (const row of results as any[]) await revokeGrant(c.env, row.grant_id, actor, 'user_revoked_client');
    return c.json({ revoked: results.length }, 200, noStore);
  }
  const owned = typeof body.grant_id === 'string' ? await ownGrant(c, body.grant_id) : null;
  if (!owned) return apiError(c, 'grant_not_found', 404);
  const { grant } = owned;
  if (action === 'revoke') { await revokeGrant(c.env, grant.grant_id, actor, 'user_revoked'); return c.json({ revoked: 1 }, 200, noStore); }
  if (action === 'reduce') {
    const remove: string[] = Array.isArray(body.remove) ? body.remove.filter((s: unknown) => typeof s === 'string').slice(0, 50) : [];
    if (!remove.length) return apiError(c, 'invalid_request');
    await c.env.DB.batch([
      ...remove.map(scope => c.env.DB.prepare(`UPDATE mcp_grant_scopes SET state='removed' WHERE grant_id=? AND scope=?`).bind(grant.grant_id, scope)),
      c.env.DB.prepare('UPDATE mcp_grants SET version=version+1 WHERE grant_id=?').bind(grant.grant_id),
    ]);
    await audit(c.env, actor, 'scopes_removed', { user: grant.user_id, client: grant.client_id, resource: grant.resource_id, grant: grant.grant_id }, { remove });
    await queueRevocationEvent(c.env, grant.grant_id, 'grant_narrowed').catch(() => null);
    return c.json({ removed: remove.length }, 200, noStore);
  }
  if (action === 'shorten') {
    const until = Number(body.until);
    if (!Number.isSafeInteger(until) || until <= now() || until >= grant.authorized_expires_at) return apiError(c, 'invalid_request');
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE mcp_grants SET authorized_expires_at=?, version=version+1 WHERE grant_id=?').bind(until, grant.grant_id),
      c.env.DB.prepare('UPDATE mcp_grant_scopes SET expires_at=MIN(expires_at, ?) WHERE grant_id=?').bind(until, grant.grant_id),
    ]);
    await audit(c.env, actor, 'grant_shortened', { user: grant.user_id, client: grant.client_id, resource: grant.resource_id, grant: grant.grant_id }, { until });
    return c.json({ authorized_expires_at: until }, 200, noStore);
  }
  return apiError(c, 'not_found', 404);
}

// ---------------------------------------------------------------------------------------------------------------------
// Administrator APIs.

async function admin(c: Context, mutate: boolean) {
  const principal: any = await authenticateAdministrator(c);
  if (!principal) return null;
  if (mutate && c.req.header('Origin') !== publicOrigin(c)) return null;
  return 'admin:' + String(principal.sub || 'admin');
}

function registerAdmin(app: Hono<{ Bindings: any; Variables: any }>) {
  app.get('/admin/mcp/overview', async c => {
    if (!await admin(c, false)) return apiError(c, 'admin_authentication_required', 401);
    const [resources, known, clients, policy, grants] = await Promise.all([
      c.env.DB.prepare(`SELECT r.*, a.app_name, (SELECT COUNT(*) FROM mcp_grants g WHERE g.resource_id=r.resource_id AND g.status='active') AS active_grants,
        (SELECT COUNT(*) FROM mcp_manifest_revisions m WHERE m.resource_id=r.resource_id AND m.state='submitted') AS pending_revisions
        FROM mcp_resources r LEFT JOIN apps a ON a.app_id=r.app_id ORDER BY r.created_at DESC`).all(),
      c.env.DB.prepare(`SELECT client_id, vendor_name, product_name, client_kind, official_redirect_hosts_json, distribution_url, documentation_url, reauth_text_json, status, version,
        icon_key, logo_source_url FROM oauth_known_clients ORDER BY vendor_name, product_name`).all(),
      c.env.DB.prepare(`SELECT o.client_id, o.registration, o.application_type, o.claimed_name, o.domain, o.trust_override, o.created_at, o.last_used_at,
        (SELECT COUNT(*) FROM mcp_grants g WHERE g.client_id=o.client_id AND g.status='active') AS active_grants FROM oauth_clients o ORDER BY o.last_used_at DESC LIMIT 200`).all(),
      readPolicy(c.env),
      c.env.DB.prepare(`SELECT g.grant_id, g.user_id, g.identity_kind, g.client_id, g.status, g.status_reason, g.created_at, g.last_meaningful_activity_at, g.authorized_expires_at, r.app_id,
        CASE g.identity_kind WHEN 'admin' THEN 'admin' WHEN 'test' THEN (SELECT t.name FROM test_identities t WHERE t.id=g.user_id) ELSE (SELECT u.username FROM users u WHERE u.uuid=g.user_id) END AS username
        FROM mcp_grants g JOIN mcp_resources r USING(resource_id) ORDER BY g.created_at DESC LIMIT 100`).all(),
    ]);
    // People behind each client's active grants (username links to the user in the admin console).
    const holders: any = await c.env.DB.prepare(`SELECT DISTINCT g.client_id, g.user_id, g.identity_kind,
        CASE g.identity_kind WHEN 'admin' THEN 'admin' WHEN 'test' THEN (SELECT t.name FROM test_identities t WHERE t.id=g.user_id) ELSE (SELECT u.username FROM users u WHERE u.uuid=g.user_id) END AS username
      FROM mcp_grants g WHERE g.status='active' ORDER BY g.client_id`).all().catch(() => ({ results: [] }));
    const usersByClient = new Map<string, Array<{ user_id: string; username: string | null; kind: string }>>();
    for (const h of holders.results as any[]) usersByClient.set(h.client_id, [...(usersByClient.get(h.client_id) ?? []), { user_id: h.user_id, username: h.username, kind: h.identity_kind }]);
    const v2: any = await c.env.DB.prepare(`SELECT a.app_id, a.app_name, p.privacy_url, p.homepage_url, p.terms_url, p.icon_key FROM apps a LEFT JOIN app_profiles p USING(app_id)
      WHERE (a.app_version='v2' OR a.app_id='billing') AND a.status='active' ORDER BY a.app_name`).all().catch(() => ({ results: [] }));
    const origin = publicOrigin(c);
    const counts: any = await c.env.DB.prepare(`SELECT (SELECT COUNT(*) FROM mcp_grants WHERE status='active') AS active_grants,
      (SELECT COUNT(*) FROM mcp_audit WHERE event='grant_revoked' AND detail_json LIKE '%refresh_reuse_detected%' AND occurred_at>?) AS reuse_30d,
      (SELECT COUNT(*) FROM oauth_dcr_registrations WHERE created_at>?) AS dcr_30d,
      (SELECT COUNT(*) FROM mcp_revocation_outbox WHERE delivered_at IS NULL) AS events_pending,
      (SELECT COALESCE(SUM(tool_calls),0) FROM mcp_activity_daily WHERE day>=?) AS tool_calls_30d,
      (SELECT COALESCE(SUM(denied_calls),0) FROM mcp_activity_daily WHERE day>=?) AS denied_30d`)
      .bind(now() - 30 * DAY, now() - 30 * DAY, new Date((now() - 30 * DAY) * 1000).toISOString().slice(0, 10), new Date((now() - 30 * DAY) * 1000).toISOString().slice(0, 10)).first().catch(() => null);
    return c.json({ resources: resources.results, known_clients: (known.results as any[]).map(k => ({ ...k, icon_url: clientIconUrl(origin, k.icon_key) })),
      clients: (clients.results as any[]).map(cl => ({ ...cl, users: usersByClient.get(cl.client_id) ?? [] })), policy, grants: grants.results, metrics: counts,
      v2_apps: (v2.results as any[]).map(a => ({ ...a, icon_url: a.icon_key ? `${origin}/api/public/app-icon/${encodeURIComponent(a.app_id)}?v=${a.icon_key}` : null })) }, 200, noStore);
  });
  app.post('/admin/mcp/resources', bodyLimit({ maxSize: 4096 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const body: any = await c.req.json().catch(() => null);
    const uri = canonicalResource(body?.resource_uri, devLoopback(c));
    if (!body || typeof body.app_id !== 'string' || !appIdPattern.test(body.app_id) || !uri || typeof body.display_name !== 'string'
        || !body.display_name.trim() || body.display_name.length > 100) return apiError(c, 'invalid_request');
    const app_: any = await c.env.DB.prepare(`SELECT app_version, status FROM apps WHERE app_id=?`).bind(body.app_id).first();
    // MCP is V2-only (09 §2.3); the Billing system App hosts the account-wide Billing resource (15 §5).
    if (!app_ || (app_.app_version !== 'v2' && body.app_id !== 'billing')) return apiError(c, 'v2_app_required', 409);
    // A V2 App needs a privacy policy before it can expose an MCP resource (developer guide: privacy policy requirements).
    const profile: any = await c.env.DB.prepare('SELECT privacy_url FROM app_profiles WHERE app_id=?').bind(body.app_id).first().catch(() => null);
    const urlOf = (value: unknown) => typeof value === 'string' && value ? (canonicalResource(value) ? value : undefined) : null;
    const privacy = urlOf(body.privacy_url) ?? profile?.privacy_url ?? null; const homepage = urlOf(body.homepage_url); const terms = urlOf(body.terms_url);
    if (privacy === undefined || homepage === undefined || terms === undefined) return apiError(c, 'invalid_url');
    if (!privacy) return apiError(c, 'privacy_policy_required', 409);
    const eventsUrl = urlOf(body.events_url);
    if (eventsUrl === undefined || (eventsUrl && new URL(eventsUrl).origin !== new URL(uri).origin)) return apiError(c, 'invalid_events_url');
    await c.env.DB.prepare(`INSERT INTO app_profiles (app_id,privacy_url,homepage_url,terms_url,updated_by,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(app_id) DO UPDATE SET
      privacy_url=excluded.privacy_url, homepage_url=COALESCE(excluded.homepage_url, app_profiles.homepage_url), terms_url=COALESCE(excluded.terms_url, app_profiles.terms_url),
      updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(body.app_id, privacy, homepage, terms, actor, now()).run();
    const existing: any = await c.env.DB.prepare('SELECT * FROM mcp_resources WHERE resource_uri=?').bind(uri).first();
    if (existing && existing.app_id !== body.app_id) return apiError(c, 'resource_in_use', 409);
    const status = ['draft', 'active', 'suspended', 'retiring', 'retired'].includes(body.status) ? body.status : existing?.status ?? 'draft';
    if (status === 'active' && !existing?.active_revision) return apiError(c, 'active_manifest_required', 409);
    const id = existing?.resource_id ?? crypto.randomUUID();
    await c.env.DB.prepare(`INSERT INTO mcp_resources (resource_id,app_id,resource_uri,display_name,status,allow_manual_tokens,allow_unverified_clients,allow_critical_local,privacy_url,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(resource_id) DO UPDATE SET display_name=excluded.display_name, status=excluded.status,
      allow_unverified_clients=excluded.allow_unverified_clients, allow_critical_local=excluded.allow_critical_local, privacy_url=excluded.privacy_url,
      allow_manual_tokens=excluded.allow_manual_tokens, updated_at=?`)
      .bind(id, body.app_id, uri, body.display_name.trim(), status,
        typeof body.allow_manual_tokens === 'boolean' ? Number(body.allow_manual_tokens) : existing?.allow_manual_tokens ?? 0,
        typeof body.allow_unverified_clients === 'boolean' ? Number(body.allow_unverified_clients) : existing?.allow_unverified_clients ?? 1,
        typeof body.allow_critical_local === 'boolean' ? Number(body.allow_critical_local) : existing?.allow_critical_local ?? 0, privacy, now(), now()).run();
    if (body.events_url !== undefined) await c.env.DB.prepare('UPDATE mcp_resources SET events_url=? WHERE resource_id=?').bind(eventsUrl ?? null, id).run();
    if (status === 'retired' || status === 'suspended') {
      const { results } = await c.env.DB.prepare(`SELECT grant_id FROM mcp_grants WHERE resource_id=? AND status IN ('active','suspended')`).bind(id).all();
      if (status === 'retired') for (const row of results as any[]) await revokeGrant(c.env, row.grant_id, actor, 'resource_retired');
    }
    await audit(c.env, actor, existing ? 'resource_updated' : 'resource_created', { resource: id }, { status });
    return c.json({ resource_id: id, status }, 200, noStore);
  });
  app.get('/admin/mcp/resources/:id/revisions', async c => {
    if (!await admin(c, false)) return apiError(c, 'admin_authentication_required', 401);
    const { results } = await c.env.DB.prepare(`SELECT revision, state, manifest_json, diff_json, validation_json, submitted_by, submitted_at, decided_by, decided_at, decision_note
      FROM mcp_manifest_revisions WHERE resource_id=? ORDER BY revision DESC LIMIT 30`).bind(c.req.param('id')).all();
    return c.json({ items: results.map((r: any) => ({ ...r, manifest: safeJson(r.manifest_json, null), diff: safeJson(r.diff_json, {}), validation: safeJson(r.validation_json, {}),
      manifest_json: undefined, diff_json: undefined, validation_json: undefined })) }, 200, noStore);
  });
  app.post('/admin/mcp/resources/:id/manifest', bodyLimit({ maxSize: 65536 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const resource: Resource | null = await c.env.DB.prepare('SELECT * FROM mcp_resources WHERE resource_id=?').bind(c.req.param('id')).first();
    if (!resource) return apiError(c, 'unknown_resource', 404);
    const body: any = await c.req.json().catch(() => null);
    return c.json(await recordManifest(c.env, resource, body?.manifest, actor), 202, noStore);
  });
  app.post('/admin/mcp/resources/:id/revisions/:rev/decision', bodyLimit({ maxSize: 4096 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const body: any = await c.req.json().catch(() => null);
    const id = c.req.param('id'); const rev = Number(c.req.param('rev'));
    const row: any = await c.env.DB.prepare(`SELECT * FROM mcp_manifest_revisions WHERE resource_id=? AND revision=?`).bind(id, rev).first();
    if (!row || row.state !== 'submitted' || !['approve', 'reject'].includes(body?.decision)) return apiError(c, 'invalid_request', 409);
    const note = typeof body.note === 'string' ? body.note.slice(0, 500) : null;
    if (body.decision === 'reject') {
      await c.env.DB.prepare(`UPDATE mcp_manifest_revisions SET state='rejected', decided_by=?, decided_at=?, decision_note=? WHERE resource_id=? AND revision=?`)
        .bind(actor, now(), note, id, rev).run();
    } else {
      // Approval activates the revision; grants adopt scope changes lazily at their next token request (06 §7).
      await c.env.DB.batch([
        c.env.DB.prepare(`UPDATE mcp_manifest_revisions SET state='superseded' WHERE resource_id=? AND state='active'`).bind(id),
        c.env.DB.prepare(`UPDATE mcp_manifest_revisions SET state='active', decided_by=?, decided_at=?, decision_note=? WHERE resource_id=? AND revision=?`).bind(actor, now(), note, id, rev),
        c.env.DB.prepare(`UPDATE mcp_resources SET active_revision=?, updated_at=? WHERE resource_id=?`).bind(rev, now(), id),
      ]);
    }
    await audit(c.env, actor, body.decision === 'approve' ? 'manifest_activated' : 'manifest_rejected', { resource: id }, { revision: rev, note });
    return c.json({ state: body.decision === 'approve' ? 'active' : 'rejected' }, 200, noStore);
  });
  app.put('/admin/mcp/known-clients', bodyLimit({ maxSize: 8192 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const b: any = await c.req.json().catch(() => null);
    const hosts = Array.isArray(b?.official_redirect_hosts) ? b.official_redirect_hosts.filter((h: unknown) => typeof h === 'string' && /^[a-z0-9.-]{1,253}$/.test(h)).slice(0, 10) : [];
    if (!b || typeof b.client_id !== 'string' || !(cimdUrl(b.client_id) || /^pre_[0-9a-f-]{36}$/.test(b.client_id)) || typeof b.vendor_name !== 'string' || !b.vendor_name.trim()
        || typeof b.product_name !== 'string' || !b.product_name.trim() || !['hosted', 'local'].includes(b.client_kind) || typeof b.documentation_url !== 'string'
        || !canonicalResource(b.documentation_url) || (b.distribution_url && !canonicalResource(b.distribution_url))) return apiError(c, 'invalid_request');
    const reauth = b.reauth_text && typeof b.reauth_text === 'object' ? { en: String(b.reauth_text.en ?? '').slice(0, 400), ja: String(b.reauth_text.ja ?? '').slice(0, 400) } : {};
    // Editing an entry may change its metadata URL (client ID): the entry keeps its icon and history under the new ID.
    const original = typeof b.original_client_id === 'string' && b.original_client_id !== b.client_id ? b.original_client_id : null;
    if (original) {
      const previous: any = await c.env.DB.prepare('SELECT version FROM oauth_known_clients WHERE client_id=?').bind(original).first();
      if (!previous) return apiError(c, 'client_not_found', 404);
      if (b.expected_version !== previous.version) return apiError(c, 'version_conflict', 409);
      if (await c.env.DB.prepare('SELECT 1 FROM oauth_known_clients WHERE client_id=?').bind(b.client_id).first()) return apiError(c, 'client_id_taken', 409);
      const moved = await c.env.DB.prepare('UPDATE oauth_known_clients SET client_id=? WHERE client_id=? AND version=?').bind(b.client_id, original, previous.version).run();
      if (!moved.meta.changes) return apiError(c, 'version_conflict', 409);
      await audit(c.env, actor, 'known_client_renamed', { client: b.client_id }, { from: original, to: b.client_id });
    }
    const current: any = await c.env.DB.prepare('SELECT version FROM oauth_known_clients WHERE client_id=?').bind(b.client_id).first();
    if (current && b.expected_version !== current.version) return apiError(c, 'version_conflict', 409);
    await c.env.DB.prepare(`INSERT INTO oauth_known_clients (client_id,vendor_name,product_name,client_kind,official_redirect_hosts_json,distribution_url,documentation_url,reauth_text_json,status,version,updated_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,1,?,?) ON CONFLICT(client_id) DO UPDATE SET vendor_name=excluded.vendor_name, product_name=excluded.product_name, client_kind=excluded.client_kind,
      official_redirect_hosts_json=excluded.official_redirect_hosts_json, distribution_url=excluded.distribution_url, documentation_url=excluded.documentation_url,
      reauth_text_json=excluded.reauth_text_json, status=excluded.status, version=oauth_known_clients.version+1, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .bind(b.client_id, b.vendor_name.trim().slice(0, 80), b.product_name.trim().slice(0, 80), b.client_kind, JSON.stringify(hosts), b.distribution_url || null,
        b.documentation_url, JSON.stringify(reauth), b.status === 'retired' ? 'retired' : 'active', actor, now()).run();
    await audit(c.env, actor, 'known_client_saved', { client: b.client_id });
    return c.json({ saved: true }, 200, noStore);
  });
  app.post('/admin/mcp/clients/tier', bodyLimit({ maxSize: 2048 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const b: any = await c.req.json().catch(() => null);
    if (!b || typeof b.client_id !== 'string' || ![null, 'first_party', 'blocked'].includes(b.override)) return apiError(c, 'invalid_request');
    const changed = await c.env.DB.prepare('UPDATE oauth_clients SET trust_override=?, blocked_reason=? WHERE client_id=?')
      .bind(b.override, b.override === 'blocked' ? String(b.reason || '').slice(0, 300) : null, b.client_id).run();
    if (!changed.meta.changes) return apiError(c, 'client_not_found', 404);
    if (b.override === 'blocked') {
      const { results } = await c.env.DB.prepare(`SELECT grant_id FROM mcp_grants WHERE client_id=? AND status IN ('active','suspended')`).bind(b.client_id).all();
      for (const row of results as any[]) await revokeGrant(c.env, row.grant_id, actor, 'client_blocked');
    }
    await audit(c.env, actor, 'client_tier_changed', { client: b.client_id }, { override: b.override });
    return c.json({ saved: true }, 200, noStore);
  });
  app.put('/admin/mcp/policy', bodyLimit({ maxSize: 2048 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const b: any = await c.req.json().catch(() => null);
    const current = await readPolicy(c.env);
    if (!validPolicy(b)) return apiError(c, 'invalid_policy');
    if (b.expected_version !== current.version) return apiError(c, 'version_conflict', 409);
    const result = await c.env.DB.prepare(`UPDATE mcp_policies SET access_ttl=?, std_idle=?, std_max=?, high_idle=?, high_max=?, manual_max=?, replay_window=?, consent_reuse=?,
      version=version+1, updated_by=?, updated_at=? WHERE scope_key='platform' AND version=?`).bind(b.access_ttl, b.std_idle, b.std_max, b.high_idle, b.high_max, b.manual_max,
      b.replay_window, b.consent_reuse, actor, now(), current.version).run();
    if (!result.meta.changes) return apiError(c, 'version_conflict', 409);
    // Tightening applies to existing grants (10 §4): cap absolute expiries and inactivity timeouts; loosening does not apply retroactively.
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE mcp_grants SET authorized_expires_at=MIN(authorized_expires_at, consented_at + ?), idle_timeout=MIN(idle_timeout, ?), high_idle_timeout=MIN(high_idle_timeout, ?),
        version=version+1 WHERE status IN ('active','suspended') AND (authorized_expires_at > consented_at + ? OR idle_timeout > ? OR high_idle_timeout > ?)`)
        .bind(b.std_max, b.std_idle, b.high_idle, b.std_max, b.std_idle, b.high_idle),
      c.env.DB.prepare(`UPDATE mcp_grant_scopes SET expires_at=MIN(expires_at, granted_at + ?) WHERE high_risk=1 AND state='active'`).bind(b.high_max),
    ]);
    await audit(c.env, actor, 'policy_updated', {}, b);
    return c.json(await readPolicy(c.env), 200, noStore);
  });
  app.post('/admin/mcp/grants/revoke', bodyLimit({ maxSize: 2048 }), async c => {
    const actor = await admin(c, true);
    if (!actor) return apiError(c, 'admin_authentication_required', 401);
    const b: any = await c.req.json().catch(() => null);
    if (typeof b?.grant_id !== 'string') return apiError(c, 'invalid_request');
    const target: any = await c.env.DB.prepare('SELECT user_id FROM mcp_grants WHERE grant_id=?').bind(b.grant_id).first();
    const revoked = await revokeGrant(c.env, b.grant_id, actor, 'admin_revoked');
    if (revoked && target) await notifyUser(c, target.user_id, 'An administrator removed an AI app connection', 'An administrator removed one of your AI app connections. Reconnect it from the AI app if you still need it.');
    return c.json({ revoked }, 200, noStore);
  });
  app.get('/admin/mcp/audit', async c => {
    if (!await admin(c, false)) return apiError(c, 'admin_authentication_required', 401);
    // Filters: event, person (username, email or ID), client, date range (YYYY-MM-DD) and paging by time.
    const q = (name: string) => (c.req.query(name) || '').trim();
    const where: string[] = []; const values: any[] = [];
    if (q('event')) { where.push('a.event = ?'); values.push(q('event')); }
    const user = q('user');
    if (user) {
      const found: any = await c.env.DB.prepare('SELECT uuid FROM users WHERE uuid = ? OR lower(username) = lower(?) OR lower(email) = lower(?)').bind(user, user.replace(/^@/, ''), user).first();
      where.push('a.user_id = ?'); values.push(found?.uuid ?? user);
    }
    if (q('client')) { where.push('a.client_id LIKE ?'); values.push('%' + q('client').replace(/[%_]/g, '') + '%'); }
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (day.test(q('from'))) { where.push('a.occurred_at >= ?'); values.push(Math.floor(Date.parse(q('from') + 'T00:00:00Z') / 1000)); }
    if (day.test(q('to'))) { where.push('a.occurred_at <= ?'); values.push(Math.floor(Date.parse(q('to') + 'T23:59:59Z') / 1000)); }
    if (Number(q('before')) > 0) { where.push('a.occurred_at < ?'); values.push(Number(q('before'))); }
    const { results } = await c.env.DB.prepare(`SELECT a.*, u.username, r.resource_uri, r.app_id FROM mcp_audit a LEFT JOIN users u ON u.uuid = a.user_id
      LEFT JOIN mcp_resources r ON r.resource_id = a.resource_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.occurred_at DESC LIMIT 101`).bind(...values).all();
    const rows = (results as any[]) ?? [];
    const events: any = await c.env.DB.prepare('SELECT DISTINCT event FROM mcp_audit ORDER BY event').all().catch(() => ({ results: [] }));
    return c.json({ items: rows.slice(0, 100), next_before: rows.length > 100 ? rows[99].occurred_at : null, events: (events.results as any[]).map(r => r.event) }, 200, noStore);
  });
}

// ---------------------------------------------------------------------------------------------------------------------

export function registerMcpAuthorization(app: Hono<{ Bindings: any; Variables: any }>) {
  app.get('/.well-known/oauth-authorization-server', async c => {
    try {
      const issuer = config(c).issuer;
      return c.json({
        issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
        revocation_endpoint: issuer + '/oauth/revoke', jwks_uri: issuer + '/.well-known/jwks.json',
        registration_endpoint: issuer + '/oauth/register', introspection_endpoint: issuer + '/oauth/introspect',
        introspection_endpoint_auth_methods_supported: ['client_secret_basic'],
        response_types_supported: ['code'], response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:token-exchange'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt'],
        token_endpoint_auth_signing_alg_values_supported: ['ES256', 'RS256'], revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt'],
        // Resource scopes, including the reserved profile and email scopes, are listed in each resource's metadata (RFC 9728).
        scopes_supported: ['offline_access'], acr_values_supported: ['aal1', 'aal2'],
        client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, service_documentation: issuer + '/dev/docs/en',
      }, 200, { 'Cache-Control': 'public, max-age=300' });
    } catch { return c.json({ error: 'temporarily_unavailable' }, 503, noStore); }
  });
  app.get('/oauth/authorize', async c => {
    try { return await authorize(c); } catch { return oauthError(c, 'temporarily_unavailable', 503); }
  });
  app.get('/oauth/consent/request/:id', async c => {
    try { return await consentDetails(c); } catch { return apiError(c, 'consent_unavailable', 503); }
  });
  app.post('/oauth/consent', bodyLimit({ maxSize: 8192 }), async c => {
    try { return await consentDecision(c); } catch { return apiError(c, 'consent_unavailable', 503); }
  });
  app.post('/oauth/token', bodyLimit({ maxSize: 8192 }), async c => {
    try { return await tokenEndpoint(c); } catch { return oauthError(c, 'temporarily_unavailable', 503); }
  });
  app.post('/oauth/revoke', bodyLimit({ maxSize: 8192 }), async c => {
    try { return await revokeEndpoint(c); } catch { return oauthError(c, 'temporarily_unavailable', 503); }
  });
  app.post('/v2/auth/mcp-manifest', bodyLimit({ maxSize: 65536 }), async c => {
    try { return await submitManifest(c); } catch { return apiError(c, 'auth_v2_unavailable', 503); }
  });
  app.post('/v2/auth/mcp-activity', bodyLimit({ maxSize: 32768 }), async c => {
    try { return await activityMarks(c); } catch { return apiError(c, 'auth_v2_unavailable', 503); }
  });
  app.get('/api/account/agents', async c => {
    try { return await accountAgents(c); } catch { return apiError(c, 'agents_unavailable', 503); }
  });
  app.post('/api/account/agents/:action', bodyLimit({ maxSize: 4096 }), async c => {
    try { return await accountMutation(c); } catch { return apiError(c, 'agents_unavailable', 503); }
  });
  registerAdmin(app);
}

export async function cleanupMcpAuthorization(db: any) {
  const t = now();
  await db.batch([
    db.prepare('DELETE FROM mcp_consent_requests WHERE expires_at <= ?').bind(t - 3600),
    db.prepare('DELETE FROM mcp_codes WHERE expires_at <= ?').bind(t - 3600),
    db.prepare('UPDATE mcp_refresh_tokens SET replay_ciphertext = NULL WHERE replay_expires_at <= ? AND replay_ciphertext IS NOT NULL').bind(t),
    db.prepare(`DELETE FROM mcp_refresh_tokens WHERE state <> 'current' AND created_at <= ?`).bind(t - 7 * DAY),
    db.prepare('DELETE FROM mcp_activity_marks WHERE hour <= ?').bind(t - 30 * DAY),
    db.prepare('DELETE FROM mcp_activity_daily WHERE day <= ?').bind(new Date((t - 90 * DAY) * 1000).toISOString().slice(0, 10)),
    db.prepare(`DELETE FROM mcp_grants WHERE status IN ('revoked','expired') AND COALESCE(revoked_at, authorized_expires_at) <= ?`).bind(t - 30 * DAY),
    db.prepare('DELETE FROM mcp_audit WHERE occurred_at <= ?').bind(t - 400 * DAY),
  ]);
}
