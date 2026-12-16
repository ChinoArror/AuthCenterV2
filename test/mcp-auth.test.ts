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

async function fixture(options: { access?: () => boolean; manifest?: any } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0008_app_storage_capabilities.sql', '0009_app_version.sql', '0010_billing_admin_grants.sql',
    '0013_email_delivery.sql', '0017_email_sender.sql', '0020_mcp_authorization.sql', '0021_mcp_profiles_p3.sql', '0022_mcp_reviewers.sql', '0023_mcp_known_client_codex.sql', '0024_managers_audit.sql']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  sqlite.exec('CREATE TABLE IF NOT EXISTS risk_user_state (user_id TEXT PRIMARY KEY, restriction TEXT)');
  sqlite.exec('ALTER TABLE auth_sessions ADD COLUMN mfa_verified INTEGER; ALTER TABLE auth_sessions ADD COLUMN mfa_method TEXT;');
  // Columns from migrations 0007 and 0012 that the admin users list reads.
  sqlite.exec("ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT 'standard'; ALTER TABLE users ADD COLUMN creation_source TEXT;");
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
  const env: any = { events: [] as any[],
    DB: db, PUBLIC_BASE_URL: issuer, JWT_SECRET: 'fixture-central-key', ENVIRONMENT: 'test', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'fixture-admin',
    AUTH_V2_ISSUER: issuer, AUTH_V2_SIGNING_KID: 'fixture-current', AUTH_REGISTRY_SYNC_TOKEN: 'x'.repeat(40),
    AUTH_V2_SIGNING_JWK: JSON.stringify(await exportJWK(privateKey)), AUTH_V2_RECEIPT_KEY: 'fixture-only-mail-independent-receipt-key-123',
    MCP_EVENTS_FETCH: async (url: string, init: any) => { (env as any).events.push({ url, init }); return new Response(null, { status: 204 }); },
    MCP_CIMD_FETCH: async (url: string) => documents[url] ? new Response(JSON.stringify(documents[url]), { headers: { 'cache-control': 'max-age=600' } }) : new Response('no', { status: 404 }),
    BILLING_SERVICE: { fetch: async () => Response.json({ allowed: access() }) },
  };
  const expires = new Date(Date.now() + 3600e3).toISOString();
  sqlite.prepare("INSERT INTO users(uuid, username, name, email, email_verified, password_hash) VALUES ('user-1','sample','Sample','sample@example.invalid',1,'unused')").run();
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
  const createdResponse = await admin('/admin/mcp/resources', { app_id: appId, resource_uri: resourceUri, display_name: 'Notes MCP', privacy_url: 'https://notes.example.invalid/privacy', allow_manual_tokens: true, events_url: 'https://notes.example.invalid/.well-known/mcp-auth/events' });
  const createdText = await createdResponse.text();
  if (createdResponse.status !== 200) throw new Error('create resource ' + createdResponse.status + ' ' + createdText);
  const created = JSON.parse(createdText);
  void createdText;
  const submitted = await (await call('/v2/auth/mcp-manifest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, resource: resourceUri, manifest: manifest(options.manifest) }) })).json() as any;
  assert.equal(submitted.state, 'submitted', JSON.stringify(submitted.validation));
  assert.equal((await admin(`/admin/mcp/resources/${created.resource_id}/revisions/${submitted.revision}/decision`, { decision: 'approve' })).status, 200);
  assert.equal((await admin('/admin/mcp/resources', { app_id: appId, resource_uri: resourceUri, display_name: 'Notes MCP', status: 'active' })).status, 200);

  const authorizeUrl = async (params: Record<string, string> = {}) => '/oauth/authorize?' + new URLSearchParams({
    client_id: cimd, redirect_uri: hostedRedirect, response_type: 'code', state: 'st-1', code_challenge_method: 'S256',
    code_challenge: await hash(verifier), resource: resourceUri, scope: 'notes:documents:read notes:documents:delete',
    // Most tests start after the person has picked the account in the chooser; pass account_chosen: '' to see the chooser.
    account_chosen: '1', ...params });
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
  assert.match(anonymous.headers.get('location')!, /^\/oauth\/sign-in\?continue=%2Foauth%2Fauthorize/);
  // Resource omitted: inferred from App-namespaced scopes.
  const inferred = await f.authorize({ resource: '' });
  assert.match(inferred.headers.get('location')!, /^\/oauth\/consent\?request=/);
});

