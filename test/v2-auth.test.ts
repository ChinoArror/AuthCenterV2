import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import worker from '../src/index';
import { generateJWT } from '../src/auth';

const issuer = 'https://accounts.example.invalid';
const callback = 'https://billing.example.invalid/auth/callback';
const client = 'billing';
const service = 'fixture-billing-service-credential';
const verifier = 'f'.repeat(64);
const hash = async (v: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))).toString('base64url');

async function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0009_app_version.sql', '0010_billing_admin_grants.sql', '0013_email_delivery.sql', '0017_email_sender.sql', '0024_managers_audit.sql']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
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
  const env = {
    DB: db, PUBLIC_BASE_URL: issuer, JWT_SECRET: 'fixture-central-key',
    AUTH_V2_ISSUER: issuer, AUTH_V2_SIGNING_KID: 'fixture-current',
    AUTH_V2_SIGNING_JWK: JSON.stringify(await exportJWK(privateKey)), AUTH_V2_RECEIPT_KEY: 'fixture-only-mail-independent-receipt-key-123',
  };
  const expires = new Date(Date.now() + 3600e3).toISOString();
  sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash) VALUES ('user-1','sample','Sample','unused')").run();
  sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at) VALUES ('device-1','user-1','placeholder',?,?)").run(new Date().toISOString(), expires);
  sqlite.prepare("INSERT INTO user_sessions(session_id,uuid,username,expires_at) VALUES ('device-1','user-1','sample',?)").run(expires);
  sqlite.prepare("INSERT INTO apps(app_id,app_name,callback_url,secret_key) VALUES ('billing','Billing',?,'legacy-key')").run(callback);
  sqlite.prepare("INSERT INTO auth_v2_clients(app_id,service_hash,access_mode) VALUES ('billing',?,'system')").run(await hash(service));
  sqlite.prepare('INSERT INTO auth_v2_callbacks(app_id,redirect_uri) VALUES (?,?)').run(client, callback);
  const cookie = 'sso_session=' + await generateJWT({ uuid: 'user-1', sub: 'user-1', session_id: 'device-1', session_kind: 'durable' }, env.JWT_SECRET, 1);
  const call = (path: string, init?: RequestInit) => worker.fetch(new Request(issuer + path, init), env as any);
  const authorize = async (redirect = callback, cookieValue = cookie) => call('/v2/auth/authorize?' + new URLSearchParams({
    client_id: client, response_type: 'code', state: 'fixture-state', redirect_uri: redirect,
    code_challenge_method: 'S256', code_challenge: await hash(verifier),
  }), { headers: { cookie: cookieValue } });
  const post = (path: string, data: object, credential = service, access?: string) => call('/v2/auth/' + path, {
    method: 'POST', body: JSON.stringify({ client_id: client, ...data }),
    headers: { 'content-type': 'application/json', 'x-aryuki-service-authorization': 'Bearer ' + credential, ...(access ? { authorization: 'Bearer ' + access } : {}) },
  });
  const code = async () => {
    const response = await authorize();
    assert.equal(response.status, 302);
    const next = new URL(response.headers.get('location')!);
    assert.equal(next.origin + next.pathname, callback);
    assert.equal(next.searchParams.get('state'), 'fixture-state');
    assert.equal(next.searchParams.has('token'), false);
    return next.searchParams.get('code')!;
  };
  const exchange = (code: string, proof = verifier, credential = service) => post('token', { grant_type: 'authorization_code', redirect_uri: callback, code, code_verifier: proof }, credential);
  return { sqlite, call, authorize, code, exchange, post };
}

