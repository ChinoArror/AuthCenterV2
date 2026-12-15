import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { base64url } from 'jose';
import worker from '../src/index';
import { generateJWT } from '../src/auth';
import { sealEmailJob } from '../src/emailJobPayload';
import { totpAtStep } from '../src/v2/mfa';

const origin = 'https://accounts.example.invalid';
const mfaSecret = 'fixture-mfa-sealing-secret-0123456789abcdef';
const digest = async (v: string) => base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))));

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
  const sent: Array<{ to: string; text: string }> = [];
  const env = {
    DB: db, PUBLIC_BASE_URL: origin, JWT_SECRET: 'fixture-central-key', AUTH_MFA_ENABLED: 'true', AUTH_MFA_SECRET: mfaSecret,
    ADMIN_USERNAME: 'root', ADMIN_PASSWORD: 'fixture-admin-password', PASSWORD_PEPPER: 'fixture-pepper',
    EMAIL_TEST_ADAPTER: { allowReservedRecipients: true, async send(message: any) { sent.push({ to: message.to, text: message.text }); } },
  };
  const secret = crypto.getRandomValues(new Uint8Array(20));
  sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified) VALUES ('user-1','sample','Sample','unused','sample@example.invalid',1)").run();
  sqlite.prepare('INSERT INTO auth_mfa_totp VALUES (?, ?, 0, NULL)').run('user-1', await sealEmailJob(mfaSecret, 'totp:user-1', { secret: base64url.encode(secret) }));
  sqlite.prepare('INSERT INTO auth_mfa_recovery VALUES (?, ?)').run('user-1', await digest('A'.repeat(22)));
  sqlite.prepare('INSERT INTO auth_mfa_state VALUES (?, ?)').run('user-1', Math.floor(Date.now() / 1000));
  sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified) VALUES ('user-2','second','Second','unused','second@example.invalid',1)").run();
  const totp = () => totpAtStep(secret, Math.floor(Date.now() / 30000));
  const pending: Promise<unknown>[] = [];
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(origin + path, init), env as any,
    { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as any);
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0';
  const post = (path: string, body: object, cookie: string, extra: Record<string, string> = {}) => call(path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin, cookie, 'user-agent': ua, ...extra },
  });
  const challenge = async () => {
    const token = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
    sqlite.prepare('INSERT INTO auth_mfa_challenges VALUES (?, ?, ?, NULL, ?)').run(await digest(token), 'user-1', 'auth-center', Math.floor(Date.now() / 1000) + 300);
    return '__Host-aryuki_mfa=' + token;
  };
  /** A signed-in session; trusted = it proved who it is just now (method), like a fresh sign-in. */
  const session = async (user = 'user-1', trusted: string | null = null, ageSeconds = 0) => {
    const expires = new Date(Date.now() + 3600e3).toISOString();
    const id = crypto.randomUUID();
    sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at,mfa_verified) VALUES (?,?,'placeholder',?,?,1)").run(id, user, new Date().toISOString(), expires);
    sqlite.prepare("INSERT INTO user_sessions(session_id,uuid,username,expires_at,user_agent) VALUES (?,?,'sample',?,?)").run(id, user, expires, ua);
    if (trusted) sqlite.prepare('INSERT INTO auth_session_verifications VALUES (?, ?, ?, ?)').run(id, user, trusted, Math.floor(Date.now() / 1000) - ageSeconds);
    const cookie = 'sso_session=' + await generateJWT({ uuid: user, sub: user, session_id: id, session_kind: 'durable' }, env.JWT_SECRET, 1);
    return Object.assign(cookie, { id });
  };
  const admin = { authorization: 'Basic ' + btoa('root:fixture-admin-password') };
  return { sqlite, call, post, challenge, session, sent, pending, totp, ua, admin };
}