test('a signed-in person picks the account first; consent names it and offers another account; the chooser cannot loop', async () => {
  const f = await fixture();
  const first = await f.authorize({ account_chosen: '' });
  assert.equal(first.status, 302);
  const chooser = new URL(first.headers.get('location')!, issuer);
  assert.equal(chooser.pathname, '/accounts/choose');
  const resume = chooser.searchParams.get('continue')!;
  assert.match(resume, /^\/oauth\/authorize\?/);
  assert.ok(new URL(resume, issuer).searchParams.get('account_chosen') === '1' && !resume.includes('prompt='));
  // Resuming after the choice goes to consent, not back to the chooser.
  const resumed = await f.call(resume, { headers: { cookie: f.cookie } });
  assert.match(resumed.headers.get('location')!, /^\/oauth\/consent\?request=/);
  const id = new URL(resumed.headers.get('location')!, issuer).searchParams.get('request')!;
  const details = await (await f.call('/oauth/consent/request/' + id, { headers: { cookie: f.cookie } })).json() as any;
  assert.equal(details.account.kind, 'user');
  assert.ok(details.account.name);
  const again = new URL(details.account.switch_url, issuer);
  assert.equal(again.pathname, '/accounts/choose');
  assert.equal(again.searchParams.get('continue'), resume);
  // prompt=none never shows the chooser.
  const silent = await f.authorize({ account_chosen: '', prompt: 'none' });
  assert.doesNotMatch(silent.headers.get('location') || '', /^\/accounts\/choose/);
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
  assert.deepEqual({ ...replayed, expires_in: 0 }, { ...first, expires_in: 0 });
  assert.ok(replayed.expires_in <= first.expires_in && replayed.expires_in >= first.expires_in - 2);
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
  const day = new Date().toISOString().slice(0, 10);
  const counts = (mode?: string) => f.call('/v2/auth/mcp-activity', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, marks: [], daily: [{ gid: grant, day, tool_calls: 2, denied_calls: 1 }], ...(mode ? { daily_mode: mode } : {}) }) });
  await counts('increment'); await counts('increment');
  assert.deepEqual({ ...(f.sqlite.prepare('SELECT tool_calls, denied_calls FROM mcp_activity_daily WHERE grant_id=? AND day=?').get(grant, day) as any) }, { tool_calls: 4, denied_calls: 2 });
  await counts();
  assert.equal((f.sqlite.prepare('SELECT tool_calls FROM mcp_activity_daily WHERE grant_id=? AND day=?').get(grant, day) as any).tool_calls, 4);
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
  // Access tokens may last 5 to 40 minutes and the refresh retry window up to 3 hours.
  let version = policy.policy.version + 1;
  const base = { ...policy.policy, std_max: 10 * day, std_idle: 10 * day, high_max: 10 * day, high_idle: 10 * day };
  const widened = await f.admin('/admin/mcp/policy', { ...base, access_ttl: 2400, replay_window: 10800, expected_version: version }, 'PUT');
  assert.equal(widened.status, 200);
  version++;
  for (const bad of [{ access_ttl: 240 }, { access_ttl: 2460 }, { replay_window: 10801 }])
    assert.equal((await f.admin('/admin/mcp/policy', { ...base, access_ttl: 2400, replay_window: 10800, ...bad, expected_version: version }, 'PUT')).status, 400);
});

test('a known client can be moved to a new metadata URL', async () => {
  const f = await fixture();
  const overview = async () => (await (await f.call('/admin/mcp/overview', { headers: { authorization: 'Basic ' + btoa('admin:fixture-admin') } })).json() as any).known_clients as any[];
  const before = (await overview()).find(k => k.client_id === cimd);
  assert.ok(before);
  const other = (await overview()).find(k => k.client_id !== cimd);
  assert.ok(other);
  const body = { vendor_name: before.vendor_name, product_name: before.product_name, client_kind: before.client_kind, official_redirect_hosts: JSON.parse(before.official_redirect_hosts_json || '[]'),
    distribution_url: before.distribution_url, documentation_url: before.documentation_url, reauth_text: {}, original_client_id: cimd, expected_version: before.version };
  assert.equal((await f.admin('/admin/mcp/known-clients', { ...body, client_id: other.client_id }, 'PUT')).status, 409);
  assert.equal((await f.admin('/admin/mcp/known-clients', { ...body, client_id: cimd, original_client_id: 'https://missing.example/client.json' }, 'PUT')).status, 404);
  const moved = 'https://moved.example/oauth/client.json';
  assert.equal((await f.admin('/admin/mcp/known-clients', { ...body, client_id: moved }, 'PUT')).status, 200);
  const after = await overview();
  assert.equal(after.some(k => k.client_id === cimd), false);
  const entry = after.find(k => k.client_id === moved);
  assert.equal(entry.product_name, before.product_name);
  assert.equal(entry.version, before.version + 1);
  assert.ok(f.sqlite.prepare("SELECT 1 FROM mcp_audit WHERE event='known_client_renamed'").get() || f.sqlite.prepare("SELECT 1 FROM auth_audit_logs WHERE event LIKE '%known_client_renamed%'").get());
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

const basicApp = 'Basic ' + btoa(appId + ':' + service);
const tinyPng = (() => {
  // 16x16 PNG header bytes are enough for validation (signature + IHDR with dimensions).
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8, 6, 0, 0, 0]);
  return 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
})();

