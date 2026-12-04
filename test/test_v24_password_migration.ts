import assert from 'node:assert/strict';
import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import test from 'node:test';
import { promisify } from 'node:util';
import { preparePasswordMigration } from '../src/v2/passwordMigration';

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
