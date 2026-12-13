import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Hono } from 'hono';
import { issueDurableSession, revokeDurableSession } from '../src/durableSession';
import { getCookie } from 'hono/cookie';
import { verifyJWT } from '../src/auth';
import { clearSessionCookies } from '../src/durableSession';
import { accountHint, accountIndexGuard, registerMultiAccount } from '../src/multiAccount';

const origin = 'https://accounts.example.invalid';
const billing = 'https://billing.example.invalid';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0005_mfa.sql', '0010_billing_admin_grants.sql', '0011_mfa_methods.sql', '0014_account_browser_sessions.sql', '0015_trust_risk_mfa_methods.sql', '0024_managers_audit.sql']) {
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
  for (const [uuid, name] of [['user-a', 'alice'], ['user-b', 'bob'], ['user-c', 'carol']]) {
    sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified, status) VALUES (?,?,?,'unused',?,1,'active')").run(uuid, name, name, `${name}@example.invalid`);
  }
  sqlite.prepare("INSERT INTO apps(app_id, app_name, callback_url, secret_key) VALUES ('notes', 'Notes', 'https://notes.example.invalid/cb', 'x')").run();
  const env = { DB: db, JWT_SECRET: 'fixture-central-key-0123456789', PASSWORD_PEPPER: 'pepper', BILLING_PUBLIC_ORIGIN: billing, SITE_URL: origin };
  const app = new Hono<any>();
  app.use('*', accountIndexGuard(() => origin));
  // Stand-ins for existing cookie-authenticated endpoints.
  app.get('/v2/mfa/whoami', async (c) => {
    const claims: any = await verifyJWT(getCookie(c, 'sso_session') || '', env.JWT_SECRET).catch(() => null);
    return claims ? c.json({ sub: claims.sub }) : c.json({ code: 'unauthorized' }, 401);
  });
  app.get('/v2/auth/whoami', async (c) => c.json({ header_ignored: true }));
  app.get('/api/test/whoami', async (c) => {
    const claims: any = await verifyJWT(getCookie(c, 'sso_session') || '', env.JWT_SECRET).catch(() => null);
    return claims ? c.json({ sub: claims.sub, refresh: Boolean(getCookie(c, 'auth_refresh')) }) : c.json({ code: 'unauthorized' }, 401);
  });
  app.post('/api/test/clear', (c) => { clearSessionCookies(c); return c.json({ ok: true }); });
  app.post('/test/sign-in/:uuid', async (c) => {
    const user: any = sqlite.prepare('SELECT * FROM users WHERE uuid = ?').get(c.req.param('uuid'));
    await issueDurableSession(c, user, { role: 'user', username: user.username });
    return c.json({ ok: true });
  });
  registerMultiAccount(app, {
    tokenPayload: (_c, user) => ({ role: 'user', username: user.username }),
    hasAvatar: (user) => Boolean(user.avatar_key || user.avatar_data),
    serveAvatar: async (_c, uuid) => new Response('img:' + uuid, { headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=300' } }),
    revoke: (c, id) => revokeDurableSession(c, id),
    appOrigins: async () => ['https://notes.example.invalid'],
  });
  const jar = new Map<string, string>();
  const call = async (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.fetch(new Request(origin + path, { ...init, headers: { cookie, ...(init.headers || {}) } }), env as any);
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i); const value = pair.slice(i + 1);
      if (/Max-Age=0/i.test(line) || !value) jar.delete(name); else jar.set(name, value);
    }
    return res;
  };
  const post = (path: string, body: object = {}) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin } });
  const list = async (headers: Record<string, string> = {}) => (await (await call('/api/accounts', { headers })).json()) as any;
  return { sqlite, call, post, list, jar };
}