test('Email OTP is an opt-in second factor: rate limited, single use, and recorded on the session', async () => {
  const f = await fixture();
  try {
    let cookie = await f.challenge();
    assert.deepEqual((await (await f.call('/v2/mfa/challenge', { headers: { cookie } })).json() as any).methods, ['totp', 'recovery']);
    assert.equal((await f.post('/v2/mfa/challenge/email', {}, cookie)).status, 409, 'not offered until enabled');

    const untrusted = await f.session();
    const refused = await f.post('/v2/mfa/methods', { email_otp: true }, untrusted);
    assert.equal(refused.status, 403);
    assert.equal((await refused.json() as any).code, 'reauth_required', 'changes need a trusted session, not a code on the same page');
    const owner = await f.session('user-1', 'password');
    const enabled = await f.post('/v2/mfa/methods', { email_otp: true }, owner);
    assert.equal(enabled.status, 200);

    cookie = await f.challenge();
    const listed = await (await f.call('/v2/mfa/challenge', { headers: { cookie } })).json() as any;
    assert.deepEqual(listed.methods, ['totp', 'email', 'recovery']);
    assert.equal(listed.email_hint, 's*****@example.invalid');
    assert.equal((await f.post('/v2/mfa/challenge/email', {}, cookie)).status, 200);
    await Promise.all(f.pending);
    assert.equal(f.sent.length, 1);
    const code = /code is: (\d{6})/.exec(f.sent[0].text)![1];
    assert.equal((await f.post('/v2/mfa/challenge/email', {}, cookie)).status, 429, 'resend too soon');
    const stored = f.sqlite.prepare('SELECT code_hash FROM auth_mfa_email_codes').get() as any;
    assert.notEqual(stored.code_hash, code, 'plaintext code is never stored');

    const wrong = code === '000000' ? '000001' : '000000';
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'email', code: wrong }, cookie)).status, 400);
    const ok = await f.post('/v2/mfa/challenge', { method: 'email', code }, cookie);
    assert.equal(ok.status, 200);
    const created = f.sqlite.prepare("SELECT mfa_verified, mfa_method FROM auth_sessions WHERE mfa_method IS NOT NULL").get() as any;
    assert.deepEqual({ ...created }, { mfa_verified: 1, mfa_method: 'email' });
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'email', code }, cookie)).status, 401, 'challenge consumed');
  } finally { f.sqlite.close(); }
});

test('Email OTP locks after repeated wrong guesses for one code', async () => {
  const f = await fixture();
  try {
    f.sqlite.prepare("INSERT INTO auth_mfa_methods VALUES ('user-1', 1, 0, 0)").run();
    const cookie = await f.challenge();
    assert.equal((await f.post('/v2/mfa/challenge/email', {}, cookie)).status, 200);
    await Promise.all(f.pending);
    const code = /code is: (\d{6})/.exec(f.sent[0].text)![1];
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) await f.post('/v2/mfa/challenge', { method: 'email', code: wrong }, cookie);
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'email', code }, cookie)).status, 400, 'code exhausted');
  } finally { f.sqlite.close(); }
});

test('recovery codes regenerate with a fresh authenticator code and invalidate the previous set', async () => {
  const f = await fixture();
  try {
    const owner = await f.session('user-1', 'totp');
    const status = await (await f.call('/v2/mfa/status', { headers: { cookie: owner } })).json() as any;
    assert.equal(status.recovery_remaining, 1);
    assert.equal(status.email_otp, false);
    const regenerated = await f.post('/v2/mfa/recovery-codes/regenerate', {}, owner);
    assert.equal(regenerated.status, 200);
    const { recovery_codes } = await regenerated.json() as any;
    assert.equal(recovery_codes.length, 10);
    assert.equal(new Set(recovery_codes).size, 10);
    const hashes = (f.sqlite.prepare('SELECT code_hash FROM auth_mfa_recovery').all() as any[]).map(r => r.code_hash);
    assert.equal(hashes.length, 10);
    assert.ok(!hashes.includes(await digest('A'.repeat(22))), 'old code invalidated');
    assert.ok(!hashes.includes(recovery_codes[0]), 'only hashes are stored');

    const cookie = await f.challenge();
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'recovery', code: 'A'.repeat(22) }, cookie)).status, 400);
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'recovery', code: recovery_codes[0] }, cookie)).status, 200);
    assert.equal((f.sqlite.prepare("SELECT mfa_method FROM auth_sessions WHERE mfa_method IS NOT NULL").get() as any).mfa_method, 'recovery');
    assert.equal((f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_mfa_recovery').get() as any).n, 9, 'single use');
  } finally { f.sqlite.close(); }
});

