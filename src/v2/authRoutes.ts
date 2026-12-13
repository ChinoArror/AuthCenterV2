import { enqueueEmail } from '../emailAuthFeature';
import type { Context, Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { base64url, calculateJwkThumbprint, CompactEncrypt, compactDecrypt, importJWK, jwtVerify, SignJWT } from 'jose';
import { verifyJWT } from '../auth';
import { durableSessionActive, findRefreshSession } from '../durableSession';
import { readStorageApp } from './storageApp';
import { appCommercialAccess as commercialAccess } from './appVersions';
import { restrictionFor } from '../risk';
import { signedInAccountCount } from '../multiAccount';
import { bump } from '../humanCheck';
import { giftArrival } from './billingAccountEvents';

// App access also stops while an administrator has paused the account's App access (risk console).
export async function appCommercialAccess(env: any, appId: string, userId: string) {
  // The platform administrator has default access to every App (authorize, code exchange, refresh, introspection).
  if (userId === 'admin') return true;
  if (['apps', 'all'].includes(await restrictionFor(env.DB, userId))) return false;
  return commercialAccess(env, appId, userId);
}

const root = '/v2/auth';
const intentCookie = '__Host-aryuki_authorize';
const accessTtl = 900;
const codeTtl = 60;
const receiptTtl = 45;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const toIso = (seconds: number) => new Date(seconds * 1000).toISOString();
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const validAppId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const validVerifier = /^[A-Za-z0-9._~-]{43,128}$/;
const validRequestId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
const randomToken = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const sha = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const digest = async (value: string) => base64url.encode(await sha(value));

type Client = { app_id: string; access_mode: 'system' | 'legacy' };
type SessionGrant = { access_token: string; refresh_token: string; token_type: 'Bearer'; expires_in: number };
type Device = { device_id: string; user_id: string; device_expires: number; device_kind:'user'|'admin' };
type Grant = Device & { id: string; app_id: string; redirect_uri: string; expires_at: number; refresh_hash: string };

const activeDeviceJoins = `
  LEFT JOIN users u ON u.uuid = s.user_id AND s.device_kind='user'
  LEFT JOIN user_sessions d ON d.session_id = s.id AND d.uuid = s.user_id AND d.revoked_at IS NULL AND s.device_kind='user'
  JOIN apps a ON a.app_id = v.app_id AND a.status = 'active'
  LEFT JOIN user_apps p ON p.uuid = u.uuid AND p.app_id = a.app_id
`;
// The platform administrator's device may use Billing and every active V2 App (default access to all Apps).
const activeDeviceChecks = `v.enabled = 1 AND s.revoked_at IS NULL
  AND unixepoch(s.expires_at) > unixepoch()
  AND ((s.device_kind='admin' AND ((v.app_id='billing' AND v.access_mode='system') OR a.app_version='v2'))
    OR (s.device_kind='user' AND u.status='active' AND unixepoch(d.expires_at)>unixepoch()
      AND (v.access_mode = 'system' OR a.app_version='v2' OR p.enabled = 1)))`;
const deviceExpiry = `CASE WHEN s.device_kind='admin' THEN unixepoch(s.expires_at)
  ELSE MIN(unixepoch(s.expires_at), unixepoch(d.expires_at)) END`;

function bearer(value?: string) {
  return /^Bearer ([A-Za-z0-9._~-]{1,4096})$/.exec(value || '')?.[1];
}

/** A person may not open this App: explain why on Auth Center's access page (purchase, plan, invitation or a hold). */
async function accessDenied(c: Context, appId: string, userId: string, resumePath?: string) {
  const restricted = ['apps', 'all'].includes(await restrictionFor(c.env.DB, userId));
  const app: any = await c.env.DB.prepare(`SELECT a.app_name, (SELECT json_extract(v.config_json,'$.access_model') FROM app_version_commands v
    WHERE v.app_id=a.app_id AND v.state='applied') AS access_model FROM apps a WHERE a.app_id=?`).bind(appId).first().catch(() => null);
  const reason = restricted ? 'restricted' : ({ lifetime: 'purchase_required', subscription: 'subscription_required', restricted: 'invitation_only' } as Record<string, string>)[app?.access_model] ?? 'not_allowed';
  // continue: the same authorize request, so the access page can open the App once a gift has given access.
  const query = new URLSearchParams({ app: appId, name: String(app?.app_name || appId).slice(0, 120), reason });
  if (reason === 'purchase_required' && resumePath && validAuthorizeResume(resumePath)) query.set('continue', resumePath);
  return c.redirect('/app-access?' + query, 302);
}

function error(c: Context, code: string, status: 400 | 401 | 403 | 409 | 429 | 503 = 400) {
  return c.json({ code }, status, headers);
}

export function config(c: Context) {
  const { AUTH_V2_ISSUER, AUTH_V2_SIGNING_JWK, AUTH_V2_SIGNING_KID, AUTH_V2_RECEIPT_KEY } = c.env;
  if (!AUTH_V2_ISSUER || !AUTH_V2_SIGNING_JWK || typeof AUTH_V2_RECEIPT_KEY !== 'string' || AUTH_V2_RECEIPT_KEY.length < 32) {
    throw new Error('V2 signing configuration unavailable');
  }
  const url = new URL(AUTH_V2_ISSUER);
  if (url.protocol !== 'https:' || AUTH_V2_ISSUER !== url.origin) throw new Error('Invalid V2 issuer');
  return { issuer: url.origin, raw: String(AUTH_V2_SIGNING_JWK), kid: String(AUTH_V2_SIGNING_KID || ''), receiptKey: AUTH_V2_RECEIPT_KEY };
}

let loadedKeys: { raw: string; kid: string; key: ReturnType<typeof buildKeys> } | undefined;
async function buildKeys(raw: string, configuredKid: string) {
  const { kty, crv, x, y, d } = JSON.parse(raw);
  if (kty !== 'EC' || crv !== 'P-256' || !x || !y || !d) throw new Error('Invalid V2 signing key');
  const jwk = { kty, crv, x, y, alg: 'ES256' };
  const kid = configuredKid || await calculateJwkThumbprint(jwk);
  const [publicKey, privateKey] = await Promise.all([importJWK(jwk, 'ES256'), importJWK({ ...jwk, d }, 'ES256')]);
  return { jwk: { ...jwk, kid, use: 'sig' }, publicKey, privateKey };
}

export function keys(conf: ReturnType<typeof config>) {
  if (loadedKeys?.raw !== conf.raw || loadedKeys?.kid !== conf.kid) {
    loadedKeys = { raw: conf.raw, kid: conf.kid, key: buildKeys(conf.raw, conf.kid) };
  }
  return loadedKeys.key;
}

// D07: authentication context. A user device that completed a second factor is AAL2 and carries amr=['mfa'].
// Older schemas without the MFA column (and admin devices, which have their own session model) report AAL1.
export async function assurance(c: Context, grant: Pick<Grant, 'device_id' | 'device_kind'>) {
  if (grant.device_kind !== 'user') return { acr: 'aal1' as const, amr: [] as string[] };
  try {
    const row: any = await c.env.DB.prepare('SELECT * FROM auth_sessions WHERE id = ?').bind(grant.device_id).first();
    if (row?.mfa_verified !== 1) return { acr: 'aal1' as const, amr: [] as string[] };
    // amr marks how the second factor was proven, so Apps can require phishing-resistant 'hwk' (Passkey) for step-up.
    const marker: Record<string, string> = { totp: 'otp', email: 'email', passkey: 'hwk', recovery: 'rec' };
    return { acr: 'aal2' as const, amr: ['mfa', ...(marker[row.mfa_method] ? [marker[row.mfa_method]] : [])] };
  } catch { return { acr: 'aal1' as const, amr: [] as string[] }; }
}

/**
 * The person's profile, as the legacy JWT carried it: uuid (the stable identifier SubApps key users by), username,
 * full name, email and avatar URL. Included in V2 access tokens and in introspection.
 */
export async function profileClaims(c: Context, userId: string, deviceKind: string) {
  if (deviceKind === 'admin' || userId === 'admin') {
    return { uuid: 'admin', username: c.env.ADMIN_USERNAME || 'admin', name: 'Admin', email: null, email_verified: false, avatar_url: null };
  }
  const user: any = await c.env.DB.prepare('SELECT uuid, username, name, email, email_verified, avatar_key, avatar_data FROM users WHERE uuid = ?').bind(userId).first();
  if (!user) return { uuid: userId, username: null, name: null, email: null, email_verified: false, avatar_url: null };
  const origin = (c as any).get?.('ingressPublicOrigin') || c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
  const hasAvatar = Boolean(user.avatar_key) || (typeof user.avatar_data === 'string' && user.avatar_data.startsWith('data:image/'));
  return { uuid: user.uuid, username: user.username, name: user.name || user.username, email: user.email || null, email_verified: Boolean(user.email_verified),
    avatar_url: hasAvatar ? `${origin}/api/avatar/${encodeURIComponent(user.uuid)}?v=${encodeURIComponent(user.avatar_key || 'legacy')}` : null };
}

async function issue(c: Context, grant: Grant, refresh: string): Promise<SessionGrant> {
  const conf = config(c);
  const key = await keys(conf);
  const now = nowSeconds();
  const exp = Math.min(now + accessTtl, grant.expires_at, grant.device_expires);
  const context = await assurance(c, grant);
  const profile = await profileClaims(c, grant.user_id, grant.device_kind);
  const access = await new SignJWT({ sid: grant.id, client_id: grant.app_id, scope: 'app:session', identity_type:grant.device_kind,
    acr: context.acr, ...(context.amr.length ? { amr: context.amr } : {}), ...profile })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: key.jwk.kid })
    .setIssuer(conf.issuer).setAudience(grant.app_id).setSubject(grant.user_id).setIssuedAt(now).setExpirationTime(exp)
    .sign(key.privateKey);
  return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: exp - now };
}

