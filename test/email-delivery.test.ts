import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { consumeEmailQueue, enqueueEmail, retryPendingEmailJobs } from '../src/emailAuthFeature';
import { undeliverableRecipient } from '../src/emailDelivery';

// Isolated adapter only: these tests never reach a real mail provider.
function fixture(fail?: (to: string) => string | undefined) {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_auth_base.sql', '0013_email_delivery.sql', '0017_email_sender.sql']) sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const db = {
    prepare(sql: string) {
      let args: any[] = [];
      const statement = {
        bind(...values: any[]) { args = values; return statement; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async run() { return { meta: { changes: sqlite.prepare(sql).run(...args).changes } }; },
      };
      return statement;
    },
  };
  const sent: any[] = [];
  const queued: any[] = [];
  const env: any = {
    DB: db, JWT_SECRET: 'fixture-email-key', PUBLIC_BASE_URL: 'https://accounts.example.invalid',
    EMAIL_TEST_ADAPTER: { async send(message: any) { const code = fail?.(message.to); if (code) throw Object.assign(new Error(code), { code }); sent.push(message); } },
  };
  const pending: Promise<unknown>[] = [];
  const c: any = { env, executionCtx: { waitUntil: (p: Promise<unknown>) => { pending.push(p); } } };
  const flush = () => Promise.all(pending.splice(0));
  const job = (id: string) => sqlite.prepare('SELECT * FROM email_jobs WHERE id = ?').get(id) as any;
  return { sqlite, env, c, sent, queued, job, flush };
}

test('reserved test domains are never contacted', async () => {
  assert.equal(undeliverableRecipient('cutover-fixture@example.invalid'), 'reserved_domain');
  assert.equal(undeliverableRecipient('someone@example.com'), 'reserved_domain');
  assert.equal(undeliverableRecipient('person@gmail.com'), '');
  const f = fixture();
  const id = await enqueueEmail(f.c, 'cutover-fixture@example.invalid', 'new_device_login', { username: 'x' });
  assert.equal(f.job(id).status, 'suppressed');
  assert.equal(f.job(id).payload, '{}');
  assert.equal(f.sent.length, 0);
});

test('a provider suppression is recorded once and blocks every later send', async () => {
  const f = fixture(to => to === 'gone@gmail.com' ? 'E_RECIPIENT_SUPPRESSED' : undefined);
  const first = await enqueueEmail(f.c, 'gone@gmail.com', 'new_device_login', { username: 'x' });
  await f.flush();
  assert.equal(f.job(first).status, 'suppressed');
  const row = f.sqlite.prepare('SELECT email_hint, reason FROM email_suppressions').get() as any;
  assert.deepEqual({ ...row }, { email_hint: 'g•••@gmail.com', reason: 'E_RECIPIENT_SUPPRESSED' });
  const second = await enqueueEmail(f.c, 'GONE@gmail.com', 'password_changed', { username: 'x' });
  assert.equal(f.job(second).status, 'suppressed');
  assert.equal(f.sent.length, 0);
});

test('rate limits back off and resend only when due; English subject and sender', async () => {
  let limited = true;
  const f = fixture(() => limited ? 'E_RATE_LIMIT_EXCEEDED' : undefined);
  const id = await enqueueEmail(f.c, 'person@gmail.com', 'new_device_login', { username: 'x' });
  await f.flush();
  assert.equal(f.job(id).status, 'pending');
  assert.ok(Date.parse(f.job(id).next_attempt_at) > Date.now());
  limited = false;
  f.sqlite.prepare("UPDATE email_jobs SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 120_000).toISOString(), id);
  assert.equal(await retryPendingEmailJobs(f.env), 0, 'not due yet');
  f.sqlite.prepare("UPDATE email_jobs SET next_attempt_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), id);
  assert.equal(await retryPendingEmailJobs(f.env), 1);
  assert.equal(f.job(id).status, 'sent');
  assert.equal(f.sent[0].subject, 'New device sign-in - Auth Center');
  assert.equal(f.sent[0].from.name, 'Auth Center');
  assert.doesNotMatch(f.sent[0].text, /Expires in/);
});

test('dedupe keys return the original job; queue dispatch and dead letters', async () => {
  const f = fixture();
  f.env.EMAIL_QUEUE = { async send(body: any) { f.queued.push(body); } };
  const a = await enqueueEmail(f.c, 'person@gmail.com', 'app_notice', { title: 'Storage almost full', body: 'You used 90%.' }, '', { dedupeKey: 'billing:n1', senderName: 'Aryuki Billing' });
  const b = await enqueueEmail(f.c, 'person@gmail.com', 'app_notice', { title: 'Storage almost full', body: 'You used 90%.' }, '', { dedupeKey: 'billing:n1' });
  assert.equal(a, b);
  assert.deepEqual(f.queued, [{ job_id: a }]);
  const acks: string[] = [];
  await consumeEmailQueue({ queue: 'auth-email-delivery', messages: [{ body: { job_id: a }, ack: () => acks.push('ack') }] }, f.env);
  assert.equal(f.job(a).status, 'sent');
  assert.equal(f.sent[0].subject, 'Storage almost full - Aryuki Billing');
  assert.equal(f.sent[0].from.name, 'Aryuki Billing');
  const c2 = await enqueueEmail(f.c, 'other@gmail.com', 'password_changed', { username: 'x' });
  await consumeEmailQueue({ queue: 'auth-email-dlq', messages: [{ body: { job_id: c2 }, ack: () => acks.push('ack') }] }, f.env);
  assert.equal(f.job(c2).status, 'dead_letter');
  assert.equal(acks.length, 2);
});
