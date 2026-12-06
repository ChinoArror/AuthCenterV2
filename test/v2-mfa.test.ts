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
  for (const file of ['0001_auth_base.sql', '0002_disallow_plain_password.sql', '0003_app_sessions.sql', '0005_mfa.sql', '0011_mfa_methods.sql', '0013_email_delivery.sql']) {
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
    EMAIL_TEST_ADAPTER: { allowReservedRecipients: true, async send(message: any) { sent.push({ to: message.to, text: message.text }); } },
  };
  const secret = crypto.getRandomValues(new Uint8Array(20));
  sqlite.prepare("INSERT INTO users(uuid, username, name, password_hash, email, email_verified) VALUES ('user-1','sample','Sample','unused','sample@example.invalid',1)").run();
  sqlite.prepare('INSERT INTO auth_mfa_totp VALUES (?, ?, 0)').run('user-1', await sealEmailJob(mfaSecret, 'totp:user-1', { secret: base64url.encode(secret) }));
  sqlite.prepare('INSERT INTO auth_mfa_recovery VALUES (?, ?)').run('user-1', await digest('A'.repeat(22)));
  const totp = () => totpAtStep(secret, Math.floor(Date.now() / 30000));
  const pending: Promise<unknown>[] = [];
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(origin + path, init), env as any,
    { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as any);
  const post = (path: string, body: object, cookie: string) => call(path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin, cookie },
  });
  const challenge = async () => {
    const token = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
    sqlite.prepare('INSERT INTO auth_mfa_challenges VALUES (?, ?, ?, NULL, ?)').run(await digest(token), 'user-1', 'auth-center', Math.floor(Date.now() / 1000) + 300);
    return '__Host-aryuki_mfa=' + token;
  };
  const session = async () => {
    const expires = new Date(Date.now() + 3600e3).toISOString();
    const id = crypto.randomUUID();
    sqlite.prepare("INSERT INTO auth_sessions(id,user_id,refresh_token_hash,created_at,expires_at,mfa_verified) VALUES (?,'user-1','placeholder',?,?,1)").run(id, new Date().toISOString(), expires);
    sqlite.prepare("INSERT INTO user_sessions(session_id,uuid,username,expires_at) VALUES (?,'user-1','sample',?)").run(id, expires);
    return 'sso_session=' + await generateJWT({ uuid: 'user-1', sub: 'user-1', session_id: id, session_kind: 'durable' }, env.JWT_SECRET, 1);
  };
  return { sqlite, call, post, challenge, session, sent, pending, totp };
}

test('Email OTP is an opt-in second factor: rate limited, single use, and recorded on the session', async () => {
  const f = await fixture();
  try {
    let cookie = await f.challenge();
    assert.deepEqual((await (await f.call('/v2/mfa/challenge', { headers: { cookie } })).json() as any).methods, ['totp', 'recovery']);
    assert.equal((await f.post('/v2/mfa/challenge/email', {}, cookie)).status, 409, 'not offered until enabled');

    const owner = await f.session();
    assert.equal((await f.post('/v2/mfa/methods', { method: 'recovery', code: 'A'.repeat(22), email_otp: true }, owner)).status, 400,
      'recovery codes cannot change factors');
    const enabled = await f.post('/v2/mfa/methods', { method: 'totp', code: await f.totp(), email_otp: true }, owner);
    assert.equal(enabled.status, 200);
    assert.equal((await f.post('/v2/mfa/methods', { method: 'totp', code: await f.totp(), passkey: true }, owner)).status, 400, 'TOTP step replay refused');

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
    const owner = await f.session();
    const status = await (await f.call('/v2/mfa/status', { headers: { cookie: owner } })).json() as any;
    assert.equal(status.recovery_remaining, 1);
    assert.equal(status.email_otp, false);
    const regenerated = await f.post('/v2/mfa/recovery-codes/regenerate', { method: 'totp', code: await f.totp() }, owner);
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
    const owner = await f.session();
    assert.equal((await f.post('/v2/mfa/methods', { method: 'totp', code: await f.totp(), passkey: true }, owner)).status, 409);
    f.sqlite.prepare("INSERT INTO auth_mfa_methods VALUES ('user-1', 0, 1, 0)").run();
    const cookie = await f.challenge();
    assert.deepEqual((await (await f.call('/v2/mfa/challenge', { headers: { cookie } })).json() as any).methods, ['totp', 'recovery'],
      'passkey not offered without a registered credential');
    assert.equal((await f.post('/v2/mfa/challenge', { method: 'passkey', response: { id: 'unknown' } }, cookie)).status, 400);
  } finally { f.sqlite.close(); }
});
