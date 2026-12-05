import assert from 'node:assert/strict';
import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import test from 'node:test';
import { promisify } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { preparePasswordMigration } from '../src/v2/passwordMigration';
import { importLegacyIdentity, type LegacyIdentitySnapshot } from '../src/v2/legacyIdentityImport';
import { verifyVersionedPassword } from '../src/passwordKdf';

const derive = promisify(pbkdf2);
const fixturePepper = randomBytes(32).toString('hex');
const fixture = {
  uuid: 'fixture-uuid',
  sourceRevision: 'fixture-epoch-2',
  hasLocalCredential: true,
  recoveredPassword: 'Synthetic-credential-only',
  recoveryVerified: true,
};
const hashForFixture = async (password: string) => {
  const salt = randomBytes(16);
  const hash = await derive(password + ':' + fixturePepper, salt, 1000, 32, 'sha256');
  return {hash: salt.toString('hex') + '$' + hash.toString('hex'), algorithm: 'fixture-pbkdf2'};
};

test('a verified recoverable password is rederived with the new fixture pepper and preserves identity', async () => {
  const result = await preparePasswordMigration(fixture, hashForFixture);
  assert.equal(result.state, 'rehashed');
  if (result.state !== 'rehashed') return;
  assert.equal(result.userType, 'beta');
  assert.equal(result.uuid, fixture.uuid);
  assert.equal(result.sourceRevision, fixture.sourceRevision);
  const [saltHex, expectedHex] = result.hash.split('$');
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  assert(timingSafeEqual(expected, await derive(fixture.recoveredPassword + ':' + fixturePepper, salt, 1000, 32, 'sha256')));
  assert(!timingSafeEqual(expected, await derive('incorrect-value:' + fixturePepper, salt, 1000, 32, 'sha256')));
  assert(!JSON.stringify(result).includes(fixture.recoveredPassword));
});

test('missing or unconfirmed credentials require reset and OAuth-only stays separate', async () => {
  const neverHash = async () => { throw new Error('Unexpected derivation'); };
  assert.equal((await preparePasswordMigration({...fixture, recoveredPassword:null}, neverHash)).state, 'reset_required');
  assert.equal((await preparePasswordMigration({...fixture, recoveryVerified:false}, neverHash)).state, 'reset_required');
  assert.equal((await preparePasswordMigration({...fixture, hasLocalCredential:false}, neverHash)).state, 'oauth_only');
});

test('a failed derivation returns a generic error without passing through provider detail', async () => {
  await assert.rejects(
    () => preparePasswordMigration(fixture, async () => { throw new Error(fixture.recoveredPassword); }),
    {message:'V2 password derivation failed'},
  );
});

test('identity import is atomic, epoch-fenced and idempotent with the live password verifier', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const migrations = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  type Value = string | number | null;
  type Stmt = { run(): void; first<T>(): Promise<T | null>; bind(...values: Value[]): Stmt };
  const db = {
    prepare(query: string) {
      const statement = sql.prepare(query);
      function bind(...values: Value[]): Stmt {
        return { bind, run: () => { statement.run(...values); }, async first<T>() { return (statement.get(...values) ?? null) as T | null; } };
      }
      return bind();
    },
    async batch(stmts: Stmt[]) {
      sql.exec('BEGIN');
      try {
        for (const statement of stmts) statement.run();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const date = '2025-01-01T00:00:00.000Z';
  const row: LegacyIdentitySnapshot = {
    ...fixture, id: 'fixture-id', userId: 42, username: 'existing-user', displayName: 'Fixture User', email: 'user@fixture.invalid',
    emailVerified: 1, status: 'active', provider: 'email', role: 'user', cookieExpiryDays: 7, githubId: null,
    birthday: null, avatarKey: null, avatarOriginalKey: null, createdAt: date, updatedAt: date, lastLoginAt: null,
    oauth: [{ provider:'google', subject:'fixture-subject', email:null, username:null, linkedAt:date, lastLoginAt:null }],
    apps: [{ appId:'existing-app', enabled:1, role:'user', source:'legacy', overrideReason:null,
      rpm:0,rpd:null,dailyTokens:199,usedRequests:3,usedTokens:7,lastResetDate:'2025-01-01' }],
  };
  const apply = (snapshot = row, epoch = 2) => importLegacyIdentity(db, snapshot, epoch, fixturePepper);
  await assert.rejects(() => apply(), /rejected by target/);
  sql.exec("UPDATE auth_identity_authority SET state='importing',epoch=2");
  await assert.rejects(() => apply(), /rejected by target/);
  assert.equal(sql.prepare('SELECT count(*) AS value FROM users').get()?.value, 0);
  sql.exec("INSERT INTO apps(app_id,app_name,callback_url,secret_key) VALUES ('existing-app','Fixture','https://fixture.invalid/callback','fixture')");
  assert.deepEqual(await apply(), { applied:true, credentialState:'rehashed' });
  assert.deepEqual(await apply(), { applied:false, credentialState:'rehashed' });
  await assert.rejects(() => apply({...row,sourceRevision:'different'}), /revision conflict/);
  const imported = sql.prepare('SELECT * FROM users WHERE uuid=?').get(row.uuid);
  assert.equal(imported?.account_type, 'beta');
  assert.equal(imported?.password_plain, null);
  assert.equal(await verifyVersionedPassword(row.recoveredPassword!,fixturePepper,String(imported?.password_hash)),true);
  assert.equal(await verifyVersionedPassword('wrong',fixturePepper,String(imported?.password_hash)),false);
  assert.equal(sql.prepare('SELECT user_uuid FROM oauth_identities').get()?.user_uuid,row.uuid);
  const access = sql.prepare('SELECT rpm_limit,rpd_limit,daily_token_limit FROM user_apps WHERE uuid=?').get(row.uuid);
  assert.deepEqual(Object.values(access!),[0,null,199]);
  const reset = {...row, uuid:'fixture-reset',id:'reset-id',userId:43,username:'reset',email:'reset@fixture.invalid',
    recoveredPassword:null,recoveryVerified:false,oauth:[],apps:[]};
  assert.deepEqual(await apply(reset),{applied:true,credentialState:'reset_required'});
  assert.equal(sql.prepare('SELECT count(*) AS value FROM user_credentials WHERE user_id=?').get(reset.uuid)?.value,0);
  sql.exec("UPDATE auth_identity_authority SET state='v2_authoritative',epoch=3,legacy_freeze_reference='fixture-only'");
  await assert.rejects(() => apply({...reset,uuid:'late',id:'late',userId:44,username:'late',email:'late@fixture.invalid'}), /rejected by target/);
});