export async function centralSession(c: Context) {
  const token = getCookie(c, 'sso_session');
  if (token && c.env.JWT_SECRET) {
    const claims = await verifyJWT(token, c.env.JWT_SECRET).catch(() => null);
    if (claims?.session_kind === 'durable' && claims.identity_type !== 'test'
        && claims.session_id && claims.sub && await durableSessionActive(c, claims)) {
      return { deviceId: String(claims.session_id), userId: String(claims.sub), kind:claims.sub==='admin'?'admin':'user' };
    }
  }
  const refresh = await findRefreshSession(c);
  return refresh ? { deviceId:refresh.row.id, userId:refresh.admin?'admin':refresh.row.user_id, kind:refresh.admin?'admin':'user' } : null;
}

function approvedCallback(uri: string) {
  try {
    const url = new URL(uri);
    return uri === url.href && url.protocol === 'https:' && !url.username && !url.password && !url.hash
      && !['code', 'state', 'error', 'token'].some(param => url.searchParams.has(param));
  } catch { return false; }
}

async function authorize(c: Context) {
  config(c);
  const { client_id, redirect_uri, state, code_challenge, code_challenge_method, response_type } = c.req.query();
  if (!validAppId.test(client_id ?? '') || !redirect_uri || redirect_uri.length > 1024 || !approvedCallback(redirect_uri)
      || !state || state.length > 512 || !/^[A-Za-z0-9._~-]+$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(code_challenge ?? '')
      || code_challenge_method !== 'S256' || response_type !== 'code') return error(c, 'invalid_request');
  const params = new URL(c.req.url).searchParams;
  if (['client_id','redirect_uri','state','code_challenge','code_challenge_method','response_type'].some(name => params.getAll(name).length !== 1)) {
    return error(c, 'invalid_request');
  }
  const registered = await c.env.DB.prepare(`
    SELECT 1 FROM auth_v2_callbacks cb JOIN auth_v2_clients v ON cb.app_id = v.app_id
    JOIN apps a ON a.app_id = v.app_id AND a.status = 'active'
    WHERE cb.app_id = ? AND cb.redirect_uri = ? AND v.enabled = 1
  `).bind(client_id, redirect_uri).first();
  if (!registered) return error(c, 'invalid_redirect');

  // prompt=select_account shows the account chooser; prompt=login adds another account. Both resume this
  // request without the prompt, so the chooser cannot loop. Unknown prompts are rejected (OIDC behaviour).
  const prompt = params.getAll('prompt');
  if (prompt.length > 1 || (prompt[0] && !['select_account', 'login', 'none'].includes(prompt[0]))) return error(c, 'invalid_request');
  const resumePath = new URL(c.req.url).pathname + '?' + new URLSearchParams({ client_id, redirect_uri, state,
    code_challenge, code_challenge_method, response_type });
  const session = await centralSession(c);
  if (prompt[0] === 'none' && !session) return error(c, 'login_required', 401);
  if (prompt[0] === 'select_account') return c.redirect('/accounts/choose?' + new URLSearchParams({ continue: resumePath }));
  // The default account was signed out but others on this browser are still signed in: let the person choose one
  // (the chooser resumes this request) instead of showing an empty sign-in page.
  if (!session && prompt[0] !== 'login' && await signedInAccountCount(c) > 0) {
    return c.redirect('/accounts/choose?' + new URLSearchParams({ continue: resumePath }));
  }
  if (!session || prompt[0] === 'login') {
    await createLoginIntent(c, resumePath);
    return c.redirect(session ? '/login?add_account=1' : '/login');
  }
  // The platform administrator has default access to every App; SubApps recognise it by role=admin (introspection).
  if (session.kind!=='admin' && !await appCommercialAccess(c.env,client_id,session.userId)) return accessDenied(c, client_id, session.userId, resumePath);
  const code = randomToken();
  const now = nowSeconds();
  const result = await c.env.DB.prepare(`
    INSERT INTO auth_v2_codes (code_hash, app_id, device_id, redirect_uri, challenge, created_at, expires_at,device_kind)
    SELECT ?, v.app_id, s.id, ?, ?, ?, ?,s.device_kind FROM auth_v2_central_devices s JOIN auth_v2_clients v ON v.app_id = ?
    ${activeDeviceJoins}
    WHERE s.id = ? AND s.user_id = ? AND s.device_kind=? AND ${activeDeviceChecks}
  `).bind(await digest(code), redirect_uri, code_challenge, now, now + codeTtl, client_id, session.deviceId, session.userId,session.kind).run();
  if (!result.meta.changes) return error(c, 'access_denied', 403);
  await resumeV2Authorization(c);
  const next = new URL(redirect_uri);
  next.searchParams.set('code', code);
  next.searchParams.set('state', state);
  return c.redirect(next.href);
}

