// MCP authorization server: phases 1-2 acceptance (design/mcp-authorization/13-implementation-phases-and-acceptance.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { exportJWK, generateKeyPair, jwtVerify, createLocalJWKSet, decodeJwt } from 'jose';
import worker from '../src/index';
import { generateJWT } from '../src/auth';

const issuer = 'https://accounts.example.invalid';
const resourceUri = 'https://notes.example.invalid/mcp';
const appId = 'notes';
const service = 'fixture-notes-service-credential-0001';
const cimd = 'https://client.example.invalid/oauth/client.json';
const hostedRedirect = 'https://client.example.invalid/callback';
const localCimd = 'https://localtool.example.invalid/oauth/metadata.json';
const verifier = 'v'.repeat(64);
const hash = async (v: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))).toString('base64url');
const day = 86400;

const manifest = (overrides: any = {}) => ({
  manifest_version: 1, app_id: appId, resource: resourceUri, billing_tools: ['status'],
  scopes: [
    { name: 'notes:documents:read', major: 1, data_class: 'private', initial: true,
      text: { en: { title: 'View your notes', description: 'Read notes.' }, ja: { title: 'ノートを表示', description: 'ノートを読む。' } } },
    { name: 'notes:documents:update', major: 1, data_class: 'private', implies: ['notes:documents:read'],
      text: { en: { title: 'Change your notes', description: 'Edit notes.' }, ja: { title: 'ノートを変更', description: 'ノートを編集。' } } },
    { name: 'notes:documents:delete', major: 1, data_class: 'private', requires_aal: 'aal2',
      text: { en: { title: 'Delete your notes', description: 'Delete notes.' }, ja: { title: 'ノートを削除', description: 'ノートを削除。' } } },
    { name: 'notes:documents:share', major: 1, data_class: 'private',
      text: { en: { title: 'Share your notes', description: 'Share notes.' }, ja: { title: 'ノートを共有', description: 'ノートを共有。' } } },
  ],
  tools: [
    { name: 'search_notes', title: 'Search notes', required_scopes: { all: ['notes:documents:read'] }, annotations: { readOnlyHint: true, destructiveHint: false } },
    { name: 'delete_note', title: 'Delete a note', required_scopes: { all: ['notes:documents:delete'] }, annotations: { readOnlyHint: false, destructiveHint: true }, status_check: 'sync' },
  ],
  ...overrides,
});

