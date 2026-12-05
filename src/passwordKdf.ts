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
  const salt = generateSalt();
  const hash = await derive(password, pepper, salt, iterations);
  return { hash: `${algorithm}$${iterations}$${salt}$${hash}`, algorithm };
}

export async function verifyVersionedPassword(password: string, pepper: string, stored?: string | null, legacySalt?: string | null, legacyHash?: string | null) {
  if (typeof password !== 'string') return false;
  const effective = stored || legacyHash;
  if (effective?.startsWith(algorithm + '$')) {
    const [, rounds, salt, hash] = effective.split('$');
    const computed = await derive(password, pepper, salt, Number(rounds) || iterations);
    return computed === hash;
  }
  return Boolean(legacySalt && legacyHash && await verifyPassword(password, legacySalt, legacyHash));
}