const live = (f: any, uuid: string) => Number(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL').get(uuid).n);
const as = (index: number | string) => ({ 'x-aryuki-account': String(index), 'sec-fetch-site': 'same-origin' });

test('Accounts get stable session-scoped indices; raw user IDs are never exposed', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  await f.post('/test/sign-in/user-c');
  let accounts = await f.list();
  assert.deepEqual(accounts.accounts.map((a: any) => [a.index, a.username, a.active]), [[0, 'alice', false], [1, 'bob', false], [2, 'carol', true]]);
  assert.equal(accounts.active_index, 2);
  assert.ok(!JSON.stringify(accounts).includes('user-a'), 'raw user IDs are not exposed');
  assert.ok(!f.jar.has('__Host-aryuki_accounts'), 'no client-side account list');
  assert.match(f.jar.get('__Host-aryuki_bs')!, /^[A-Za-z0-9_-]{43}$/, 'the cookie only identifies the server-side session');
  const stored = f.sqlite.prepare('SELECT id FROM account_browser_sessions').get() as any;
  assert.notEqual(stored.id, f.jar.get('__Host-aryuki_bs'), 'only a hash of the cookie is stored');

  // Re-signing into a listed account keeps its index.
  await f.post('/test/sign-in/user-a');
  accounts = await f.list();
  assert.deepEqual(accounts.accounts.map((a: any) => [a.index, a.username]), [[0, 'alice'], [1, 'bob'], [2, 'carol']]);
  assert.equal(accounts.active_index, 0);

  // Removing an account invalidates its index; the index is never reused within this browser session.
  await f.post('/api/accounts/sign-out', { index: 1 });
  assert.equal((await f.call('/api/accounts/resolve?index=1')).status, 404);
  await f.post('/test/sign-in/user-b');
  accounts = await f.list();
  assert.deepEqual(accounts.accounts.map((a: any) => [a.index, a.username]), [[0, 'alice'], [2, 'carol'], [3, 'bob']]);
  const resolved = await (await f.call('/api/accounts/resolve?index=3')).json() as any;
  assert.equal(resolved.account.username, 'bob');
  for (const bad of ['-1', '1.5', 'abc', '99', '']) assert.equal((await f.call(`/api/accounts/resolve?index=${bad}`)).status, 404, `index ${bad}`);
});

test('A per-tab index selects its account without changing the browser-wide active account', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  const before = f.jar.get('sso_session');
  assert.equal(((await (await f.call('/api/test/whoami')).json()) as any).sub, 'user-b');
  const asAlice = await (await f.call('/api/test/whoami', { headers: as(0) })).json() as any;
  assert.equal(asAlice.sub, 'user-a', 'index 0 acts as alice');
  assert.equal(asAlice.refresh, false, 'the active account\'s refresh token is not presented for another account');
  assert.equal(((await (await f.call('/api/test/whoami', { headers: as(1) })).json()) as any).sub, 'user-b');
  assert.equal(((await (await f.call('/v2/mfa/whoami', { headers: as(0) })).json()) as any).sub, 'user-a', 'MFA settings follow the tab account');
  assert.equal((await f.call('/v2/auth/whoami', { headers: as(9) })).status, 200, 'App-facing endpoints ignore the header');

  // Cookie changes made while acting for another account never touch the active account's cookies.
  await f.call('/api/test/clear', { method: 'POST', headers: { ...as(0), origin } });
  assert.equal(f.jar.get('sso_session'), before);
  assert.equal(((await (await f.call('/api/test/whoami')).json()) as any).sub, 'user-b');

  // Stale, invalid or foreign indices are refused; the index is not a credential.
  for (const bad of ['7', '-1', '01', 'x']) assert.equal((await f.call('/api/test/whoami', { headers: as(bad) })).status, 401, `index ${bad}`);
  assert.equal((await f.call('/api/test/whoami', { headers: { 'x-aryuki-account': '0', 'sec-fetch-site': 'cross-site' } })).status, 403);
  const stranger = fixture();
  await stranger.post('/test/sign-in/user-c');
  assert.equal((await stranger.call('/api/test/whoami', { headers: as(0) })).status, 200, 'index 0 of another browser is its own account');
  assert.equal(((await (await stranger.call('/api/test/whoami', { headers: as(0) })).json()) as any).sub, 'user-c');
  assert.equal((await stranger.call('/api/test/whoami', { headers: as(1) })).status, 401, 'another browser cannot reach this browser\'s accounts');

  // A revoked session makes its index invalid immediately.
  f.sqlite.prepare("UPDATE auth_sessions SET revoked_at = '2020-01-01' WHERE user_id = 'user-a'").run();
  assert.equal((await f.call('/api/test/whoami', { headers: as(0) })).status, 401);
  assert.deepEqual((await f.list()).accounts.map((a: any) => a.username), ['bob']);
});