async function fixture(options: { access?: () => boolean } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0008_app_storage_capabilities.sql', '0009_app_version.sql', '0010_billing_admin_grants.sql',
    '0013_email_delivery.sql', '0017_email_sender.sql', '0020_mcp_authorization.sql']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  sqlite.exec('CREATE TABLE IF NOT EXISTS risk_user_state (user_id TEXT PRIMARY KEY, restriction TEXT)');
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const db = {
    prepare(sql: string) {
      let args: any[] = [];
      const statement = {
        bind(...values: any[]) { args = values; return statement; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        execute() { return { meta: { changes: sqlite.prepare(sql).run(...args).changes } }; },
        async run() { return statement.execute(); },
      };
      return statement;
    },
    async batch(statements: Array<{ execute(): unknown }>) {
      sqlite.exec('BEGIN');
      try { const result = statements.map(s => s.execute()); sqlite.exec('COMMIT'); return result; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const documents: Record<string, unknown> = {
    [cimd]: { client_id: cimd, client_name: 'Example Hosted Agent', redirect_uris: [hostedRedirect], token_endpoint_auth_method: 'none' },
    [localCimd]: { client_id: localCimd, client_name: 'Example Local Agent', redirect_uris: ['http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' },
  };
  const access = options.access ?? (() => true);
  const env: any = {
    DB: db, PUBLIC_BASE_URL: issuer, JWT_SECRET: 'fixture-central-key', ENVIRONMENT: 'test', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'fixture-admin',
    AUTH_V2_ISSUER: issuer, AUTH_V2_SIGNING_KID: 'fixture-current', AUTH_REGISTRY_SYNC_TOKEN: 'x'.repeat(40),
    AUTH_V2_SIGNING_JWK: JSON.stringify(await exportJWK(privateKey)), AUTH_V2_RECEIPT_KEY: 'fixture-only-mail-independent-receipt-key-123',
    MCP_CIMD_FETCH: async (url: string) => documents[url] ? new Response(JSON.stringify(documents[url]), { headers: { 'cache-control': 'max-age=600' } }) : new Response('no', { status: 404 }),
    BILLING_SERVICE: { fetch: async () => Response.json({ allowed: access() }) },
  };
  const expires = new Date(Date.now() + 3600e3).toISOString();
  sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash) VALUES ('user-1','sample','Sample','unused')").run();
  sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at) VALUES ('device-1','user-1','placeholder',?,?)").run(new Date().toISOString(), expires);
  sqlite.prepare("INSERT INTO user_sessions(session_id,uuid,username,expires_at) VALUES ('device-1','user-1','sample',?)").run(expires);
  sqlite.prepare("INSERT INTO apps(app_id,app_name,callback_url,secret_key,app_version) VALUES (?, 'Notes', 'https://notes.example.invalid/cb', '', 'v2')").run(appId);
  sqlite.prepare("INSERT INTO auth_v2_clients(app_id,service_hash) VALUES (?,?)").run(appId, await hash(service));
  sqlite.prepare("INSERT INTO app_version_audit(operation_id,app_id,actor,action,revision) VALUES ('00000000-0000-0000-0000-000000000001',?,'admin','register',1)").run(appId);
  sqlite.prepare(`INSERT INTO app_version_commands(app_id,operation_id,action,revision,config_json,actor,state) VALUES (?,'00000000-0000-0000-0000-000000000001','register',1,?, 'admin','applied')`)
    .run(appId, JSON.stringify({ app_name: 'Notes', access_model: 'subscription', resource_meters: ['ai'], callbacks: [] }));
  sqlite.prepare(`INSERT INTO oauth_known_clients (client_id,vendor_name,product_name,client_kind,official_redirect_hosts_json,distribution_url,documentation_url,reauth_text_json,updated_by,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(cimd, 'Example Vendor', 'Example Agent', 'hosted', JSON.stringify(['client.example.invalid']), 'https://client.example.invalid/download', 'https://client.example.invalid/docs', '{"en":"Reconnect in settings."}', 'system', 1);
  sqlite.prepare(`INSERT INTO oauth_known_clients (client_id,vendor_name,product_name,client_kind,official_redirect_hosts_json,distribution_url,documentation_url,updated_by,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(localCimd, 'Example Vendor', 'Example CLI', 'local', '[]', 'https://localtool.example.invalid/install', 'https://localtool.example.invalid/docs', 'system', 1);
  const cookie = 'sso_session=' + await generateJWT({ uuid: 'user-1', sub: 'user-1', session_id: 'device-1', session_kind: 'durable' }, env.JWT_SECRET, 1);
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(issuer + path, init), env);
  const adminHeaders = { authorization: 'Basic ' + btoa('admin:fixture-admin'), origin: issuer, 'content-type': 'application/json' };
  const admin = (path: string, body?: unknown, method = 'POST') => call(path, { method, headers: adminHeaders, body: body === undefined ? undefined : JSON.stringify(body) });
  // Register and activate the resource.
  const createdResponse = await admin('/admin/mcp/resources', { app_id: appId, resource_uri: resourceUri, display_name: 'Notes MCP' });
  const createdText = await createdResponse.text();
  if (createdResponse.status !== 200) throw new Error('create resource ' + createdResponse.status + ' ' + createdText);
  const created = JSON.parse(createdText);
  const submitted = await (await call('/v2/auth/mcp-manifest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, resource: resourceUri, manifest: manifest() }) })).json() as any;
  assert.equal(submitted.state, 'submitted', JSON.stringify(submitted.validation));
  assert.equal((await admin(`/admin/mcp/resources/${created.resource_id}/revisions/${submitted.revision}/decision`, { decision: 'approve' })).status, 200);
  assert.equal((await admin('/admin/mcp/resources', { app_id: appId, resource_uri: resourceUri, display_name: 'Notes MCP', status: 'active' })).status, 200);

  const authorizeUrl = async (params: Record<string, string> = {}) => '/oauth/authorize?' + new URLSearchParams({
    client_id: cimd, redirect_uri: hostedRedirect, response_type: 'code', state: 'st-1', code_challenge_method: 'S256',
    code_challenge: await hash(verifier), resource: resourceUri, scope: 'notes:documents:read notes:documents:delete', ...params });
  const authorize = async (params: Record<string, string> = {}, cookieValue = cookie) => call(await authorizeUrl(params), { headers: { cookie: cookieValue } });
  const consent = async (location: string, scopes: string[], duration = 'default') => {
    const id = new URL(location, issuer).searchParams.get('request')!;
    const details = await (await call('/oauth/consent/request/' + id, { headers: { cookie } })).json() as any;
    const decided = await call('/oauth/consent', { method: 'POST', headers: { cookie, origin: issuer, 'content-type': 'application/json' },
      body: JSON.stringify({ request_id: id, decision: 'allow', scopes, duration }) });
    return { details, decided: await decided.json() as any };
  };
  const form = (data: Record<string, string>) => call('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  const fullGrant = async (scopes = ['notes:documents:read'], params: Record<string, string> = {}) => {
    const first = await authorize(params);
    assert.equal(first.status, 302);
    const { details, decided } = await consent(first.headers.get('location')!, scopes);
    const back = new URL(decided.redirect);
    assert.equal(back.searchParams.get('iss'), issuer);
    const tokens = await (await form({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, code_verifier: verifier,
      redirect_uri: params.redirect_uri ?? hostedRedirect, client_id: params.client_id ?? cimd, resource: resourceUri })).json() as any;
    return { details, tokens };
  };
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'fixture-current', alg: 'ES256' }] });
  return { sqlite, env, call, admin, authorize, consent, form, fullGrant, jwks, cookie, resourceId: created.resource_id as string };
}

test('AS metadata advertises CIMD, S256, iss and form-based public clients', async () => {
  const f = await fixture();
  const meta = await (await f.call('/.well-known/oauth-authorization-server')).json() as any;
  assert.equal(meta.issuer, issuer);
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  assert.ok(meta.token_endpoint_auth_methods_supported.includes('none'));
  assert.equal(meta.client_id_metadata_document_supported, true);
  assert.equal(meta.authorization_response_iss_parameter_supported, true);
  assert.ok(meta.scopes_supported.includes('offline_access'));
});

test('authorization validates client, redirect, PKCE and resource; sign-in is resumed', async () => {
  const f = await fixture();
  assert.equal((await f.authorize({ redirect_uri: 'https://evil.example.invalid/cb' })).status, 400);
  assert.equal((await f.authorize({ client_id: 'https://unknown.example.invalid/c.json' })).status, 400);
  const plain = await f.authorize({ code_challenge_method: 'plain' });
  assert.equal(new URL(plain.headers.get('location')!).searchParams.get('error'), 'invalid_request');
  const target = await f.authorize({ resource: 'https://other.example.invalid/mcp', scope: '' });
  assert.equal(new URL(target.headers.get('location')!).searchParams.get('error'), 'invalid_target');
  assert.equal(new URL(target.headers.get('location')!).searchParams.get('iss'), issuer);
  const anonymous = await f.authorize({}, '');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/login');
  // Resource omitted: inferred from App-namespaced scopes.
  const inferred = await f.authorize({ resource: '' });
  assert.match(inferred.headers.get('location')!, /^\/oauth\/consent\?request=/);
});

test('consent, code exchange and token claims; MCP tokens are isolated from V2 App tokens', async () => {
  const f = await fixture();
  const { details, tokens } = await f.fullGrant(['notes:documents:read', 'notes:billing:read']);
  assert.equal(details.client.tier, 'verified');
  assert.equal(details.client.source_notice, false);
  const billing = details.scopes.find((s: any) => s.name === 'notes:billing:read');
  assert.equal(billing.group, 'billing');
  assert.equal(billing.default_selected, false);
  const del = details.scopes.find((s: any) => s.name === 'notes:documents:delete');
  assert.equal(del.available, false);
  assert.equal(del.unavailable_reason, 'requires_two_step_verification');
  assert.equal(tokens.token_type, 'Bearer');
  assert.ok(tokens.expires_in <= 600 && tokens.expires_in > 590);
  assert.match(tokens.refresh_token, /^mrt_/);
  const { payload, protectedHeader } = await jwtVerify(tokens.access_token, f.jwks, { issuer, audience: resourceUri, typ: 'at+jwt' });
  assert.equal(protectedHeader.typ, 'at+jwt');
  assert.equal(payload.client_id, cimd);
  assert.equal(payload.token_use, 'mcp');
  assert.equal(payload.sub, 'user-1');
  assert.ok(payload.jti && payload.gid);
  assert.deepEqual(String(payload.scope).split(' ').sort(), ['notes:billing:read', 'notes:documents:read']);
  assert.equal((payload as any).role, undefined);
  const introspect = await f.call('/v2/auth/introspect', { method: 'POST', headers: { 'content-type': 'application/json',
    'x-aryuki-service-authorization': 'Bearer ' + service, authorization: 'Bearer ' + tokens.access_token }, body: JSON.stringify({ client_id: appId }) });
  assert.equal(introspect.status, 401);
});

test('local known clients get the official-source notice, loopback any port, and no critical scopes', async () => {
  const f = await fixture();
  const response = await f.authorize({ client_id: localCimd, redirect_uri: 'http://127.0.0.1:53111/callback' });
  assert.equal(response.status, 302);
  const id = new URL(response.headers.get('location')!, issuer).searchParams.get('request')!;
  const details = await (await f.call('/oauth/consent/request/' + id, { headers: { cookie: f.cookie } })).json() as any;
  assert.equal(details.client.tier, 'known_local');
  assert.equal(details.client.source_notice, true);
  assert.equal(details.client.distribution_url, 'https://localtool.example.invalid/install');
  assert.equal(details.client.redirect_host, 'this computer (localhost)');
  assert.equal((await f.authorize({ client_id: localCimd, redirect_uri: 'http://127.0.0.1:53111/other' })).status, 400);
});

test('refresh rotates; identical replay inside the window; reuse revokes the grant', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant();
  const first = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.ok(first.refresh_token && first.refresh_token !== tokens.refresh_token);
  const replayed = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.deepEqual(replayed, first);
  await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd });
  const third = await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd });
  assert.equal(third.status, 400);
  assert.equal(((await third.json()) as any).error, 'invalid_grant');
  const after = await f.form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: cimd });
  assert.equal(after.status, 400);
  assert.equal((f.sqlite.prepare('SELECT status_reason FROM mcp_grants').get() as any).status_reason, 'refresh_reuse_detected');
});