test('P3: token exchange issues capability-limited delegated tokens that Billing introspection accepts', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant(['notes:documents:read', 'notes:billing:read']);
  const exchange = (extra: Record<string, string> = {}, auth = basicApp) => f.call('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: auth },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: tokens.access_token,
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', audience: appId, scope: 'billing:read', ...extra }) });
  assert.equal((await exchange({}, 'Basic ' + btoa(appId + ':wrong-credential-0000000000000'))).status, 401);
  assert.equal((await exchange({ scope: 'ai:generate' })).status, 400);   // not consented (no scope declares it)
  const ok = await (await exchange()).json() as any;
  assert.equal(ok.issued_token_type, 'urn:ietf:params:oauth:token-type:access_token');
  assert.equal(ok.scope, 'app:delegated billing:read');
  assert.ok(ok.expires_in <= 300);
  const claims = decodeJwt(ok.access_token) as any;
  assert.equal(claims.aud, appId); assert.equal(claims.client_id, appId); assert.equal(claims.act.sub, 'client:' + cimd);
  const introspect = (scope?: string) => f.call('/v2/auth/introspect', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service,
    authorization: 'Bearer ' + ok.access_token }, body: JSON.stringify({ client_id: appId, ...(scope ? { required_scope: scope } : {}) }) });
  const billing = await introspect('billing:read');
  assert.equal(billing.status, 200);
  assert.equal(((await billing.json()) as any).client_id, appId);
  assert.equal((await introspect()).status, 403);                // identity-only refused
  assert.equal((await introspect('ai:generate')).status, 403);   // not in the token
  // Revocation stops delegated use immediately.
  const grant = (f.sqlite.prepare('SELECT grant_id FROM mcp_grants').get() as any).grant_id;
  await f.admin('/admin/mcp/grants/revoke', { grant_id: grant });
  assert.equal((await introspect('billing:read')).status, 401);
  assert.equal((await exchange()).status, 400);
  // The revocation event was queued for the SubApp and is delivered signed.
  const { deliverRevocationEvents } = await import('../src/v2/mcp/extras');
  await deliverRevocationEvents(f.env);
  const sent = f.env.events.at(-1);
  assert.equal(sent.url, 'https://notes.example.invalid/.well-known/mcp-auth/events');
  assert.match(sent.init.headers['x-mcp-auth-signature'], /^sha256=/);
  assert.equal(JSON.parse(sent.init.body).event, 'grant_revoked');
});

test('P3: RFC 7662 introspection for the owning App only; MCP tokens are never accepted by agents for exchange', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant(['notes:documents:read']);
  const post = (data: Record<string, string>, auth = basicApp) => f.call('/oauth/introspect', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: auth }, body: new URLSearchParams(data) });
  const active = await (await post({ token: tokens.access_token })).json() as any;
  assert.equal(active.active, true);
  assert.equal(active.scope, 'notes:documents:read');
  assert.equal(active.scope_states['notes:documents:read'].state, 'active');
  assert.equal(active.email, undefined);
  const status = await (await post({ token_type_hint: 'grant_status', gid: active.gid })).json() as any;
  assert.equal(status.active, true);
  assert.equal((await post({ token: tokens.access_token }, 'Basic ' + btoa('other:x'.padEnd(30, 'x')))).status, 401);
  const agent = await f.form({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: tokens.access_token, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', client_id: cimd });
  assert.equal(agent.status, 401);
});

test('P3: personal MCP tokens need 2-step verification, are scoped and work at introspection', async () => {
  const f = await fixture();
  const create = () => f.call('/api/account/agents/tokens', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ resource_id: f.resourceId, label: 'CI agent', scopes: ['notes:documents:read'], expires_in_days: 30 }) });
  assert.equal((await create()).status, 403);
  f.sqlite.prepare("UPDATE auth_sessions SET mfa_verified=1, mfa_method='totp' WHERE id='device-1'").run();
  const created = await (await create()).json() as any;
  assert.match(created.token, /^mcp_pat_/);
  const tooLong = await f.call('/api/account/agents/tokens', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ resource_id: f.resourceId, label: 'Too long', scopes: ['notes:documents:read'], expires_in_days: 120 }) });
  assert.equal(tooLong.status, 400);
  const info = await (await f.call('/oauth/introspect', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicApp }, body: new URLSearchParams({ token: created.token }) })).json() as any;
  assert.equal(info.active, true);
  assert.equal(info.token_use, 'personal');
  assert.equal(info.scope, 'notes:documents:read');
  assert.ok(f.sqlite.prepare("SELECT 1 FROM mcp_activity_marks WHERE source='manual_token'").get());
  const list = await (await f.call('/api/account/agents', { headers: { cookie: f.cookie } })).json() as any;
  assert.equal(list.groups[0].grants[0].kind, 'manual');
});

