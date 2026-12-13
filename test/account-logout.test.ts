// Mandatory logout and re-authentication tests for indexed multi-account routing, against the full Worker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index';
import { generateJWT } from '../src/auth';

const origin = 'https://accounts.example.invalid';

async function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0005_mfa.sql', '0010_billing_admin_grants.sql', '0011_mfa_methods.sql', '0013_email_delivery.sql', '0017_email_sender.sql', '0014_account_browser_sessions.sql', '0015_trust_risk_mfa_methods.sql', '0024_managers_audit.sql']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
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
    async batch(statements: Array<{ execute(): unknown }>) { return statements.map((s) => s.execute()); },
  };
  const env = {
    DB: db, PUBLIC_BASE_URL: origin, JWT_SECRET: 'fixture-central-key-0123456789', PASSWORD_PEPPER: 'pepper',
    GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'fixture', GITHUB_CLIENT_ID: 'fixture', GITHUB_CLIENT_SECRET: 'fixture',
    EMAIL_TEST_ADAPTER: { allowReservedRecipients: true, async send() {} },
    ASSETS: { fetch: async (u: any) => String(u).endsWith('.json') ? Response.json([]) : new Response('<!doctype html><title>app</title>', { headers: { 'content-type': 'text/html' } }) },
  };
  for (const [uuid, name] of [['user-a', 'alice'], ['user-b', 'bob'], ['user-c', 'carol']]) {
    sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified, status) VALUES (?,?,?,'unused',?,1,'active')").run(uuid, name, name, `${name}@example.invalid`);
  }
  const jar = new Map<string, string>();
  const pending: Promise<unknown>[] = [];
  const call = async (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await worker.fetch(new Request(origin + path, { ...init, redirect: 'manual', headers: { cookie, 'sec-fetch-site': 'same-origin', ...(init.headers || {}) } }), env as any,
      { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as any);
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i); const value = pair.slice(i + 1);
      if (/Max-Age=0/i.test(line) || !value) jar.delete(name); else jar.set(name, value);
    }
    return res;
  };
  const post = (path: string, body: object = {}, headers: Record<string, string> = {}) =>
    call(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin, ...headers } });
  // Simulates a completed sign-in of a user in this browser (the session the sign-in flow would issue).
  const signIn = async (user: string) => {
    const id = crypto.randomUUID();
    const expires = new Date(Date.now() + 3600e3).toISOString();
    sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at) VALUES (?,?,'placeholder',?,?)").run(id, user, new Date().toISOString(), expires);
    sqlite.prepare('INSERT INTO user_sessions(session_id,uuid,username,expires_at) VALUES (?,?,?,?)').run(id, user, user, expires);
    jar.delete('auth_refresh');
    jar.set('sso_session', await generateJWT({ uuid: user, sub: user, session_id: id, session_kind: 'durable', role: 'user' }, env.JWT_SECRET, 1));
    assert.equal((await call('/api/accounts')).status, 200);
    return id;
  };
  const whoami = async (headers: Record<string, string> = {}) => {
    const res = await call('/api/user/session', { headers });
    return res.ok ? ((await res.json()) as any).uuid : res.status;
  };
  const list = async () => ((await (await call('/api/accounts')).json()) as any).accounts.map((a: any) => [a.index, a.username, a.active]);
  const liveCount = (user: string) => Number((sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL').get(user) as any).n);
  return { sqlite, jar, call, post, signIn, whoami, list, liveCount };
}

const as = (index: number) => ({ 'x-aryuki-account': String(index) });

test('Logout 1-7: A logs out, is not restored by refresh, continue, login or OAuth, and can sign in again explicitly', async () => {
  const f = await fixture();
  await f.signIn('user-a');                                            // 1. sign in as A
  assert.equal(await f.whoami(), 'user-a');
  assert.equal((await f.post('/api/logout')).status, 200);             // 2. log out of A
  assert.equal(f.liveCount('user-a'), 0, 'A\'s session and refresh credential are revoked');
  assert.ok(!f.jar.has('sso_session') && !f.jar.has('auth_refresh'), 'A\'s cookies are cleared');
  assert.deepEqual(await f.list(), [], 'A\'s mapping is removed');
  for (let i = 0; i < 2; i++) {                                        // 3-4. back to the login page, refresh, reopen
    const page = await f.call('/login');
    assert.equal(page.status, 200, 'the login page is shown');
    assert.equal(page.headers.get('location'), null, 'the login page does not redirect into an account');
    assert.equal((await f.post('/api/auth/session/continue', {})).status, 401, 'no silent continuation');
    assert.equal(await f.whoami(), 401);                               // 5. A is not authenticated again
    assert.equal(await f.whoami(as(0)), 401, 'the old index does not restore A');
  }
  // 6. OAuth never silently reuses a provider session: the provider must show its account chooser.
  const google = new URL((await f.call('/api/google/login')).headers.get('location')!);
  assert.equal(google.hostname, 'accounts.google.com');
  assert.equal(google.searchParams.get('prompt'), 'select_account');
  const github = new URL((await f.call('/api/github/login')).headers.get('location')!);
  assert.equal(github.hostname, 'github.com');
  assert.equal(github.searchParams.get('prompt'), 'select_account');
  await f.signIn('user-a');                                            // 7. explicit sign-in works again
  assert.equal(await f.whoami(), 'user-a');
  assert.deepEqual(await f.list(), [[0, 'alice', true]], 'a new browser session starts at 0');
});

test('Logout 8: with A, B and C signed in, logging out A keeps B and C', async () => {
  const f = await fixture();
  await f.signIn('user-a');
  await f.signIn('user-b');
  await f.signIn('user-c');
  assert.deepEqual(await f.list(), [[0, 'alice', false], [1, 'bob', false], [2, 'carol', true]]);
  assert.equal((await f.post('/api/accounts/switch', { index: 0 })).status, 200);
  assert.equal(await f.whoami(), 'user-a');
  assert.equal((await f.post('/api/logout')).status, 200);
  assert.equal(f.liveCount('user-a'), 0);
  assert.equal(f.liveCount('user-b'), 1, 'B stays signed in');
  assert.equal(f.liveCount('user-c'), 1, 'C stays signed in');
  assert.equal(await f.whoami(), 401, 'no account is silently activated');
  assert.equal((await f.post('/api/auth/session/continue', {})).status, 401);
  assert.deepEqual(await f.list(), [[1, 'bob', false], [2, 'carol', false]]);
  assert.equal(await f.whoami(as(0)), 401, 'A\'s index is invalid');
  assert.equal(await f.whoami(as(1)), 'user-b');
  assert.equal(await f.whoami(as(2)), 'user-c');
  // Choosing B explicitly makes it active again without a password.
  assert.equal((await f.post('/api/accounts/switch', { index: 1 })).status, 200);
  assert.equal(await f.whoami(), 'user-b');
  // A comes back only through an explicit sign-in, with a new index.
  await f.signIn('user-a');
  assert.deepEqual(await f.list(), [[1, 'bob', false], [2, 'carol', false], [3, 'alice', true]]);
  // "Sign out of all accounts" is the only action that ends B and C too.
  assert.equal((await f.post('/api/logout?all=1')).status, 200);
  for (const u of ['user-a', 'user-b', 'user-c']) assert.equal(f.liveCount(u), 0, u);
  assert.deepEqual(await f.list(), []);
});

test('Per-tab logout of a non-active account (from /user/N) ends only that account', async () => {
  const f = await fixture();
  await f.signIn('user-a');
  await f.signIn('user-b');
  const active = f.jar.get('sso_session');
  assert.equal((await f.post('/api/logout', {}, as(0))).status, 200);
  assert.equal(f.liveCount('user-a'), 0);
  assert.equal(f.jar.get('sso_session'), active, 'the active account B keeps its cookies');
  assert.equal(await f.whoami(), 'user-b');
  assert.deepEqual(await f.list(), [[1, 'bob', true]]);
});

test('Data isolation: an index never grants access to another account\'s data', async () => {
  const f = await fixture();
  const aSession = await f.signIn('user-a');
  const bSession = await f.signIn('user-b');
  const overviewB: any = await (await f.call('/api/user/security/overview', { headers: as(1) })).json();
  assert.ok(overviewB.sessions.every((s: any) => s.session_id !== aSession), 'B sees only B\'s sessions');
  const overviewA: any = await (await f.call('/api/user/security/overview', { headers: as(0) })).json();
  assert.ok(overviewA.sessions.some((s: any) => s.session_id === aSession));
  assert.ok(overviewA.sessions.every((s: any) => s.session_id !== bSession));
  // Acting as A, B's session cannot be revoked (IDOR).
  assert.equal((await f.post(`/api/user/security/sessions/${bSession}/revoke`, {}, as(0))).status, 404);
  assert.equal(f.liveCount('user-b'), 1);
  // A forged header from another site is refused.
  assert.equal((await f.call('/api/user/session', { headers: { ...as(0), 'sec-fetch-site': 'cross-site' } })).status, 403);
});
