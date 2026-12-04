import assert from 'node:assert/strict';
import fs from 'node:fs';

for (const file of ['src/emailAuthFeature.ts','src/index.ts']) {
  const source = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(source, /password_plain\s*=\s*\?/);
  assert.doesNotMatch(source, /password_plain:\s*user\.password_plain/);
  assert.doesNotMatch(source, /SELECT [^\n'`]*\bpassword_plain\b/);
}

console.log('Legacy Auth routes do not return or update plaintext passwords.');