test('P3: restricted dynamic client registration', async () => {
  const f = await fixture();
  const reg = (body: object) => f.call('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await reg({ client_name: 'X', redirect_uris: ['https://x.example.invalid/cb'], token_endpoint_auth_method: 'client_secret_basic' })).status, 400);
  assert.equal((await reg({ client_name: 'X', application_type: 'web', redirect_uris: ['http://127.0.0.1/cb'] })).status, 400);
  const ok = await reg({ client_name: 'Example DCR Agent', application_type: 'native', redirect_uris: ['http://127.0.0.1/callback'] });
  assert.equal(ok.status, 201);
  const body = await ok.json() as any;
  assert.match(body.client_id, /^dcr_/);
  const auth = await f.authorize({ client_id: body.client_id, redirect_uri: 'http://127.0.0.1:41000/callback' });
  const id = new URL(auth.headers.get('location')!, issuer).searchParams.get('request')!;
  const details = await (await f.call('/oauth/consent/request/' + id, { headers: { cookie: f.cookie } })).json() as any;
  assert.equal(details.client.tier, 'unverified');
  assert.equal(details.client.source_notice, true);
  assert.equal(details.scopes.find((s: any) => s.name === 'notes:documents:share')?.available ?? false, false);
});

test('account-wide security events revoke MCP grants', async () => {
  const f = await fixture();
  await f.fullGrant();
  const { revokeUserMcpGrants } = await import('../src/v2/mcp/extras');
  assert.equal(await revokeUserMcpGrants(f.env, 'user-1', 'password_reset'), 1);
  assert.equal((f.sqlite.prepare('SELECT status, status_reason FROM mcp_grants').get() as any).status_reason, 'password_reset');
});

test('app profiles and client icons: PNG only, public icon URLs, consent shows profile links; privacy policy required for resources', async () => {
  const f = await fixture();
  assert.equal((await f.admin('/admin/mcp/app-profiles/' + appId, { icon_png: 'data:image/png;base64,' + btoa('not a png'), homepage_url: 'https://notes.example.invalid' }, 'PUT')).status, 400);
  const saved = await (await f.admin('/admin/mcp/app-profiles/' + appId, { icon_png: tinyPng, homepage_url: 'https://notes.example.invalid', privacy_url: 'https://notes.example.invalid/privacy', terms_url: 'https://notes.example.invalid/terms' }, 'PUT')).json() as any;
  assert.match(saved.icon_url, /\/api\/public\/app-icon\/notes\?v=/);
  const icon = await f.call('/api/public/app-icon/' + appId);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.equal((await f.admin('/admin/mcp/known-clients/icon', { client_id: cimd, icon_png: tinyPng }, 'PUT')).status, 200);
  const first = await f.authorize();
  const id = new URL(first.headers.get('location')!, issuer).searchParams.get('request')!;
  const details = await (await f.call('/oauth/consent/request/' + id, { headers: { cookie: f.cookie } })).json() as any;
  assert.equal(details.app.terms_url, 'https://notes.example.invalid/terms');
  assert.match(details.app.icon_url, /app-icon/);
  assert.match(details.client.icon_url, /^\/api\/public\/client-icon\//);
  f.sqlite.prepare("INSERT INTO apps(app_id,app_name,callback_url,secret_key,app_version) VALUES ('second','Second','https://second.example.invalid/cb','','v2')").run();
  const missing = await f.admin('/admin/mcp/resources', { app_id: 'second', resource_uri: 'https://second.example.invalid/mcp', display_name: 'Second' });
  assert.equal(((await missing.json()) as any).code, 'privacy_policy_required');
});

test('SubApp connections API lists the signed-in person\'s agents for this App with icon and endpoints', async () => {
  const f = await fixture();
  await f.fullGrant(['notes:documents:read']);
  await f.admin('/admin/mcp/known-clients/icon', { client_id: cimd, icon_png: tinyPng }, 'PUT');
  const callback = 'https://notes.example.invalid/cb';
  f.sqlite.prepare('INSERT INTO auth_v2_callbacks(app_id,redirect_uri) VALUES (?,?)').run(appId, callback);
  const v = 'b'.repeat(64);
  const auth = await f.call('/v2/auth/authorize?' + new URLSearchParams({ client_id: appId, response_type: 'code', state: 'st', redirect_uri: callback,
    code_challenge_method: 'S256', code_challenge: await hash(v) }), { headers: { cookie: f.cookie } });
  const code = new URL(auth.headers.get('location')!).searchParams.get('code')!;
  const svc = { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service };
  const bff = await (await f.call('/v2/auth/token', { method: 'POST', headers: svc, body: JSON.stringify({ client_id: appId, grant_type: 'authorization_code', code, code_verifier: v, redirect_uri: callback }) })).json() as any;
  const list = await (await f.call('/v2/auth/mcp-connections', { method: 'POST', headers: { ...svc, authorization: 'Bearer ' + bff.access_token }, body: JSON.stringify({ client_id: appId }) })).json() as any;
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].client.name, 'Example Agent');
  assert.match(list.items[0].client.icon_url, /^https:\/\/accounts\.example\.invalid\/api\/public\/client-icon\//);
  assert.deepEqual(list.items[0].client.redirect_hosts, ['client.example.invalid']);
  assert.equal(list.items[0].resource, resourceUri);
  assert.equal((await f.call('/v2/auth/mcp-connections', { method: 'POST', headers: svc, body: JSON.stringify({ client_id: appId }) })).status, 401);
});

test('audit IP addresses are truncated to a network', async () => {
  const { truncateIp } = await import('../src/auditIp');
  assert.equal(truncateIp('203.0.113.42'), '203.0.113.x');
  assert.equal(truncateIp('2001:db8:85a3::8a2e:370:7334'), '2001:db8:85a3::/48');
  assert.equal(truncateIp('::ffff:198.51.100.7'), '198.51.100.x');
  assert.equal(truncateIp('not-an-ip'), null);
});

test('managers: console access with a delegation, no deletion or policy changes, revocation and expiry end access', async () => {
  const f = await fixture();
  const asUser = (path: string, init: RequestInit = {}) => f.call(path, { ...init, headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json', ...(init.headers as any ?? {}) } });
  assert.equal((await asUser('/admin/access')).status, 401);             // an ordinary user has no console access
  const t = Math.floor(Date.now() / 1000);
  f.sqlite.prepare('INSERT INTO admin_delegations (user_id, granted_by, granted_at, expires_at) VALUES (?,?,?,?)').run('user-1', 'admin', t, t + 7 * day);
  const access = await (await asUser('/admin/access')).json() as any;
  assert.equal(access.scope, 'manager');
  assert.ok(access.manager_until > t);
  const users = await (await asUser('/admin/users')).json() as any[];
  assert.ok(users.find(u => u.uuid === 'user-1').manager_until > t);
  // Refused for managers, whatever the interface shows.
  for (const [method, path, body] of [['DELETE', '/admin/users/user-1'], ['PUT', '/admin/mcp/policy', '{}'], ['POST', '/admin/managers', '{"user_id":"user-1","days":7}'],
      ['POST', '/admin/register-codes/bulk-action', '{"codes":["X"],"action":"delete"}'], ['PUT', '/admin/mcp/known-clients', '{}']] as Array<[string, string, string?]>) {
    const res = await asUser(path, { method, body });
    assert.equal(res.status, 403, method + ' ' + path);
    assert.equal(((await res.json()) as any).code, 'manager_not_allowed');
  }
  assert.ok(f.sqlite.prepare("SELECT 1 FROM auth_audit_logs WHERE event_type='manager_action_refused'").get());
  // The manager's token still says role 'user' (SubApps never see administrator rights).
  assert.notEqual(((await (await f.admin('/admin/access', undefined, 'GET')).json()) as any).scope, 'manager');
  // Revocation and expiry end access at once.
  f.sqlite.prepare('UPDATE admin_delegations SET revoked_at=? WHERE user_id=?').run(t, 'user-1');
  assert.equal((await asUser('/admin/access')).status, 401);
  f.sqlite.prepare('UPDATE admin_delegations SET revoked_at=NULL, expires_at=? WHERE user_id=?').run(t - 1, 'user-1');
  assert.equal((await asUser('/admin/access')).status, 401);
  // Granting needs an administrator session that has just verified it's the administrator (Basic auth has no session).
  const grant = await f.admin('/admin/managers', { user_id: 'user-1', days: 7 });
  assert.equal(grant.status, 403);
  assert.equal(((await grant.json()) as any).code, 'reauth_required');
  assert.equal((await f.admin('/admin/managers', { user_id: 'user-1', days: 45 })).status, 400);
});

test('system audit filters by person, outcome and IP and pages by time', async () => {
  const f = await fixture();
  const insert = f.sqlite.prepare('INSERT INTO auth_audit_logs (id, user_id, event_type, ip_hash, ip_prefix, success, detail, created_at) VALUES (?,?,?,?,?,?,?,?)');
  insert.run('a1', 'user-1', 'login_success', 'h1', '203.0.113.x', 1, '{}', '2026-12-01T10:00:00.000Z');
  insert.run('a2', 'user-1', 'login_failed', 'h2', '198.51.100.x', 0, '{}', '2026-12-02T10:00:00.000Z');
  insert.run('a3', 'admin', 'admin_disable_user', null, null, 1, '{"target_user":"user-1"}', '2026-12-03T10:00:00.000Z');
  const get = async (query: string) => (await (await f.admin('/admin/audit?' + query, undefined, 'GET')).json()) as any;
  assert.deepEqual((await get('user=sample')).items.map((r: any) => r.id).sort(), ['a1', 'a2', 'a3']);   // by and about the person
  assert.deepEqual((await get('user=sample&outcome=failure')).items.map((r: any) => r.id), ['a2']);
  assert.deepEqual((await get('ip=203.0.113')).items.map((r: any) => r.id), ['a1']);
  assert.deepEqual((await get('from=2026-12-02&to=2026-12-02')).items.map((r: any) => r.id), ['a2']);
  assert.ok((await get('')).events.includes('login_failed'));
});

test('consent re-reads the sign-in level: 2-step verification completed mid-request unlocks 2-step permissions', async () => {
  const f = await fixture();
  const first = await f.authorize({ scope: 'notes:documents:read notes:documents:delete' });
  const id = new URL(first.headers.get('location')!, issuer).searchParams.get('request')!;
  const details = async () => (await f.call('/oauth/consent/request/' + id, { headers: { cookie: f.cookie } })).json() as Promise<any>;
  const before = await details();
  assert.equal(before.two_step.verified, false);
  assert.equal(before.scopes.find((s: any) => s.name === 'notes:documents:delete').unavailable_reason, 'requires_two_step_verification');
  // The person verifies in the small window: the session becomes 2-step verified.
  f.sqlite.prepare("UPDATE auth_sessions SET mfa_verified=1, mfa_method='totp' WHERE id='device-1'").run();
  const after = await details();
  assert.equal(after.two_step.verified, true);
  assert.equal(after.scopes.find((s: any) => s.name === 'notes:documents:delete').available, true);
  const decided = await (await f.call('/oauth/consent', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: id, decision: 'allow', scopes: ['notes:documents:read', 'notes:documents:delete'], duration: 'default' }) })).json() as any;
  const tokens = await (await f.form({ grant_type: 'authorization_code', code: new URL(decided.redirect).searchParams.get('code')!, code_verifier: verifier, redirect_uri: hostedRedirect, client_id: cimd })).json() as any;
  assert.deepEqual(String(tokens.scope).split(' ').sort(), ['notes:documents:delete', 'notes:documents:read']);
  assert.equal(decodeJwt(tokens.access_token).acr, 'aal2');
});