test('V2 authorization uses exact callbacks, PKCE and caller binding, and issues a verifiable token once', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.authorize(callback + '?unexpected=1')).status, 400);
    const login = await f.authorize(callback, '');
    assert.equal(login.headers.get('location'), '/login');
    assert.match(login.headers.get('set-cookie') ?? '', /__Host-aryuki_authorize=/);
    const code = await f.code();
    assert.equal((await f.exchange(code, verifier, 'wrong')).status, 401);
    assert.equal((await f.exchange(code, 'e'.repeat(64))).status, 400);
    const results = await Promise.all([f.exchange(code), f.exchange(code)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    const grant = await results.find(r => r.ok)!.json() as any;
    const jwks = await (await f.call('/.well-known/jwks.json')).json() as any;
    assert.equal(jwks.keys[0].d, undefined);
    const { payload } = await jwtVerify(grant.access_token, createLocalJWKSet(jwks), { issuer, audience: client, algorithms: ['ES256'] });
    assert.equal(payload.sub, 'user-1');
    assert.equal(payload.client_id, client);
    assert.equal(payload.scope, 'app:session');
    // Like the legacy JWT, the token carries the person's profile; SubApps key users by uuid (= sub).
    assert.equal(payload.uuid, 'user-1');
    for (const claim of ['username', 'name', 'email', 'email_verified', 'avatar_url']) assert.ok(claim in payload, 'missing claim ' + claim);
  } finally { f.sqlite.close(); }
});

test('refresh retries are idempotent and central revocation invalidates app access', async () => {
  const f = await fixture();
  try {
    const start = await (await f.exchange(await f.code())).json() as any;
    const refresh = (id: string) => f.post('token', { grant_type: 'refresh_token', refresh_token: start.refresh_token, refresh_request_id: id });
    const rotated = await Promise.all([refresh('fixture-attempt-1'), refresh('fixture-attempt-1')]);
    assert.ok(rotated.every(r => r.status === 200));
    const [next, duplicate] = await Promise.all(rotated.map(r => r.json() as Promise<any>));
    assert.deepEqual(next, duplicate);
    assert.notEqual(next.refresh_token, start.refresh_token);
    assert.equal((await f.post('introspect', {}, service, next.access_token)).status, 200);
    assert.equal((await refresh('different-attempt-2')).status, 400);
    assert.equal((await f.post('introspect', {}, service, next.access_token)).status, 401);

    const second = await (await f.exchange(await f.code())).json() as any;
    f.sqlite.exec("UPDATE users SET status = 'paused'");
    assert.equal((await f.post('introspect', {}, service, second.access_token)).status, 401);
    f.sqlite.exec("UPDATE users SET status = 'active'");
    assert.equal((await f.post('revoke', { scope: 'app' }, service, second.access_token)).status, 204);
    assert.equal((await f.post('introspect', {}, service, second.access_token)).status, 401);
  } finally { f.sqlite.close(); }
});

test('legacy logout confirms on GET and redirects on same-origin POST to an allowed target', async () => {
  const f = await fixture();
  try {
    const logout = (target: string) => f.call('/logout?' + new URLSearchParams({ redirect: target }));
    for (const target of ['/login', callback + '?signed_out=1']) {
      const confirmation = await logout(target);
      assert.equal(confirmation.status, 200);
      assert.match(await confirmation.text(), /method="post"/);
      const result = await f.call('/api/logout?' + new URLSearchParams({ redirect: target }), {
        method: 'POST', headers: { origin: issuer },
      });
      assert.equal(result.status, 303);
      assert.equal(result.headers.get('location'), target);
    }
    for (const path of ['//foreign.example.invalid/', '/\\foreign.example.invalid/', 'https://foreign.example.invalid/']) {
      assert.equal((await logout(path)).status, 400);
    }
  } finally { f.sqlite.close(); }
});

