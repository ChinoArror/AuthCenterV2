/**
 * Email delivery policy shared by the outbox, the queue consumer and the cron sweep.
 *
 * - Recipients that can never receive mail (reserved test domains) or that the provider rejected as suppressed or not
 *   allowed are recorded once in `email_suppressions` and never contacted again until an administrator releases them.
 * - Provider rate limits are transient and retried with backoff; anything that may already have been delivered is
 *   marked `delivery_unknown` and never re-sent automatically (no duplicate codes or links).
 * - Tests use an isolated adapter (`env.EMAIL_TEST_ADAPTER`) so no real message is ever sent outside production.
 */
export type EmailMessage = { to: string; from: { email: string; name: string }; subject: string; html: string; text: string };
export type EmailAdapter = { send(message: EmailMessage): Promise<unknown>; allowReservedRecipients?: boolean };

/** Production uses the Cloudflare Email binding; tests and local runs must inject an isolated adapter. */
export function emailAdapter(env: any): EmailAdapter | null {
  if (env?.EMAIL_TEST_ADAPTER?.send) return env.EMAIL_TEST_ADAPTER;
  if (env?.ENVIRONMENT !== 'production') return null;
  return env?.EMAIL?.send ? env.EMAIL : null;
}

const reservedSuffixes = ['.invalid', '.test', '.example', '.localhost', '.local', '.internal'];
const reservedDomains = new Set(['example.com', 'example.net', 'example.org', 'localhost']);

/** Addresses that can never receive mail: sending to them only harms the sender reputation. */
export function undeliverableRecipient(email: string) {
  const at = email.lastIndexOf('@');
  if (at < 1) return 'invalid_address';
  const domain = email.slice(at + 1).toLowerCase();
  if (!domain.includes('.') || reservedDomains.has(domain) || reservedSuffixes.some(suffix => domain.endsWith(suffix))) return 'reserved_domain';
  return '';
}

/** Provider error codes that mean "this recipient must not be contacted again". */
export const suppressingErrors = new Set(['E_RECIPIENT_SUPPRESSED', 'E_RECIPIENT_NOT_ALLOWED']);
/** Provider error codes that are temporary: retry later with backoff. */
export const transientErrors = new Set(['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED']);
/** Permanent failures that are not about the recipient (fix the message or configuration, then retry by hand). */
export const permanentErrors = new Set(['E_VALIDATION_ERROR', 'E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_PLAN_RESTRICTED', 'E_CONTENT_TOO_LARGE']);

export const maxEmailAttempts = 5;
const backoffSeconds = [60, 300, 1800, 7200, 21600];
export function nextAttemptAt(attempts: number, now = Date.now()) {
  return new Date(now + backoffSeconds[Math.min(Math.max(attempts - 1, 0), backoffSeconds.length - 1)] * 1000).toISOString();
}

export async function emailHash(env: any, email: string) {
  const data = new TextEncoder().encode(`email-suppression:${env?.PASSWORD_PEPPER || ''}:${email.trim().toLowerCase()}`);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), b => b.toString(16).padStart(2, '0')).join('');
}

/** "r•••@icloud.com": enough for an administrator to recognise the address without storing it in clear. */
export function emailHint(email: string) {
  const [local, domain] = [email.slice(0, email.lastIndexOf('@')), email.slice(email.lastIndexOf('@') + 1)];
  return `${local.slice(0, 1) || '?'}•••@${domain.toLowerCase()}`;
}

export async function isSuppressed(env: any, email: string) {
  // Only the isolated test adapter may opt in to reserved test domains; production never has it.
  if (undeliverableRecipient(email) && !env?.EMAIL_TEST_ADAPTER?.allowReservedRecipients) return true;
  const row = await env.DB.prepare('SELECT 1 AS hit FROM email_suppressions WHERE email_hash = ? AND released_at IS NULL')
    .bind(await emailHash(env, email)).first().catch(() => null);
  return Boolean(row?.hit);
}

export async function suppressRecipient(env: any, email: string, reason: string, source: string) {
  const now = new Date().toISOString();
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  await env.DB.prepare(`INSERT INTO email_suppressions (email_hash, email_hint, email_domain, reason, source, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email_hash) DO UPDATE SET hits = hits + 1, last_seen_at = excluded.last_seen_at, reason = excluded.reason,
      released_at = NULL, released_by = NULL`)
    .bind(await emailHash(env, email), emailHint(email), domain, reason, source, now, now).run();
}