/**
 * ready    the person can open the App now (gift: true when a gift gave it within the last hour)
 * pending  a gift with this App is on its way (the page waits and asks again)
 * none     nothing is on the way (the page offers the purchase)
 */
async function appAccessStatus(c: Context) {
  const appId = c.req.query('app') || '';
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(appId)) return error(c, 'invalid_request');
  const session = await centralSession(c);
  if (!session) return error(c, 'login_required', 401);
  // The page asks at growing intervals; this caps a page left open or a script (per account, per minute).
  if (await bump(c.env.DB, 'app_access_status:' + session.userId, 60).catch(() => 0) > 30) return error(c, 'rate_limited', 429);
  if (session.kind === 'admin' || await appCommercialAccess(c.env, appId, session.userId)) {
    const arrival = session.kind === 'admin' ? null : await giftArrival(c.env, session.userId, appId);
    return c.json({ state: 'ready', gift: arrival?.recent === true });
  }
  const arrival = await giftArrival(c.env, session.userId, appId);
  // Reporting a new account can give its gift right away: check access again once a gift has just arrived.
  if (arrival?.recent && await appCommercialAccess(c.env, appId, session.userId)) return c.json({ state: 'ready', gift: true });
  return c.json({ state: arrival?.pending ? 'pending' : 'none' });
}