test('identity scopes: reserved names, independent opt-in, no implied email', async () => {
  const { validateManifest } = await import('../src/v2/mcp/policy');
  const ctx = { appId, resource: resourceUri, downstream: new Set(['billing:read']), previous: null };
  const ok = validateManifest(manifest({ identity_tools: ['profile', 'email'] }), ctx);
  assert.deepEqual(ok.errors, []);
  const profile = ok.manifest!.scopes.find(s => s.name === 'notes:profile:read')!;
  const email = ok.manifest!.scopes.find(s => s.name === 'notes:email:read')!;
  assert.ok(profile.reserved && email.reserved);
  assert.deepEqual(profile.implies, []);
  assert.deepEqual(email.implies, []);
  assert.equal(validateManifest(manifest({ identity_tools: ['profile'] }), ctx).manifest!.scopes.some(s => s.name === 'notes:email:read'), false);
  assert.ok(validateManifest(manifest({ identity_tools: ['phone'] }), ctx).errors.includes('invalid_identity_tools'));
  const declared = manifest(); declared.scopes.push({ name: 'notes:profile:read', major: 1, data_class: 'private', text: declared.scopes[0].text });
  assert.ok(validateManifest(declared, ctx).errors.includes('reserved_capability:notes:profile:read'));
  // The authorization server no longer advertises bare profile or email scopes.
  const f = await fixture();
  const meta = await (await f.call('/.well-known/oauth-authorization-server')).json() as any;
  assert.deepEqual(meta.scopes_supported, ['offline_access']);
});