test('Switching needs no password and rejects unknown or revoked accounts', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  const switched = await (await f.post('/api/accounts/switch', { index: 0 })).json() as any;
  assert.equal(switched.index, 0);
  assert.equal((await f.list()).accounts.find((a: any) => a.active).username, 'alice');
  const bob = (await f.list()).accounts.find((a: any) => a.username === 'bob');
  assert.equal((await f.post('/api/accounts/switch', { account_id: bob.account_id })).status, 200);
  assert.equal((await f.post('/api/accounts/switch', { account_id: 'A'.repeat(22) })).status, 404, 'unknown handles are rejected');
  assert.equal((await f.post('/api/accounts/switch', { account_id: 'user-b' })).status, 404, 'user IDs are never accepted');
  assert.equal((await f.post('/api/accounts/switch', { index: 9 })).status, 404);
  f.sqlite.prepare("UPDATE auth_sessions SET revoked_at = '2020-01-01' WHERE user_id = 'user-a'").run();
  assert.equal((await f.post('/api/accounts/switch', { index: 0 })).status, 404);
});

test('Signing out A keeps B and C, does not auto-activate anyone, and A cannot come back silently', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-b');
  await f.post('/test/sign-in/user-c');
  await f.post('/test/sign-in/user-a');
  const out = await (await f.post('/api/accounts/sign-out')).json() as any;
  assert.equal(out.signed_out_index, 2);
  assert.equal(out.remaining, 2);
  assert.equal(out.active_index, null, 'no other account is activated automatically');
  assert.equal(live(f, 'user-a'), 0, 'A\'s session and refresh token are revoked');
  assert.equal(live(f, 'user-b'), 1);
  assert.equal(live(f, 'user-c'), 1);
  assert.ok(!f.jar.has('sso_session') && !f.jar.has('auth_refresh'), 'A\'s cookies are cleared');
  assert.equal((await f.call('/api/test/whoami')).status, 401, 'nothing silently authenticates as A');
  const now = await f.list();
  assert.deepEqual(now.accounts.map((a: any) => [a.index, a.username, a.active]), [[0, 'bob', false], [1, 'carol', false]]);
  assert.equal((await f.call('/api/accounts/resolve?index=2')).status, 404, 'A\'s index is gone');
  assert.equal((await f.call('/api/test/whoami', { headers: as(2) })).status, 401);
  // B and C still work by index, and A comes back only by signing in again (new index).
  assert.equal(((await (await f.call('/api/test/whoami', { headers: as(1) })).json()) as any).sub, 'user-c');
  await f.post('/test/sign-in/user-a');
  assert.deepEqual((await f.list()).accounts.map((a: any) => [a.index, a.username]), [[0, 'bob'], [1, 'carol'], [3, 'alice']]);
});

test('Signing out a non-active account keeps the active one; sign out of all ends everything and restarts at 0', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  const active = f.jar.get('sso_session');
  const out = await (await f.post('/api/accounts/sign-out', { index: 0 })).json() as any;
  assert.equal(out.active_index, 1);
  assert.equal(f.jar.get('sso_session'), active, 'the active account is untouched');
  assert.equal(live(f, 'user-a'), 0);
  await f.post('/test/sign-in/user-c');
  await f.post('/api/accounts/sign-out-all');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at IS NULL').get()!.n, 0);
  assert.deepEqual((await f.list()).accounts, []);
  assert.ok(!f.jar.has('__Host-aryuki_bs'));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM account_browser_sessions WHERE revoked_at IS NULL').get()!.n, 0);
  await f.post('/test/sign-in/user-b');
  assert.deepEqual((await f.list()).accounts.map((a: any) => [a.index, a.username]), [[0, 'bob']], 'a new browser session starts at 0');
});

test('Signing out the only account ends the browser session', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/api/accounts/sign-out');
  assert.ok(!f.jar.has('__Host-aryuki_bs'));
  assert.deepEqual((await f.list()).accounts, []);
});

test('Cross-App list and switch are origin-restricted and token-bound', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  const fromBilling = await f.call('/api/accounts', { headers: { origin: billing } });
  assert.equal(fromBilling.headers.get('access-control-allow-origin'), billing);
  assert.equal((await f.call('/api/accounts', { headers: { origin: 'https://notes.example.invalid' } })).status, 403, 'ordinary Apps cannot read the account list');
  assert.equal((await f.call('/api/accounts', { headers: { origin: 'https://evil.example.invalid' } })).status, 403);
  assert.equal((await f.call('/api/accounts/resolve?index=0', { headers: { origin: billing } })).status, 403, 'index resolution is same-origin only');

  const hint = await (await f.call('/api/accounts/active?client_id=notes', { headers: { origin: 'https://notes.example.invalid' } })).json() as any;
  assert.equal(hint.account_hint, await accountHint('notes', 'user-b'), 'Apps receive only a pairwise hint');

  const alice = ((await fromBilling.json()) as any).accounts.find((a: any) => a.username === 'alice');
  const bad = await f.call(`/accounts/switch?account_id=${alice.account_id}&token=${'x'.repeat(32)}&return_to=${encodeURIComponent(billing + '/')}`);
  assert.match(bad.headers.get('location')!, /^\/accounts\/choose\?error=account_not_available/);
  const evil = await f.call(`/accounts/switch?account_id=${alice.account_id}&token=${alice.switch_token}&return_to=${encodeURIComponent('https://evil.example.invalid/')}`);
  assert.equal(evil.status, 400, 'return_to must be a registered origin');
  const ok = await f.call(`/accounts/switch?account_id=${alice.account_id}&token=${alice.switch_token}&return_to=${encodeURIComponent(billing + '/auth/account-changed')}`);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), billing + '/auth/account-changed');
  assert.equal((await f.list()).accounts.find((a: any) => a.active).username, 'alice');
});