// Sign-in resumes the V2 App authorization and the MCP OAuth authorization (/oauth/authorize).
export function validAuthorizeResume(path: unknown): path is string {
  return typeof path === 'string' && path.length < 2048 && (path.startsWith(root + '/authorize?') || path.startsWith('/oauth/authorize?')) && !/[\\\u0000-\u001f]/u.test(path)
    && !new URL(path, 'https://local.invalid').searchParams.has('prompt');
}

// Remembers an authorize request so sign-in can resume it (single use, five minutes).
export async function createLoginIntent(c: Context, requestPath: string) {
  if (!validAuthorizeResume(requestPath)) return false;
  const nonce = randomToken();
  await c.env.DB.prepare('INSERT INTO auth_v2_login_intents VALUES (?, ?, ?)').bind(await digest(nonce), requestPath, nowSeconds() + 300).run();
  setCookie(c, intentCookie, nonce, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 300 });
  return true;
}

export async function resumeV2Authorization(c: Context) {
  const nonce = getCookie(c, intentCookie);
  if (!nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return null;
  const row = await c.env.DB.prepare(
    'DELETE FROM auth_v2_login_intents WHERE intent_hash = ? AND expires_at > ? RETURNING request_path'
  ).bind(await digest(nonce), nowSeconds()).first();
  setCookie(c, intentCookie, '', { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 0 });
  return validAuthorizeResume(row?.request_path) ? String(row.request_path) : null;
}

export async function authenticateClient(c: Context, id: unknown): Promise<Client | null> {
  const credential = bearer(c.req.header('x-aryuki-service-authorization'));
  if (!credential || credential.length < 24 || typeof id !== 'string' || !validAppId.test(id)) return null;
  return c.env.DB.prepare(`
    SELECT v.app_id, v.access_mode FROM auth_v2_clients v JOIN apps a ON a.app_id = v.app_id
    WHERE v.app_id = ? AND v.service_hash = ? AND v.enabled = 1 AND a.status = 'active'
  `).bind(id, await digest(credential)).first();
}

function activeGrant(c: Context, appId: string, id: string): Promise<Grant | null> {
  return c.env.DB.prepare(`
    SELECT g.*, s.user_id, ${deviceExpiry} AS device_expires
    FROM auth_v2_grants g JOIN auth_v2_central_devices s ON s.id=g.device_id AND s.device_kind=g.device_kind
    JOIN auth_v2_clients v ON v.app_id = g.app_id
    ${activeDeviceJoins}
    WHERE g.id = ? AND g.app_id = ? AND g.revoked_at IS NULL AND g.expires_at > unixepoch() AND ${activeDeviceChecks}
      AND EXISTS (SELECT 1 FROM auth_v2_callbacks WHERE app_id = g.app_id AND redirect_uri = g.redirect_uri)
  `).bind(id, appId).first();
}

async function exchange(c: Context, client: Client, body: Record<string, unknown>) {
  const { code, code_verifier, redirect_uri } = body;
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code) || typeof code_verifier !== 'string'
      || !validVerifier.test(code_verifier) || typeof redirect_uri !== 'string' || redirect_uri.length > 1024) {
    return error(c, 'invalid_grant');
  }
  const id = crypto.randomUUID();
  const refresh = `${id}.${randomToken()}`;
  const codeHash = await digest(code);
  const challenge = await digest(code_verifier);
  const row = await c.env.DB.prepare(`
    SELECT s.id AS device_id, s.user_id, s.device_kind, ${deviceExpiry} AS device_expires
    FROM auth_v2_codes k JOIN auth_v2_central_devices s ON s.id=k.device_id AND s.device_kind=k.device_kind
    JOIN auth_v2_clients v ON v.app_id = k.app_id
    JOIN auth_v2_callbacks cb ON cb.app_id = k.app_id AND cb.redirect_uri = k.redirect_uri
    ${activeDeviceJoins}
    WHERE k.code_hash = ? AND k.app_id = ? AND k.redirect_uri = ? AND k.challenge = ?
      AND k.expires_at > unixepoch() AND k.consumed_by IS NULL AND ${activeDeviceChecks}
  `).bind(codeHash, client.app_id, redirect_uri, challenge).first() as Device | null;
  if (!row || !await appCommercialAccess(c.env,client.app_id,row.user_id)) return error(c, 'invalid_grant');
  const now = nowSeconds();
  const grant = { ...row, app_id: client.app_id, id, redirect_uri, expires_at: row.device_expires, refresh_hash: await digest(refresh) };
  const tokens = await issue(c, grant, refresh);
  const [claim] = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE auth_v2_codes SET consumed_by = ? WHERE code_hash = ? AND app_id = ?
      AND redirect_uri = ? AND challenge = ? AND expires_at > unixepoch() AND consumed_by IS NULL
      AND EXISTS (SELECT 1 FROM auth_v2_central_devices s JOIN auth_v2_clients v ON v.app_id = auth_v2_codes.app_id
        JOIN auth_v2_callbacks cb ON cb.app_id = v.app_id AND cb.redirect_uri = auth_v2_codes.redirect_uri
        ${activeDeviceJoins} WHERE s.id = auth_v2_codes.device_id AND s.device_kind=auth_v2_codes.device_kind AND ${activeDeviceChecks})`)
      .bind(id, codeHash, client.app_id, redirect_uri, challenge),
    c.env.DB.prepare(`INSERT INTO auth_v2_grants (id, app_id, device_id, redirect_uri, refresh_hash, created_at, expires_at,device_kind)
      SELECT consumed_by, app_id, device_id, redirect_uri, ?, ?, ?,device_kind FROM auth_v2_codes WHERE code_hash = ? AND consumed_by = ?`)
      .bind(grant.refresh_hash, now, grant.expires_at, codeHash, id),
  ]);
  return claim.meta.changes ? c.json(tokens, 200, headers) : error(c, 'invalid_grant');
}

const receiptKey = (c: Context) => sha('aryuki-auth-v2-receipt:' + config(c).receiptKey);

async function recoverRotation(c: Context, grant: Grant, oldHash: string, requestId: string) {
  const receipt = await c.env.DB.prepare(`SELECT request_id, response_ciphertext, response_expires_at
    FROM auth_v2_refresh_uses WHERE grant_id = ? AND old_hash = ?`).bind(grant.id, oldHash).first();
  if (!receipt) return error(c, 'invalid_grant');
  if (receipt.request_id !== requestId) {
    await c.env.DB.prepare('UPDATE auth_v2_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .bind(nowSeconds(), grant.id).run();
    return error(c, 'invalid_grant');
  }
  if (!receipt.response_ciphertext || receipt.response_expires_at <= nowSeconds()
      || !await activeGrant(c, grant.app_id, grant.id)) return error(c, 'invalid_grant');
  const { plaintext } = await compactDecrypt(receipt.response_ciphertext, await receiptKey(c));
  const result = JSON.parse(decoder.decode(plaintext));
  if (result.grant_id !== grant.id || result.request_id !== requestId || result.old_hash !== oldHash) throw new Error('Invalid receipt binding');
  return c.json(result.tokens, 200, headers);
}

async function rotate(c: Context, client: Client, body: Record<string, unknown>) {
  const { refresh_token, refresh_request_id } = body;
  if (typeof refresh_token !== 'string' || !/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(refresh_token)
      || typeof refresh_request_id !== 'string' || !validRequestId.test(refresh_request_id)) return error(c, 'invalid_grant');
  const [id] = refresh_token.split('.');
  const item = await activeGrant(c, client.app_id, id);
  if (!item || !await appCommercialAccess(c.env,client.app_id,item.user_id)) return error(c, 'invalid_grant');
  const oldHash = await digest(refresh_token);
  if (oldHash !== item.refresh_hash) return recoverRotation(c, item, oldHash, refresh_request_id);
  const now = nowSeconds();
  const token = `${id}.${randomToken()}`;
  const tokens = await issue(c, item, token);
  const rotation = crypto.randomUUID();
  const encrypted = await new CompactEncrypt(encoder.encode(JSON.stringify({ grant_id: id, request_id: refresh_request_id, old_hash: oldHash, tokens })))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(await receiptKey(c));
  const [changed] = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE auth_v2_grants SET refresh_hash = ?, rotation_id = ?
      WHERE id = ? AND app_id = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > unixepoch()
        AND NOT EXISTS (SELECT 1 FROM auth_v2_refresh_uses WHERE grant_id = ? AND request_id = ?)
        AND EXISTS (SELECT 1 FROM auth_v2_central_devices s JOIN auth_v2_clients v ON v.app_id = auth_v2_grants.app_id
          JOIN auth_v2_callbacks cb ON cb.app_id = v.app_id AND cb.redirect_uri = auth_v2_grants.redirect_uri
          ${activeDeviceJoins} WHERE s.id = auth_v2_grants.device_id AND s.device_kind=auth_v2_grants.device_kind AND ${activeDeviceChecks})`)
      .bind(await digest(token), rotation, id, client.app_id, oldHash, id, refresh_request_id),
    c.env.DB.prepare(`INSERT INTO auth_v2_refresh_uses (grant_id, old_hash, request_id, response_ciphertext, response_expires_at)
      SELECT id, ?, ?, ?, ? FROM auth_v2_grants WHERE id = ? AND rotation_id = ?`)
      .bind(oldHash, refresh_request_id, encrypted, now + receiptTtl, id, rotation),
  ]);
  return changed.meta.changes ? c.json(tokens, 200, headers) : recoverRotation(c, item, oldHash, refresh_request_id);
}