test('identity scopes: explicit consent, independent enforcement, current values, removal and revocation', async () => {
  const f = await fixture({ manifest: { identity_tools: ['profile', 'email'] } });
  const introspect = async (token: string) => (await f.call('/oauth/introspect', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicApp }, body: new URLSearchParams({ token }) })).json() as any;
  // Offered in the Account information group, never preselected, even when not requested.
  const { details, tokens } = await f.fullGrant(['notes:documents:read', 'notes:profile:read'], { scope: 'notes:documents:read' });
  const account = details.scopes.filter((s: any) => s.group === 'account').map((s: any) => [s.name, s.default_selected, s.available]);
  assert.deepEqual(account.sort(), [['notes:email:read', false, true], ['notes:profile:read', false, true]]);
  assert.deepEqual(String(decodeJwt(tokens.access_token).scope).split(' ').sort(), ['notes:documents:read', 'notes:profile:read']);
  const first = await introspect(tokens.access_token);
  assert.deepEqual(first.profile, { account_id: 'user-1', username: 'sample', name: 'Sample', avatar_url: null });
  assert.equal(first.email, undefined);
  // Current values: a profile change is visible on the next call; nothing is copied into the token.
  f.sqlite.prepare("UPDATE users SET name='Sample Renamed' WHERE uuid='user-1'").run();
  assert.equal((await introspect(tokens.access_token)).profile.name, 'Sample Renamed');
  assert.equal(decodeJwt(tokens.access_token).name, undefined);
  // Renewal keeps exactly the granted scopes.
  const renewed = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.deepEqual(String(renewed.scope).split(' ').sort(), ['notes:documents:read', 'notes:profile:read']);
  // Removing the profile permission takes effect immediately, before the access token expires.
  const gid = String(decodeJwt(renewed.access_token).gid);
  const reduce = await f.call('/api/account/agents/reduce', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' }, body: JSON.stringify({ grant_id: gid, remove: ['notes:profile:read'] }) });
  assert.equal(reduce.status, 200);
  const reduced = await introspect(renewed.access_token);
  assert.equal(reduced.active, true);
  assert.equal(reduced.profile, undefined);
  // Email needs its own consent: a step-up that selects only email adds email and nothing else.
  const step = await f.fullGrant(['notes:email:read'], { scope: 'notes:email:read', prompt: 'consent' });
  const both = await introspect(step.tokens.access_token);
  assert.deepEqual({ email: both.email, verified: both.email_verified }, { email: 'sample@example.invalid', verified: true });
  assert.equal(both.profile, undefined);
  // Revocation ends both at once.
  await f.call('/api/account/agents/revoke', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' }, body: JSON.stringify({ grant_id: gid }) });
  assert.equal((await introspect(step.tokens.access_token)).active, false);
});

