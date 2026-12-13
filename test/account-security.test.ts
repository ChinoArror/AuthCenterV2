import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/index';
import { generateJWT } from '../src/auth';

const origin = 'https://accounts.example.invalid';
const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const safariIos = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0005_mfa.sql', '0010_billing_admin_grants.sql', '0011_mfa_methods.sql', '0013_email_delivery.sql', '0017_email_sender.sql', '0015_trust_risk_mfa_methods.sql', '0024_managers_audit.sql']) {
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
    async batch(statements: Array<{ execute(): unknown }>) {
      sqlite.exec('BEGIN');
      try { const result = statements.map(s => s.execute()); sqlite.exec('COMMIT'); return result; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const sent: Array<{ to: string; subject: string }> = [];
  const env = {
    DB: db, PUBLIC_BASE_URL: origin, JWT_SECRET: 'fixture-central-key', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'fixture-admin-pass',
    EMAIL_TEST_ADAPTER: { allowReservedRecipients: true, async send(m: any) { sent.push({ to: m.to, subject: m.subject }); } },
  };
  for (const [uuid, name] of [['user-1', 'sample'], ['user-2', 'other']]) {
    sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified) VALUES (?,?,?,'unused',?,1)").run(uuid, name, name, `${name}@example.invalid`);
  }
  sqlite.prepare("INSERT INTO apps(app_id, app_name, callback_url, secret_key) VALUES ('notes', 'Notes', 'https://notes.example.invalid/cb', 'x')").run();
  sqlite.prepare("INSERT INTO auth_v2_clients(app_id, service_hash) VALUES ('notes', 'x')").run();
  const pending: Promise<unknown>[] = [];
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(origin + path, init), env as any,
    { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as any);
  const post = (path: string, body: object, headers: Record<string, string>) => call(path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin, ...headers },
  });
  const admin = { authorization: 'Basic ' + btoa('admin:fixture-admin-pass') };
  const session = async (user = 'user-1', agent = chromeWin) => {
    const expires = new Date(Date.now() + 3600e3).toISOString();
    const id = crypto.randomUUID();
    sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at,user_agent) VALUES (?,?,'placeholder',?,?,?)").run(id, user, new Date().toISOString(), expires, agent);
    sqlite.prepare("INSERT INTO user_sessions(session_id,uuid,username,expires_at,user_agent,ip_address) VALUES (?,?,?,?,?,'203.0.113.7')").run(id, user, user, expires, agent);
    return { id, cookie: 'sso_session=' + await generateJWT({ uuid: user, sub: user, session_id: id, session_kind: 'durable' }, env.JWT_SECRET, 1) };
  };
  const flush = async () => { while (pending.length) await pending.shift(); };
  return { sqlite, call, post, admin, session, sent, flush };
}

test('Session overview lists devices, Apps and status, and only the owner can revoke', async () => {
  const f = await fixture();
  const a = await f.session('user-1', chromeWin);
  const b = await f.session('user-1', safariIos);
  const other = await f.session('user-2', chromeWin);
  f.sqlite.prepare("INSERT INTO session_app_activity VALUES (?, 'user-1', 'notes', ?, ?)").run(b.id, new Date().toISOString(), new Date().toISOString());
  f.sqlite.prepare("INSERT INTO auth_v2_grants(id,app_id,device_id,redirect_uri,refresh_hash,created_at,expires_at) VALUES ('g1','notes',?,'https://notes.example.invalid/cb','h',0,?)").run(b.id, Math.floor(Date.now() / 1000) + 3600);

  const res = await f.call('/api/user/security/overview', { headers: { cookie: a.cookie } });
  assert.equal(res.status, 200);
  const body: any = await res.json();
  assert.equal(body.sessions.length, 2, 'never shows another account\'s sessions');
  const phone = body.sessions.find((s: any) => s.session_id === b.id);
  assert.equal(phone.device_label, 'Safari on iOS');
  assert.equal(phone.ip_address, '203.0.113.7');
  assert.deepEqual(phone.apps.map((x: any) => [x.app_id, x.connected]), [['notes', true]]);
  assert.equal(body.sessions.find((s: any) => s.current).session_id, a.id);
  assert.equal(body.devices.length, 2);

  assert.equal((await f.post(`/api/user/security/sessions/${other.id}/revoke`, {}, { cookie: a.cookie })).status, 404, 'cannot revoke another user\'s session');
  assert.equal((await f.post(`/api/user/security/devices/${phone.device_key}/revoke`, {}, { cookie: other.cookie })).status, 404, 'device keys are per user');
  const revoked = await f.post(`/api/user/security/devices/${phone.device_key}/revoke`, {}, { cookie: a.cookie });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { ok: true, revoked: 1, signed_out_current: false });
  assert.ok(f.sqlite.prepare('SELECT revoked_at FROM auth_v2_grants WHERE id = ?').get('g1')!.revoked_at, 'App grants bound to the session are revoked');
  assert.ok(f.sqlite.prepare('SELECT revoked_at FROM auth_sessions WHERE id = ?').get(b.id)!.revoked_at);
  assert.equal(f.sqlite.prepare('SELECT revoked_at FROM auth_sessions WHERE id = ?').get(other.id)!.revoked_at, null);

  const events: any = await (await f.call('/api/user/security/events', { headers: { cookie: a.cookie } })).json();
  assert.equal(events.events[0].type, 'security_device_revoked');
  assert.equal(events.events[0].label, 'Device signed out');
});