test('concurrent refreshes yield one family without revocation', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant();
  const [a, b] = await Promise.all([1, 2].map(() => Promise.resolve(f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).then(r => r.json() as any)));
  assert.equal(a.refresh_token, b.refresh_token);
  assert.equal((f.sqlite.prepare('SELECT status FROM mcp_grants').get() as any).status, 'active');
});

test('token endpoint needs form encoding and rejects code reuse', async () => {
  const f = await fixture();
  const json = await f.call('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(json.status, 400);
  const first = await f.authorize();
  const { decided } = await f.consent(first.headers.get('location')!, ['notes:documents:read']);
  const code = new URL(decided.redirect).searchParams.get('code')!;
  const ok = await f.form({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: hostedRedirect, client_id: cimd });
  assert.equal(ok.status, 200);
  const again = await f.form({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: hostedRedirect, client_id: cimd });
  assert.equal(again.status, 400);
  assert.equal((f.sqlite.prepare('SELECT status FROM mcp_grants').get() as any).status, 'revoked');
});

test('grant-level inactivity: refresh does not count; rarely used high-risk scopes survive active use', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant(['notes:documents:read', 'notes:documents:share'], { scope: 'notes:documents:read notes:documents:share' });
  const grant = (f.sqlite.prepare('SELECT grant_id FROM mcp_grants').get() as any).grant_id;
  const t = Math.floor(Date.now() / 1000);
  // 13 days without meaningful activity, but recent refreshes: share still present after an activity mark.
  f.sqlite.prepare('UPDATE mcp_grants SET last_meaningful_activity_at=? WHERE grant_id=?').run(t - 13 * day, grant);
  const mark = await f.call('/v2/auth/mcp-activity', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, marks: [{ gid: grant, hour: t, source: 'tool' }] }) });
  assert.equal(((await mark.json()) as any).accepted, 1);
  let refreshed = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.match(refreshed.scope, /notes:documents:share/);
  // 16 days without meaningful activity: refreshes alone do not keep high-risk scopes.
  f.sqlite.prepare('UPDATE mcp_grants SET last_meaningful_activity_at=? WHERE grant_id=?').run(t - 16 * day, grant);
  refreshed = await (await f.form({ grant_type: 'refresh_token', refresh_token: refreshed.refresh_token, client_id: cimd })).json() as any;
  assert.equal(refreshed.scope, 'notes:documents:read');
  assert.equal((f.sqlite.prepare(`SELECT state FROM mcp_grant_scopes WHERE scope='notes:documents:share'`).get() as any).state, 'lapsed_idle');
  // 91 days without meaningful activity: the grant expires.
  f.sqlite.prepare('UPDATE mcp_grants SET last_meaningful_activity_at=? WHERE grant_id=?').run(t - 92 * day, grant);
  const dead = await f.form({ grant_type: 'refresh_token', refresh_token: refreshed.refresh_token, client_id: cimd });
  assert.equal(dead.status, 400);
  assert.equal((f.sqlite.prepare('SELECT status, status_reason FROM mcp_grants').get() as any).status_reason, 'idle');
});