test('meter:report is granted only to V2 Apps whose applied registry declares a business meter', async () => {
  const f = await fixture();
  try {
    const grant = await (await f.exchange(await f.code())).json() as any;
    const ask = () => f.post('introspect', { required_scope: 'meter:report' }, service, grant.access_token);
    assert.equal((await ask()).status, 403, 'legacy App is refused');
    f.sqlite.exec("UPDATE apps SET app_version='v2' WHERE app_id='billing'");
    f.sqlite.prepare("INSERT INTO app_version_commands(app_id,operation_id,action,revision,config_json,actor,state) VALUES ('billing','op-1','convert',1,?,'owner','applied')")
      .run(JSON.stringify({ resource_meters: ['storage'] }));
    assert.equal((await ask()).status, 403, 'storage-only registry is refused');
    f.sqlite.prepare("UPDATE app_version_commands SET config_json=? WHERE app_id='billing'").run(JSON.stringify({ resource_meters: ['items'] }));
    const allowed = await ask();
    assert.equal(allowed.status, 200);
    const body = await allowed.json() as any;
    assert.equal(body.sub, 'user-1');
    assert.equal(body.client_id, 'billing');
    f.sqlite.exec("UPDATE app_version_commands SET state='pending'");
    assert.equal((await ask()).status, 403, 'pending registry is refused');
  } finally { f.sqlite.close(); }
});

test('register code redemption after signup is retired unless the compatibility flag is set', async () => {
  const f = await fixture();
  try {
    const result = await f.call('/api/account/register-code/apply', { method: 'POST', headers: { 'content-type': 'application/json', origin: issuer }, body: '{"register_code":"x"}' });
    assert.equal(result.status, 410);
    assert.equal((await result.json() as any).code, 'register_code_redemption_retired');
  } finally { f.sqlite.close(); }
});

test('auth-sdk 0.1.0-alpha.3 matches the real AuthCenter V2 contract', async () => {
  // Load the built package from the Billing workspace so the published artifact, not a copy, is exercised.
  const sdkUrl = new URL('../../BillingCenter/packages/auth-sdk/dist/index.js', import.meta.url).href;
  const typesUrl = new URL('../../BillingCenter/packages/shared-types/dist/index.js', import.meta.url).href;
  const { AuthClient } = await import(sdkUrl);
  const { ServiceBindingTransport, ApiError } = await import(typesUrl);
  const f = await fixture();
  try {
    const sdk = new AuthClient(new ServiceBindingTransport({ fetch: (request: Request) => f.call(new URL(request.url).pathname + new URL(request.url).search,
      { method: request.method, headers: request.headers, body: request.method === 'GET' ? undefined : request.body, duplex: 'half' } as RequestInit) }, issuer), client);
    const grant = await sdk.exchange({ code: await f.code(), verifier, redirectUri: callback }, { serviceToken: service });
    assert.equal(grant.token_type, 'Bearer');
    const verified = await sdk.verifyUserToken({ serviceToken: service, accessToken: grant.access_token });
    assert.equal(verified.sub, 'user-1');
    assert.equal(verified.client_id, client);
    await assert.rejects(sdk.verifyUserToken({ serviceToken: service, accessToken: grant.access_token }, 'meter:report'),
      (error: any) => error instanceof ApiError && error.status === 403);
    f.sqlite.exec("UPDATE apps SET app_version='v2' WHERE app_id='billing'");
    f.sqlite.prepare("INSERT INTO app_version_commands(app_id,operation_id,action,revision,config_json,actor,state) VALUES ('billing','op-sdk','convert',1,?,'owner','applied')")
      .run(JSON.stringify({ resource_meters: ['items'] }));
    assert.equal((await sdk.verifyUserToken({ serviceToken: service, accessToken: grant.access_token }, 'meter:report')).sub, 'user-1');
    const rotated = await sdk.refresh(grant.refresh_token, 'sdk-refresh-attempt-1', { serviceToken: service });
    assert.notEqual(rotated.refresh_token, grant.refresh_token);
    await assert.rejects(sdk.verifyUserToken({ serviceToken: 'wrong-credential', accessToken: rotated.access_token }),
      (error: any) => error instanceof ApiError && error.status === 401);
    await sdk.revoke({ scope: 'app' }, { serviceToken: service, accessToken: rotated.access_token });
    await assert.rejects(sdk.verifyUserToken({ serviceToken: service, accessToken: rotated.access_token }),
      (error: any) => error instanceof ApiError && error.status === 401);
  } finally { f.sqlite.close(); }
});