test('Passkey second factor needs a registered passkey and a server-issued challenge', async () => {
  const f = await fixture();
  try {
    const owner = await f.session('user-1', 'passkey');
    assert.equal((await f.post('/v2/mfa/methods', { passkey: true }, owner)).status, 409);
    f.sqlite.prepare("INSERT INTO auth_mfa_methods VALUES ('user-1', 0, 1, 0)").run();
    const cookie = await f.challenge();
    assert.deepEqual((await (await f.call('/v2/mfa/challenge', { headers: { cookie } })).json() as any).methods, ['totp', 'recovery'],
      'passkey not offered without a registered credential');
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'passkey', response: { id: 'unknown' } }, cookie)).status, 400);
  } finally { f.sqlite.close(); }
});

test('2-Step Verification turns on with any one configured method (a passkey alone is enough) and never loses its last method', async () => {
  const f = await fixture();
  try {
    const other = await f.session('user-2', 'password');
    const owner = await f.session('user-2', 'password');
    let status = await (await f.call('/v2/mfa/status', { headers: { cookie: owner } })).json() as any;
    assert.deepEqual([status.enabled, status.configured, status.authenticator], [false, 0, false]);
    const none = await f.post('/v2/mfa/enable', {}, owner);
    assert.equal(none.status, 409);
    assert.equal((await none.json() as any).code, 'method_required');

    f.sqlite.prepare("INSERT INTO passkeys (id, uuid, credential_id, public_key, counter) VALUES ('pk1', 'user-2', 'cred-1', 'key', 0)").run();
    status = await (await f.call('/v2/mfa/status', { headers: { cookie: owner } })).json() as any;
    assert.deepEqual([status.passkey, status.configured], [true, 1], 'a registered passkey counts as a second step');
    const on = await f.post('/v2/mfa/enable', {}, owner);
    assert.equal(on.status, 200);
    const { recovery_codes } = await on.json() as any;
    assert.equal(recovery_codes.length, 10, 'backup codes are created when 2SV is turned on');
    const sessions = f.sqlite.prepare("SELECT id, revoked_at, mfa_verified FROM auth_sessions WHERE user_id = 'user-2'").all() as any[];
    assert.ok(sessions.find(r => r.id === other.id).revoked_at, 'other sessions are signed out');
    assert.equal(sessions.find(r => r.id === owner.id).revoked_at, null, 'the current session stays');

    const cookie = await (async () => {
      const token = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
      f.sqlite.prepare('INSERT INTO auth_mfa_challenges VALUES (?, ?, ?, NULL, ?)').run(await digest(token), 'user-2', 'auth-center', Math.floor(Date.now() / 1000) + 300);
      return '__Host-aryuki_mfa=' + token;
    })();
    assert.deepEqual((await (await f.call('/v2/mfa/challenge', { headers: { cookie } })).json() as any).methods, ['passkey', 'recovery'],
      'no authenticator is offered when none is configured');

    const last = await f.post('/v2/mfa/methods', { passkey: false }, owner);
    assert.equal(last.status, 409);
    assert.equal((await last.json() as any).code, 'last_method');
    assert.throws(() => f.sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at) VALUES ('x','user-2','r','a','b')").run(),
      /second factor required/, 'the database still refuses sessions without a second step');

    assert.equal((await f.post('/v2/mfa/disable', {}, owner)).status, 200);
    status = await (await f.call('/v2/mfa/status', { headers: { cookie: owner } })).json() as any;
    assert.deepEqual([status.enabled, status.passkey, status.recovery_remaining], [false, true, 0], 'methods stay configured; backup codes are removed');
  } finally { f.sqlite.close(); }
});

