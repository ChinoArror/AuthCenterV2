import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

test('migrated Auth V2 schema refuses plaintext inserts and updates', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of ['0001_auth_base.sql','0002_disallow_plain_password.sql']) {
      db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
    }
    const insert = db.prepare('INSERT INTO users(uuid,username,name,password_hash,password_plain) VALUES (?,?,?,?,?)');
    assert.throws(() => insert.run('one','one','One','fixture-hash','synthetic-plain'), /Plain credentials/);
    insert.run('two','two','Two','fixture-hash',null);
    assert.throws(() => db.prepare('UPDATE users SET password_plain = ? WHERE uuid = ?').run('synthetic-plain','two'), /Plain credentials/);
    assert.equal(db.prepare("SELECT password_plain FROM users WHERE uuid = 'two'").get().password_plain, null);
  } finally {
    db.close();
  }
});