test('identity scopes: existing grants are never expanded when an App opts in later; personal tokens can carry them', async () => {
  const f = await fixture();
  const { tokens } = await f.fullGrant(['notes:documents:read']);
  const submitted = await (await f.call('/v2/auth/mcp-manifest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + service },
    body: JSON.stringify({ client_id: appId, resource: resourceUri, manifest: manifest({ identity_tools: ['profile', 'email'] }) }) })).json() as any;
  assert.deepEqual(submitted.diff.added.sort(), ['notes:email:read', 'notes:profile:read']);
  assert.equal((await f.admin(`/admin/mcp/resources/${f.resourceId}/revisions/${submitted.revision}/decision`, { decision: 'approve' })).status, 200);
  const renewed = await (await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).json() as any;
  assert.equal(renewed.scope, 'notes:documents:read');
  f.sqlite.prepare("UPDATE auth_sessions SET mfa_verified=1, mfa_method='totp' WHERE id='device-1'").run();
  const created = await (await f.call('/api/account/agents/tokens', { method: 'POST', headers: { cookie: f.cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ resource_id: f.resourceId, label: 'Profile only', scopes: ['notes:profile:read'], expires_in_days: 7 }) })).json() as any;
  const info = await (await f.call('/oauth/introspect', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicApp }, body: new URLSearchParams({ token: created.token }) })).json() as any;
  assert.equal(info.profile.account_id, 'user-1');
  assert.equal(info.email, undefined);
});

test('identity scopes: a reviewer test identity sees only its own profile and never an email permission', async () => {
  const f = await fixture({ manifest: { identity_tools: ['profile', 'email'] } });
  const expires = new Date(Date.now() + 3 * day * 1000).toISOString();
  const secretHash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('test-auth:reviewer-secret-0002'))).toString('hex');
  f.sqlite.prepare(`INSERT INTO test_identities (id,name,display_name,role,status,allowed_subapps,data_scope,expires_at,created_by,mcp_enabled) VALUES ('ti-2','reviewer2','Reviewer Two','user','active',?, 'public_read', ?, 'admin', 1)`)
    .run(JSON.stringify([appId]), expires);
  f.sqlite.prepare(`INSERT INTO test_identity_secrets (id,test_identity_id,secret_hash,secret_prefix,status) VALUES ('s-2','ti-2',?,'rev','active')`).run(secretHash);
  const start = await f.authorize({ scope: 'notes:documents:read' }, '');
  const resume = new URL(start.headers.get('location')!, issuer).searchParams.get('continue')!;
  const ok = await f.call('/oauth/sign-in/reviewer', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: issuer },
    body: new URLSearchParams({ name: 'reviewer2', secret: 'reviewer-secret-0002', continue: resume }) });
  const cookie = ok.headers.get('set-cookie')!.split(';')[0];
  const id = new URL((await f.call(resume, { headers: { cookie } })).headers.get('location')!, issuer).searchParams.get('request')!;
  const details = await (await f.call('/oauth/consent/request/' + id, { headers: { cookie } })).json() as any;
  assert.equal(details.scopes.find((s: any) => s.name === 'notes:profile:read').available, true);
  assert.equal(details.scopes.find((s: any) => s.name === 'notes:email:read').available, false);
  const refused = await f.call('/oauth/consent', { method: 'POST', headers: { cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: id, decision: 'allow', scopes: ['notes:documents:read', 'notes:email:read'], duration: 'default' }) });
  const decision = await refused.json() as any;
  const dropped = await (await f.form({ grant_type: 'authorization_code', code: new URL(decision.redirect).searchParams.get('code')!, code_verifier: verifier, redirect_uri: hostedRedirect, client_id: cimd })).json() as any;
  assert.equal(dropped.scope, 'notes:documents:read');
  // Email was silently dropped (not offered to test identities); ask again with forced consent to add the profile permission.
  assert.ok(decision.redirect);
  const again = await f.authorize({ scope: 'notes:documents:read', prompt: 'consent' }, cookie);
  const id2 = new URL(again.headers.get('location')!, issuer).searchParams.get('request')!;
  const decided = await (await f.call('/oauth/consent', { method: 'POST', headers: { cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: id2, decision: 'allow', scopes: ['notes:documents:read', 'notes:profile:read'], duration: 'default' }) })).json() as any;
  const tokens = await (await f.form({ grant_type: 'authorization_code', code: new URL(decided.redirect).searchParams.get('code')!, code_verifier: verifier, redirect_uri: hostedRedirect, client_id: cimd })).json() as any;
  const info = await (await f.call('/oauth/introspect', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicApp }, body: new URLSearchParams({ token: tokens.access_token }) })).json() as any;
  assert.deepEqual(info.profile, { account_id: 'ti-2', username: 'reviewer2', name: 'Reviewer Two', avatar_url: null });
  assert.equal(info.email, undefined);
});

