import { generateSalt, verifyPassword } from './auth';

const algorithm = 'pbkdf2-sha256';
const iterations = 100_000;
const encoder = new TextEncoder();

async function derive(password: string, pepper: string, salt: string, rounds: number) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(`${password}:${pepper}`), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', salt: encoder.encode(salt), iterations: rounds, hash: 'SHA-256',
  }, key, 256);
  return Array.from(new Uint8Array(bits), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createVersionedPasswordHash(password: string, pepper: string) {
  if (!pepper) throw new Error('Password configuration unavailable');
  const salt = generateSalt();
  const hash = await derive(password, pepper, salt, iterations);
  return { hash: `${algorithm}$${iterations}$${salt}$${hash}`, algorithm };
}

export async function verifyVersionedPassword(password: string, pepper: string, stored?: string | null, legacySalt?: string | null, legacyHash?: string | null) {
  if (typeof password !== 'string') return false;
  const effective = stored || legacyHash;
  if (effective?.startsWith(algorithm + '$')) {
    const fields = /^pbkdf2-sha256\$(\d{1,7})\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(effective);
    if (!pepper || !fields) return false;
    const [, rounds, salt, hash] = fields;
    if (+rounds < iterations || +rounds > 500_000) return false;
    const computed = await derive(password, pepper, salt, Number(rounds));
    let difference = 0;
    for (let offset = 0; offset < hash.length; offset++) difference |= hash.charCodeAt(offset) ^ computed.charCodeAt(offset);
    return difference === 0;
  }
  return Boolean(legacySalt && legacyHash && await verifyPassword(password, legacySalt, legacyHash));
}

export async function replacePassword(db: any, uuid: string, password: string, pepper: string, keepSessionId?: string) {
  const { hash, algorithm } = await createVersionedPasswordHash(password,pepper);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare("UPDATE users SET password_hash=?, password_salt='', password_plain=NULL, updated_at=? WHERE uuid=?").bind(hash,now,uuid),
    db.prepare(`INSERT INTO user_credentials(user_id,password_hash,password_algo,password_updated_at)
      SELECT uuid,?,?,? FROM users WHERE uuid=? ON CONFLICT(user_id) DO UPDATE SET
        password_hash=excluded.password_hash,password_algo=excluded.password_algo,password_updated_at=excluded.password_updated_at,
        failed_login_count=0,locked_until=NULL`).bind(hash,algorithm,now,uuid),
    db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL').bind(now,uuid,keepSessionId || ''),
    db.prepare('UPDATE user_sessions SET revoked_at=? WHERE uuid=? AND session_id<>? AND revoked_at IS NULL').bind(now,uuid,keepSessionId || ''),
  ]);
}