test('activity marks are accepted only from the owning App and only for recent hours', async () => {
  const f = await fixture();
  await f.fullGrant();
  const grant = (f.sqlite.prepare('SELECT grant_id FROM mcp_grants').get() as any).grant_id;
  const t = Math.floor(Date.now() / 1000);
  const send = (credential: string, hour: number) => f.call('/v2/auth/mcp-activity', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + credential },
    body: JSON.stringify({ client_id: appId, marks: [{ gid: grant, hour, source: 'tool' }] }) });
  assert.equal((await send('wrong-credential-000000000000', t)).status, 401);
  assert.equal(((await (await send(service, t - 72 * 3600)).json()) as any).accepted, 0);
});

test('entitlement-only suspension keeps only the granted Billing status scope (restricted renewal)', async () => {
  let allowed = true;
  const f = await fixture({ access: () => allowed });
  const { tokens } = await f.fullGrant(['notes:documents:read', 'notes:billing:read']);
  allowed = false;
  const restricted = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.equal(restricted.scope, 'notes:billing:read');
  assert.equal((f.sqlite.prepare('SELECT status, status_reason FROM mcp_grants').get() as any).status_reason, 'entitlement');
  // A risk hold is not an entitlement-only suspension: nothing is issued.
  f.sqlite.prepare(`INSERT INTO risk_user_state (user_id, restriction) VALUES ('user-1','apps')`).run();
  const held = await f.form({ grant_type: 'refresh_token', refresh_token: restricted.refresh_token, client_id: cimd });
  assert.equal(held.status, 400);
});