test('Sign out everywhere keeps the current session unless asked, and notifies the owner', async () => {
  const f = await fixture();
  const a = await f.session();
  await f.session();
  await f.session();
  const res = await f.post('/api/user/security/sign-out-all', {}, { cookie: a.cookie });
  assert.deepEqual(await res.json(), { ok: true, revoked: 2, signed_out_current: false });
  assert.equal((await f.call('/api/user/security/overview', { headers: { cookie: a.cookie } })).status, 200, 'current session survives');
  await f.flush();
  assert.equal(f.sent.at(-1)?.subject, 'You signed out of all devices - Auth Center');
  const all = await f.post('/api/user/security/sign-out-all', { include_current: true }, { cookie: a.cookie });
  assert.equal(((await all.json()) as any).signed_out_current, true);
  assert.equal((await f.call('/api/user/security/overview', { headers: { cookie: a.cookie } })).status, 401);
});

test('Administrator MFA reset requires verification, reason and confirmation, then clears factors and sessions', async () => {
  const f = await fixture();
  const s = await f.session();
  f.sqlite.prepare("INSERT INTO auth_mfa_totp VALUES ('user-1', 'sealed', 0, NULL)").run();
  f.sqlite.prepare("INSERT INTO auth_mfa_state VALUES ('user-1', 1)").run();
  f.sqlite.prepare("INSERT INTO auth_mfa_recovery VALUES ('user-1', 'hash')").run();
  const path = '/admin/users/user-1/security/mfa-reset';
  assert.equal((await f.post(path, { reason: 'Lost phone, verified', confirm_username: 'sample' }, {})).status, 401, 'administrators only');
  assert.equal(((await (await f.post(path, { reason: 'Lost phone, verified', confirm_username: 'sample' }, f.admin)).json()) as any).field, 'verification_method');
  assert.equal(((await (await f.post(path, { verification_method: 'video_call', reason: 'short', confirm_username: 'sample' }, f.admin)).json()) as any).field, 'reason');
  assert.equal(((await (await f.post(path, { verification_method: 'video_call', reason: 'Lost phone, verified on call', confirm_username: 'Sample' }, f.admin)).json()) as any).field, 'confirm_username');
  const ok = await f.post(path, { verification_method: 'video_call', reason: 'Lost phone, verified on call', confirm_username: 'sample' }, f.admin);
  assert.equal(ok.status, 200);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM auth_mfa_totp WHERE user_id='user-1'").get()!.n, 0);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM auth_mfa_state WHERE user_id='user-1'").get()!.n, 0);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM auth_mfa_recovery WHERE user_id='user-1'").get()!.n, 0);
  assert.ok(f.sqlite.prepare('SELECT revoked_at FROM user_sessions WHERE session_id = ?').get(s.id)!.revoked_at);
  assert.equal((await f.post(path, { verification_method: 'video_call', reason: 'Lost phone, verified on call', confirm_username: 'sample' }, f.admin)).status, 409);
  await f.flush();
  assert.equal(f.sent.at(-1)?.subject, 'Two-step verification was reset - Auth Center');
  const view: any = await (await f.call('/admin/users/user-1/security', { headers: f.admin })).json();
  assert.equal(view.events[0].type, 'admin_mfa_reset');
  assert.equal(view.events[0].actor, 'administrator');
  assert.equal(view.events[0].detail.verification_method, 'video_call');
  assert.equal(view.events[0].detail.reason, undefined, 'free-text reasons stay in the audit log, not the timeline');
  assert.equal(view.mfa.enabled, false);
});