export async function authenticatedGrant(c: Context, clientId: string) {
  const access = bearer(c.req.header('authorization'));
  if (!access) return null;
  const conf = config(c);
  const key = await keys(conf);
  const result = await jwtVerify(access, key.publicKey, { issuer: conf.issuer, audience: clientId, typ: 'at+jwt', algorithms: ['ES256'],
    requiredClaims: ['sub','sid','exp','iat','scope','client_id'] }).catch(() => null);
  if (!result || result.protectedHeader.kid !== key.jwk.kid || result.payload.client_id !== clientId
      || result.payload.scope !== 'app:session' || typeof result.payload.sid !== 'string') return null;
  const grant = await activeGrant(c, clientId, result.payload.sid);
  const kind=result.payload.identity_type || 'user';
  return grant?.user_id === result.payload.sub && grant.device_kind===kind
      && await appCommercialAccess(c.env,clientId,grant.user_id) ? grant : null;
}

// Account IDs: standard UUIDs, and the older IDs kept for migrated accounts (same safe format as billing-directory).
const uuidPattern = /^[A-Za-z0-9_-]{1,128}$/;
const emailPattern = /^[^\s@<>"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const receiptLinkHosts = /^(pay\.stripe\.com|invoice\.stripe\.com|([a-z0-9-]+\.)*aryuki\.com)$/;

// Billing receipts: sent from payment@billing.aryuki.com to the account's verified email, and also to the email the
// customer gave at Stripe Checkout when it differs (or when the account has no verified email). One job per address.
async function sendReceipt(c: Context, body: Record<string, unknown>) {
  const { user_uuid, receipt_id, item, amount, paid_at, reference, receipt_url, order_kind, extra_recipient } = body;
  const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() && value.length <= max;
  if (typeof user_uuid !== 'string' || !uuidPattern.test(user_uuid) || typeof receipt_id !== 'string' || !/^[A-Za-z0-9_.:-]{8,160}$/.test(receipt_id)
      || !text(item, 160) || !text(amount, 40) || !text(paid_at, 80) || !text(reference, 160)
      || (extra_recipient !== undefined && extra_recipient !== null && (typeof extra_recipient !== 'string' || !emailPattern.test(extra_recipient)))) return error(c, 'invalid_request');
  let link = '';
  try { const url = typeof receipt_url === 'string' ? new URL(receipt_url) : null; if (url && url.protocol === 'https:' && receiptLinkHosts.test(url.hostname)) link = url.href; } catch { link = ''; }
  const user: any = await c.env.DB.prepare(`SELECT email, username, name FROM users WHERE uuid = ? AND status = 'active'`).bind(user_uuid).first();
  if (!user) return c.json({ status: 'no_account' }, 200, headers);
  const verified: any = await c.env.DB.prepare(`SELECT email FROM users WHERE uuid = ? AND email IS NOT NULL AND email_verified = 1`).bind(user_uuid).first();
  const recipients = [verified?.email, extra_recipient].filter((value, index, all): value is string => typeof value === 'string' && !!value
    && all.findIndex(other => typeof other === 'string' && other.toLowerCase() === value.toLowerCase()) === index);
  if (!recipients.length) return c.json({ status: 'no_recipient' }, 200, headers);
  const payload = { username: user.name || user.username, kind: order_kind === 'subscription' ? 'subscription' : 'purchase', item, amount, paid_at, reference,
    action_url: link || `https://${c.env.BILLING_PUBLIC_HOST || 'billing.aryuki.com'}/user?view=transactions`, action_label: link ? 'View receipt' : 'Open Billing' };
  const statuses: string[] = [];
  for (const [index, to] of recipients.entries()) {
    const id = await enqueueEmail(c as any, to, 'billing_receipt', payload, '', { dedupeKey: `billing:receipt:${receipt_id}:${index}`,
      senderName: 'Aryuki Billing', senderEmail: 'payment@billing.aryuki.com' });
    const job: any = await c.env.DB.prepare('SELECT status FROM email_jobs WHERE id = ?').bind(id).first();
    statuses.push(job?.status === 'suppressed' ? 'suppressed' : 'queued');
  }
  return c.json({ status: statuses.includes('queued') ? 'queued' : 'suppressed', recipients: recipients.length }, 200, headers);
}

async function notifyEmail(c: Context, body: Record<string, unknown>) {
  if (body.kind === 'receipt') return sendReceipt(c, body);
  const { user_uuid, title, message, action_url, dedupe_key } = body;
  if (typeof user_uuid !== 'string' || !uuidPattern.test(user_uuid) || typeof title !== 'string' || !title.trim() || title.length > 120
      || typeof message !== 'string' || !message.trim() || message.length > 1000 || typeof dedupe_key !== 'string'
      || !/^[A-Za-z0-9_.:-]{8,160}$/.test(dedupe_key)) return error(c, 'invalid_request');
  let action = '';
  if (action_url !== undefined) {
    let url: URL | null = null;
    try { url = typeof action_url === 'string' ? new URL(action_url) : null; } catch { url = null; }
    if (!url || url.protocol !== 'https:' || !/(^|\.)aryuki\.com$/.test(url.hostname)) return error(c, 'invalid_request');
    action = url.href;
  }
  const user: any = await c.env.DB.prepare(`SELECT email, username, name FROM users WHERE uuid = ? AND status = 'active' AND email IS NOT NULL AND email_verified = 1`)
    .bind(user_uuid).first();
  if (!user) return c.json({ status: 'no_verified_email' }, 200, headers);
  const id = await enqueueEmail(c as any, String(user.email), 'app_notice', { username: user.name || user.username, title: title.trim(),
    body: message.trim(), action_url: action, action_label: 'Open Billing', product: 'Aryuki Billing' }, '',
    { dedupeKey: 'billing:' + dedupe_key, senderName: 'Aryuki Billing' });
  const job: any = await c.env.DB.prepare('SELECT status FROM email_jobs WHERE id = ?').bind(id).first();
  return c.json({ status: job?.status === 'suppressed' ? 'suppressed' : 'queued' }, 200, headers);
}

export function registerV2Auth(app: Hono<{ Bindings: any; Variables: any }>) {
  app.use(`${root}/*`, async (c, next) => {
    c.header('Cache-Control', headers['Cache-Control']);
    c.header('Referrer-Policy', headers['Referrer-Policy']);
    await next();
  });
  app.get('/.well-known/jwks.json', async (c) => {
    try { return c.json({ keys: [(await keys(config(c))).jwk] }, 200, { 'Cache-Control': 'public, max-age=60' }); }
    catch { return error(c, 'auth_v2_unavailable', 503); }
  });
  // The App access page asks whether a gift is giving this App to the signed-in person (identity from the session only).
  app.get(`${root}/app-access-status`, async (c) => {
    try { return await appAccessStatus(c); }
    catch { return error(c, 'auth_v2_unavailable', 503); }
  });
  app.get(`${root}/authorize`, async (c) => {
    try { return await authorize(c); }
    catch { return error(c, 'auth_v2_unavailable', 503); }
  });
  app.post(`${root}/:operation`, bodyLimit({ maxSize: 4096 }), async (c) => {
    const operation = c.req.param('operation');
    if (!['introspect', 'token', 'revoke', 'app-config','billing-profile','billing-directory','notify-email','billing-email'].includes(operation)) return c.notFound();
    if (!/^application\/json(?:;|$)/i.test(c.req.header('content-type') || '')) return error(c, 'invalid_request');
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return error(c, 'invalid_request');
    try {
      config(c);
      const client = await authenticateClient(c, body.client_id);
      if (!client) return error(c, 'invalid_client', 401);
      if (operation === 'app-config') {
        const storage = await readStorageApp(c,client.app_id);
        // mcp: the App's MCP resources and approved capability manifests (design/mcp-authorization 09 §2.4).
        const mcp = await import('./mcp/routes').then(m => m.mcpAppConfig(c.env, client.app_id)).catch(() => []);
        return c.json({ app_id:client.app_id, scopes:storage ? ['storage:meter'] : [], storage, mcp },200,headers);
      }
      if (operation === 'billing-email') {
        // The account's verified email, so Billing can put it on the Stripe customer (Checkout then shows it pre-filled).
        if (client.app_id !== 'billing') return error(c, 'insufficient_scope', 403);
        if (typeof body.user_uuid !== 'string' || !uuidPattern.test(body.user_uuid)) return error(c, 'invalid_request');
        const row: any = await c.env.DB.prepare(`SELECT email FROM users WHERE uuid = ? AND status = 'active' AND email IS NOT NULL AND email_verified = 1`).bind(body.user_uuid).first();
        return c.json({ email: row?.email ?? null }, 200, headers);
      }
      if (operation === 'notify-email') {
        // Billing notification emails: Billing decides who opted in; AuthCenter owns addresses and suppression.
        if (client.app_id !== 'billing') return error(c, 'insufficient_scope', 403);
        return await notifyEmail(c, body);
      }
      if (operation === 'token') {
        if (body.grant_type === 'authorization_code') return await exchange(c, client, body);
        if (body.grant_type === 'refresh_token') return await rotate(c, client, body);
        return error(c, 'unsupported_grant_type');
      }
      if (operation === 'introspect') {
        // MCP delegated tokens (token exchange): Billing's contract is unchanged; identity-only checks are refused.
        const delegated = await import('./mcp/extras').then(m => m.delegatedIntrospection(c, client.app_id, body.required_scope));
        if (delegated) return delegated;
      }
      const grant = await authenticatedGrant(c, client.app_id);
      if (!grant) return error(c, 'invalid_token', 401);
      if (operation==='billing-profile') {
        if (client.app_id!=='billing') return error(c,'insufficient_scope',403);
        if (grant.device_kind==='admin' && grant.user_id==='admin') {
          return c.json({sub:'admin',username:c.env.ADMIN_USERNAME || 'admin',display_name:'Admin',avatar:false},200,headers);
        }
        const profile=await c.env.DB.prepare(`SELECT uuid,username,name,(avatar_key IS NOT NULL OR avatar_data LIKE 'data:image/%') AS avatar
          FROM users WHERE uuid=? AND status='active'`).bind(grant.user_id).first();
        if (!profile) return error(c,'invalid_token',401);
        return c.json({sub:profile.uuid,username:profile.username,display_name:profile.name || profile.username,avatar:Boolean(profile.avatar)},200,headers);
      }
      if (operation==='billing-directory') {
        // Billing administration user picker. Billing enforces its own administrator scope before calling; AuthCenter
        // answers only the Billing system client for a signed-in grant, returns at most 20 people and never credentials.
        if (client.app_id!=='billing') return error(c,'insufficient_scope',403);
        const query=typeof body.query==='string' ? body.query.trim().slice(0,100) : '';
        const ids=Array.isArray(body.ids) ? body.ids.filter((id:unknown):id is string=>typeof id==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)).slice(0,50) : [];
        if (!ids.length && query.length<2) return c.json({items:[]},200,headers);
        const columns=`uuid,username,name,email,status,(avatar_key IS NOT NULL OR avatar_data LIKE 'data:image/%') AS avatar,created_at`;
        const like='%'+query.toLowerCase().replace(/[\\%_]/g,(m:string)=>'\\'+m)+'%';
        const prefix=like.slice(1);
        const {results}=ids.length
          ? await c.env.DB.prepare(`SELECT ${columns} FROM users WHERE uuid IN (SELECT value FROM json_each(?)) LIMIT 50`).bind(JSON.stringify(ids)).all()
          : await c.env.DB.prepare(`SELECT ${columns} FROM users WHERE uuid=?1 OR lower(email)=lower(?1)
              OR lower(username) LIKE ?2 ESCAPE '\\' OR lower(name) LIKE ?2 ESCAPE '\\' OR lower(email) LIKE ?2 ESCAPE '\\'
              ORDER BY (uuid=?1 OR lower(email)=lower(?1)) DESC, (lower(name) LIKE ?3 ESCAPE '\\') DESC, name LIMIT 20`)
            .bind(query,like,prefix).all();
        return c.json({items:results.map((row:any)=>({uuid:row.uuid,username:row.username,display_name:row.name || row.username,email:row.email,
          status:row.status,avatar:Boolean(row.avatar),created_at:row.created_at}))},200,headers);
      }
      if (operation === 'introspect') {
        if (body.required_scope === undefined) {
          const adminSession=grant.device_kind==='admin'
            // Recent authentication = the later of signing in and the last "Verify it's you" on this admin session.
            ? await c.env.DB.prepare(`SELECT max(unixepoch(s.created_at), COALESCE((SELECT v.verified_at FROM auth_session_verifications v
                WHERE v.session_id=s.id AND v.user_id='admin'),0)) AS authenticated_at FROM admin_auth_sessions s WHERE s.id=? AND s.revoked_at IS NULL`).bind(grant.device_id).first()
            : null;
          const context = await assurance(c, grant);
          const role = grant.device_kind==='admin' ? 'admin'
            : ((await c.env.DB.prepare('SELECT role FROM users WHERE uuid=?').bind(grant.user_id).first())?.role === 'admin' ? 'admin' : 'user');
          return c.json({ active:true, sub:grant.user_id, client_id:grant.app_id, sid:grant.id, role, acr:context.acr, amr:context.amr,
            ...(await profileClaims(c, grant.user_id, grant.device_kind)),
            ...(grant.device_kind==='admin' ? {identity_type:'admin',authenticated_at:adminSession?.authenticated_at ?? null} : {}) },200,headers);
        }
        if (body.required_scope==='ai:generate') {
          const meter=await c.env.DB.prepare(`SELECT 1 AS enabled FROM app_version_commands c JOIN apps a USING(app_id)
            WHERE c.app_id=? AND c.state='applied' AND a.app_version='v2' AND a.status='active'
            AND EXISTS(SELECT 1 FROM json_each(c.config_json,'$.resource_meters') WHERE value='ai')`).bind(client.app_id).first();
          return meter?.enabled===1 && grant.device_kind==='user'
            ? c.json({active:true,sub:grant.user_id,client_id:grant.app_id,sid:grant.id},200,headers)
            : error(c,'insufficient_scope',403);
        }
        if (body.required_scope==='billing:read') {
          // Read-only Billing information for this App (design 15 §6); purchases and changes never use this capability.
          const v2=await c.env.DB.prepare(`SELECT 1 AS ok FROM apps WHERE app_id=? AND app_version='v2' AND status='active'`).bind(client.app_id).first();
          return v2?.ok===1 && grant.device_kind==='user'
            ? c.json({active:true,sub:grant.user_id,client_id:grant.app_id,sid:grant.id},200,headers)
            : error(c,'insufficient_scope',403);
        }
        if (body.required_scope==='meter:report') {
          // Generic Billing meters: only V2 Apps whose applied registry declares a business meter.
          const meter=await c.env.DB.prepare(`SELECT 1 AS enabled FROM app_version_commands c JOIN apps a USING(app_id)
            WHERE c.app_id=? AND c.state='applied' AND a.app_version='v2' AND a.status='active'
            AND EXISTS(SELECT 1 FROM json_each(c.config_json,'$.resource_meters') WHERE value IN ('agent','compute','items','custom'))
            ORDER BY c.revision DESC LIMIT 1`).bind(client.app_id).first();
          return meter?.enabled===1 && grant.device_kind==='user'
            ? c.json({active:true,sub:grant.user_id,client_id:grant.app_id,sid:grant.id},200,headers)
            : error(c,'insufficient_scope',403);
        }
        if (body.required_scope !== 'storage:meter') return error(c,'insufficient_scope',403);
        const storage = await readStorageApp(c,client.app_id);
        return storage ? c.json({ active:true, sub:grant.user_id,client_id:grant.app_id,sid:grant.id,storage },200,headers)
          : error(c,'insufficient_scope',403);
      }
      // Global and device revocation belong to the central account session center.
      if (body.scope !== 'app') return error(c, 'insufficient_scope', 403);
      await c.env.DB.prepare('UPDATE auth_v2_grants SET revoked_at = ? WHERE id = ? AND app_id = ? AND revoked_at IS NULL')
        .bind(nowSeconds(), grant.id, grant.app_id).run();
      return c.body(null, 204, headers);
    } catch { return error(c, 'auth_v2_unavailable', 503); }
  });
}

export async function cleanupV2Auth(db: any) {
  const now = nowSeconds();
  await db.batch([
    db.prepare('DELETE FROM auth_v2_login_intents WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM auth_v2_codes WHERE expires_at <= ?').bind(now),
    db.prepare('UPDATE auth_v2_refresh_uses SET response_ciphertext = NULL WHERE response_expires_at <= ? AND response_ciphertext IS NOT NULL').bind(now),
    db.prepare('DELETE FROM auth_v2_grants WHERE expires_at <= ? OR revoked_at <= ?').bind(now, now - 86400),
  ]);
}