test('Verify it’s you: fresh proofs make a session trusted; the window and required strength follow the risk level', async () => {
  const f = await fixture();
  try {
    const s1 = await f.session('user-1');
    let state = await (await f.call('/api/user/verify', { headers: { cookie: s1 } })).json() as any;
    assert.equal(state.trusted, false);
    assert.deepEqual(state.methods.sort(), ['email', 'password', 'totp']);
    assert.equal(state.email_hint, 's*****@example.invalid');
    // The session lasts 7 days from the latest identity check (never longer, even for a longer account setting).
    f.sqlite.prepare("UPDATE users SET cookie_expiry_days = 30 WHERE uuid = 'user-1'").run();
    const ends = (id: string) => ({ auth: Date.parse((f.sqlite.prepare('SELECT expires_at FROM auth_sessions WHERE id = ?').get(id) as any).expires_at),
      device: Date.parse((f.sqlite.prepare('SELECT expires_at FROM user_sessions WHERE session_id = ?').get(id) as any).expires_at) });
    const before = ends(s1.id);
    assert.equal((await f.post('/api/user/verify/password', { password: 'wrong' }, s1)).status, 400);
    assert.deepEqual(ends(s1.id), before, 'a failed check does not extend the session');
    const code = await f.totp();
    const ok = await f.post('/api/user/verify/totp', { code }, s1);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json() as any).trusted, true);
    const week = 7 * 86400e3; const after = ends(s1.id);
    assert.ok(after.auth > Date.now() + week - 60e3 && after.auth <= Date.now() + week + 1e3, 'extended to 7 days from now');
    assert.equal(after.device, after.auth, 'the device list shows the same end');
    const s2 = await f.session('user-1');
    assert.equal((await f.post('/api/user/verify/totp', { code }, s2)).status, 400, 'an authenticator code is accepted once');

    const sendRes = await f.post('/api/user/verify/email/send', {}, s2);
    assert.equal(sendRes.status, 200, await sendRes.clone().text());
    await Promise.all(f.pending);
    const emailed = /code is: (\d{6})/.exec(f.sent.at(-1)!.text)![1];
    assert.equal((await f.post('/api/user/verify/email', { code: emailed }, s2)).status, 200);
    assert.equal((f.sqlite.prepare('SELECT method FROM auth_session_verifications WHERE session_id = ?').get(s2.id) as any).method, 'email_code');

    // Old proofs expire: a password check 11 minutes ago no longer counts.
    const stale = await f.session('user-1', 'password', 660);
    assert.equal((await (await f.call('/api/user/verify', { headers: { cookie: stale } })).json() as any).trusted, false);

    // High risk: only a strong method counts, within two minutes, and weak methods are not offered.
    f.sqlite.prepare("INSERT INTO risk_events (id, user_id, event, score, level, signals, context, created_at) VALUES ('r1','user-1','signin',80,'high','[]','{}',?)")
      .run(Math.floor(Date.now() / 1000));
    const weak = await f.session('user-1', 'email_code', 10);
    state = await (await f.call('/api/user/verify', { headers: { cookie: weak } })).json() as any;
    assert.deepEqual([state.trusted, state.strong_required, state.methods], [false, true, ['totp']]);
    assert.ok(!('score' in state) && !('level' in state), 'the risk score is never shown to the user');
    const strong = await f.session('user-1', 'passkey', 10);
    assert.equal((await (await f.call('/api/user/verify', { headers: { cookie: strong } })).json() as any).trusted, true);
  } finally { f.sqlite.close(); }
});

