const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function getKey(secret: string) {
  if (!secret) throw new Error('Email job encryption key is not configured');
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('Aryuki AuthCenter V2'),
    info: encoder.encode('email-job-payload-v1'),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export async function sealEmailJob(secret: string, id: string, payload: Record<string, unknown>) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await getKey(secret);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(id) }, key,
    encoder.encode(JSON.stringify(payload)));
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

export async function openEmailJob(secret: string, id: string, stored: string) {
  const [version, iv, ciphertext, extra] = stored.split('.');
  if (version !== 'v1' || !iv || !ciphertext || extra !== undefined) throw new Error('Invalid email job payload');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv), additionalData: encoder.encode(id) },
    await getKey(secret), fromBase64(ciphertext));
  return JSON.parse(decoder.decode(plaintext));
}