test('Navigation sign-out from another App is token-bound and keeps the other accounts', async () => {
  const f = fixture();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  const list = await (await f.call('/api/accounts', { headers: { origin: billing } })).json() as any;
  const bob = list.accounts.find((a: any) => a.active);
  const forged = await f.call(`/accounts/sign-out?account_id=${bob.account_id}&token=${'y'.repeat(32)}&return_to=${encodeURIComponent(billing + '/')}`);
  assert.match(forged.headers.get('location')!, /sign_out_link_expired/);
  const ok = await f.call(`/accounts/sign-out?account_id=${bob.account_id}&token=${bob.sign_out_token}&return_to=${encodeURIComponent(billing + '/auth/account-changed')}`);
  assert.equal(ok.headers.get('location'), billing + '/auth/account-changed');
  const after = await f.list();
  assert.deepEqual(after.accounts.map((a: any) => [a.username, a.active]), [['alice', false]], 'alice stays signed in; nobody is auto-activated');
  assert.equal((await f.call(`/accounts/sign-out-all?token=${list.sign_out_all_token}&return_to=${encodeURIComponent(billing + '/')}`)).headers.get('location')!.includes('sign_out_link_expired'), true,
    'an all-accounts token is bound to the set of accounts it was issued for');
  const fresh = await f.list();
  await f.call(`/accounts/sign-out-all?token=${fresh.sign_out_all_token}&return_to=${encodeURIComponent(billing + '/')}`);
  assert.deepEqual((await f.list()).accounts, []);
});

test('At most five accounts: the least recently used one is signed out to make room', async () => {
  const f = fixture();
  for (let i = 0; i < 4; i++) f.sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified, status) VALUES (?,?,?,'unused',?,1,'active')").run(`user-x${i}`, `x${i}`, `x${i}`, `x${i}@example.invalid`);
  for (const id of ['user-a', 'user-b', 'user-c', 'user-x0', 'user-x1']) await f.post(`/test/sign-in/${id}`);
  await f.post('/test/sign-in/user-x2');
  const accounts = await f.list();
  assert.equal(accounts.accounts.length, 5);
  assert.ok(!accounts.accounts.some((a: any) => a.username === 'alice'));
  assert.equal(live(f, 'user-a'), 0);
  assert.equal(accounts.accounts.at(-1).index, 5);
});

test('Avatars in the account list use an opaque, browser-session-scoped address', async () => {
  const f = fixture();
  f.sqlite.prepare("UPDATE users SET avatar_key = 'avatars/user-a/1.webp' WHERE uuid = 'user-a'").run();
  await f.post('/test/sign-in/user-a');
  await f.post('/test/sign-in/user-b');
  const accounts = await f.list();
  const alice = accounts.accounts.find((a: any) => a.username === 'alice');
  assert.equal(accounts.accounts.find((a: any) => a.username === 'bob').avatar_url, null);
  assert.ok(!JSON.stringify(accounts).includes('user-a'), 'no user ID in avatar addresses');
  const path = new URL(alice.avatar_url).pathname + new URL(alice.avatar_url).search;
  assert.match(path, /^\/api\/accounts\/avatar\/[A-Za-z0-9_-]+\?v=[0-9a-f]{12}$/);
  const ok = await f.call(path);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'img:user-a');
  assert.match(ok.headers.get('cache-control') || '', /^private/);
  assert.equal((await f.call('/api/accounts/avatar/not-a-real-handle')).status, 404);
  f.jar.clear();
  assert.equal((await f.call(path)).status, 404, 'another browser cannot use the address');
});