test('Session length: a 4-day account extends to 4 days from each check; changing the length applies to signed-in devices', async () => {
  const f = await fixture();
  try {
    const day = 86400e3;
    const end = (id: string) => Date.parse((f.sqlite.prepare('SELECT expires_at FROM auth_sessions WHERE id = ?').get(id) as any).expires_at);
    const deviceEnd = (id: string) => Date.parse((f.sqlite.prepare('SELECT expires_at FROM user_sessions WHERE session_id = ?').get(id) as any).expires_at);
    f.sqlite.prepare("UPDATE users SET cookie_expiry_days = 4 WHERE uuid = 'user-1'").run();
    const s1 = await f.session('user-1');
    assert.equal((await f.post('/api/user/verify/totp', { code: await f.totp() }, s1)).status, 200);
    assert.ok(Math.abs(end(s1.id) - (Date.now() + 4 * day)) < 60e3, '4 days from the check');

    // An older device whose last check was 3 days ago.
    const s2 = await f.session('user-1', 'password', 3 * 86400);
    f.sqlite.prepare('UPDATE auth_sessions SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 3 * day).toISOString(), s2.id);
    const put = (days: number) => f.call('/admin/users/user-1', { method: 'PUT', headers: { ...f.admin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Sample', username: 'sample', cookie_expiry_days: days }) });
    assert.equal((await put(8)).status, 400, 'more than 7 days is refused');
    let res = await (await put(5)).json() as any;
    assert.equal(res.sessions_ended, 0);
    assert.ok(Math.abs(end(s2.id) - (Date.now() + 2 * day)) < 60e3, '5 days after a check 3 days ago leaves 2 days');
    assert.equal(deviceEnd(s2.id), end(s2.id));
    assert.ok(Math.abs(end(s1.id) - (Date.now() + 5 * day)) < 60e3, 'the fresh device gets 5 days');
    res = await (await put(2)).json() as any;
    assert.equal(res.sessions_ended, 1, 'the device checked 3 days ago ends now');
    assert.ok(end(s2.id) <= Date.now());
    assert.equal((await f.call('/api/user/verify', { headers: { cookie: s2 } })).status, 401);
    assert.ok(Math.abs(end(s1.id) - (Date.now() + 2 * day)) < 60e3);
  } finally { f.sqlite.close(); }
});

test('Risk: suspicious activity raises an orange alert and email; administrators see scores and can pause functions', async () => {
  const f = await fixture();
  try {
    const owner = await f.session('user-1', 'password');
    const ago = new Date(Date.now() - 60e3).toISOString();
    for (let i = 0; i < 3; i++) f.sqlite.prepare("INSERT INTO auth_audit_logs (id, user_id, event_type, success, created_at) VALUES (?, 'user-1', 'reauth_failed', 0, ?)").run(crypto.randomUUID(), ago);
    // Automated client (+30) after repeated failed identity checks (+20): elevated.
    const changed = await f.post('/v2/mfa/methods', { email_otp: true }, owner, { 'user-agent': 'Mozilla/5.0 HeadlessChrome/140.0' });
    assert.equal(changed.status, 200, 'elevated risk alone does not block a session that just proved who it is');
    const event = f.sqlite.prepare("SELECT score, level FROM risk_events WHERE user_id = 'user-1'").get() as any;
    assert.deepEqual([event.score, event.level], [50, 'elevated']);
    const alert = f.sqlite.prepare("SELECT severity FROM account_security_alerts WHERE user_id = 'user-1'").get() as any;
    assert.equal(alert.severity, 'warning');
    await Promise.all(f.pending);
    const mail = f.sent.find(m => m.to === 'sample@example.invalid' && /Security warning/.test(m.text));
    assert.ok(mail, 'the user is emailed');
    assert.doesNotMatch(mail!.text, /\b50\b|score/i, 'the email never shows the score');

    const feed = await (await f.call('/api/account/notifications', { headers: { cookie: owner } })).json() as any;
    assert.equal(feed.items[0].severity, 'warning');
    assert.equal(feed.unread_count, 1);
    assert.ok(!JSON.stringify(feed).includes('"score"'));

    const overview = await (await f.call('/admin/risk/overview', { headers: f.admin })).json() as any;
    assert.deepEqual([overview.users[0].user_id, overview.users[0].score, overview.users[0].level], ['user-1', 50, 'elevated']);

    const pause = await f.call('/admin/risk/users/user-1/restriction', { method: 'POST', headers: { ...f.admin, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ restriction: 'sensitive', reason: 'Investigating automated access' }) });
    assert.equal(pause.status, 200);
    const blocked = await f.post('/v2/mfa/methods', { email_otp: false }, owner);
    assert.equal(blocked.status, 423);
    assert.equal((await blocked.json() as any).code, 'action_restricted');
  } finally { await Promise.allSettled(f.pending); f.sqlite.close(); }
});