test('manifest validation: reserved Billing names, material changes need a major version, destructive tools need sync checks', async () => {
  const f = await fixture();
  const submit = async (m: any) => (await f.call('/v2/auth/mcp-manifest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, resource: resourceUri, manifest: m }) })).json() as any;
  const reserved = await submit(manifest({ scopes: [...manifest().scopes, { name: 'notes:billing:update', data_class: 'private', text: manifest().scopes[0].text }] }));
  assert.ok(reserved.validation.errors.some((e: string) => e.startsWith('reserved_capability')));
  const material = manifest(); material.scopes[1] = { ...material.scopes[1], downstream: ['ai:generate'] };
  assert.ok((await submit(material)).validation.errors.some((e: string) => e.startsWith('material_change_requires_major')));
  const unsafe = manifest(); unsafe.tools[1] = { ...unsafe.tools[1], status_check: 'none' };
  assert.ok((await submit(unsafe)).validation.errors.some((e: string) => e.startsWith('destructive_tool_needs_sync_check')));
  const bumped = manifest(); bumped.scopes[1] = { ...bumped.scopes[1], downstream: ['ai:generate'], major: 2 };
  assert.equal((await submit(bumped)).state, 'submitted');
});

test('material scope change withholds the scope until re-consent', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant(['notes:documents:read', 'notes:documents:update'], { scope: 'notes:documents:read notes:documents:update' });
  const m = manifest(); m.scopes[1] = { ...m.scopes[1], major: 2, downstream: ['ai:generate'] };
  const submitted = await (await f.call('/v2/auth/mcp-manifest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, resource: resourceUri, manifest: m }) })).json() as any;
  await f.admin(`/admin/mcp/resources/${f.resourceId}/revisions/${submitted.revision}/decision`, { decision: 'approve' });
  const refreshed = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.equal(refreshed.scope, 'notes:documents:read');
  assert.equal((f.sqlite.prepare(`SELECT state FROM mcp_grant_scopes WHERE scope='notes:documents:update'`).get() as any).state, 'needs_reconsent');
});

test('step-up adds scopes without extending the grant; account APIs group by App and revoke', async () => {
  const f = await fixture();
  await f.fullGrant(['notes:documents:read']);
  const before = (f.sqlite.prepare('SELECT authorized_expires_at FROM mcp_grants').get() as any).authorized_expires_at;
  await f.fullGrant(['notes:documents:read', 'notes:documents:share'], { scope: 'notes:documents:read notes:documents:share' });
  const after = f.sqlite.prepare('SELECT authorized_expires_at, COUNT(*) AS n FROM mcp_grants').get() as any;
  assert.equal(after.n, 1);
  assert.equal(after.authorized_expires_at, before);
  const list = await (await f.call('/api/account/agents', { headers: { cookie: f.cookie } })).json() as any;
  assert.equal(list.groups.length, 1);
  assert.equal(list.groups[0].app.app_id, appId);
  const grant = list.groups[0].grants[0];
  assert.equal(grant.client.title, 'Example Agent');
  assert.ok(grant.high_risk_lapse_at);
  const cross = await f.call('/api/account/agents/revoke', { method: 'POST', headers: { cookie: f.cookie, origin: 'https://evil.example.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ grant_id: grant.grant_id }) });
  assert.equal(cross.status, 403);
  const revoked = await f.call('/api/account/agents/revoke', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' }, body: JSON.stringify({ grant_id: grant.grant_id }) });
  assert.equal(revoked.status, 200);
  assert.equal((f.sqlite.prepare('SELECT status FROM mcp_grants').get() as any).status, 'revoked');
});

test('user-selected duration is capped; policy tightening applies to existing grants', async () => {
  const f = await fixture();
  const first = await f.authorize();
  const { decided } = await f.consent(first.headers.get('location')!, ['notes:documents:read'], 'P30D');
  assert.ok(decided.redirect);
  const grant = f.sqlite.prepare('SELECT authorized_expires_at, consented_at FROM mcp_grants').get() as any;
  assert.equal(grant.authorized_expires_at - grant.consented_at, 30 * day);
  const policy = await (await f.call('/admin/mcp/overview', { headers: { authorization: 'Basic ' + btoa('admin:fixture-admin') } })).json() as any;
  const tightened = await f.admin('/admin/mcp/policy', { ...policy.policy, std_max: 10 * day, std_idle: 10 * day, high_max: 10 * day, high_idle: 10 * day, expected_version: policy.policy.version }, 'PUT');
  assert.equal(tightened.status, 200);
  const capped = f.sqlite.prepare('SELECT authorized_expires_at, consented_at FROM mcp_grants').get() as any;
  assert.equal(capped.authorized_expires_at - capped.consented_at, 10 * day);
  const tooLong = await f.admin('/admin/mcp/policy', { ...policy.policy, std_max: 400 * day, expected_version: policy.policy.version + 1 }, 'PUT');
  assert.equal(tooLong.status, 400);
});

test('app-config exposes the approved MCP manifest to the SDK', async () => {
  const f = await fixture();
  const configResponse = await f.call('/v2/auth/app-config', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId }) });
  const config = await configResponse.json() as any;
  assert.equal(configResponse.status, 200, JSON.stringify(config));
  assert.equal(config.mcp[0].resource, resourceUri);
  assert.deepEqual(config.mcp[0].initial_scopes, ['notes:documents:read']);
  assert.ok(config.mcp[0].scopes_supported.includes('notes:billing:read'));
  void decodeJwt;
});