test('reviewer test identities: enabled per identity, permitted Apps only, scopes by data scope, lifetime capped', async () => {
  const f = await fixture();
  const expires = new Date(Date.now() + 3 * day * 1000).toISOString();
  const secretHash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('test-auth:reviewer-secret-0001'))).toString('hex');
  f.sqlite.prepare(`INSERT INTO test_identities (id,name,display_name,role,status,allowed_subapps,data_scope,expires_at,created_by,mcp_enabled) VALUES ('ti-1','reviewer','Reviewer','user','active',?, 'public_read', ?, 'admin', 0)`)
    .run(JSON.stringify([appId]), expires);
  f.sqlite.prepare(`INSERT INTO test_identity_secrets (id,test_identity_id,secret_hash,secret_prefix,status) VALUES ('s-1','ti-1',?,'rev','active')`).run(secretHash);
  const start = await f.authorize({}, '');
  const signIn = start.headers.get('location')!;
  const resume = new URL(signIn, issuer).searchParams.get('continue')!;
  const login = (secret = 'reviewer-secret-0001') => f.call('/oauth/sign-in/reviewer', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: issuer },
    body: new URLSearchParams({ name: 'reviewer', secret, continue: resume }) });
  assert.equal((await login()).status, 200);            // not enabled for MCP: form shown again with an error
  f.sqlite.prepare("UPDATE test_identities SET mcp_enabled=1 WHERE id='ti-1'").run();
  assert.equal((await login('wrong')).status, 200);
  const ok = await login();
  assert.equal(ok.status, 303);
  const cookie = ok.headers.get('set-cookie')!.split(';')[0];
  const consentRedirect = await f.call(resume, { headers: { cookie } });
  const id = new URL(consentRedirect.headers.get('location')!, issuer).searchParams.get('request')!;
  const details = await (await f.call('/oauth/consent/request/' + id, { headers: { cookie } })).json() as any;
  assert.equal(details.reviewer.name, 'Reviewer');
  // public_read covers private reads in the existing expansion, but no writes or deletes.
  assert.equal(details.scopes.find((s: any) => s.name === 'notes:documents:read').available, true);
  assert.equal(details.scopes.find((s: any) => s.name === 'notes:documents:delete')?.available ?? false, false);
  const decided = await (await f.call('/oauth/consent', { method: 'POST', headers: { cookie, origin: issuer, 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: id, decision: 'allow', scopes: ['notes:documents:read'], duration: 'P365D' }) })).json() as any;
  const grant = f.sqlite.prepare("SELECT identity_kind, authorized_expires_at FROM mcp_grants WHERE user_id='ti-1'").get() as any;
  assert.equal(grant.identity_kind, 'test');
  assert.ok(grant.authorized_expires_at <= Math.floor(Date.parse(expires) / 1000));
  const tokens = await (await f.form({ grant_type: 'authorization_code', code: new URL(decided.redirect).searchParams.get('code')!, code_verifier: verifier, redirect_uri: hostedRedirect, client_id: cimd })).json() as any;
  assert.equal(decodeJwt(tokens.access_token).sub, 'ti-1');
  // Disabling MCP for the identity ends its grants.
  await f.admin('/admin/mcp/test-identities/ti-1', { mcp_enabled: false });
  assert.equal((await f.form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cimd })).status, 400);
});
