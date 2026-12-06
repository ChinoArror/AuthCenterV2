-- V2.4 email delivery: suppression list, retry schedule, queue dispatch and dead-letter state. Additive only.
CREATE TABLE IF NOT EXISTS email_suppressions (
    email_hash TEXT PRIMARY KEY,
    email_hint TEXT NOT NULL,
    email_domain TEXT NOT NULL,
    reason TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    hits INTEGER NOT NULL DEFAULT 1,
    released_at TEXT,
    released_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_suppressions_active ON email_suppressions(released_at, last_seen_at);

ALTER TABLE email_jobs ADD COLUMN next_attempt_at TEXT;
ALTER TABLE email_jobs ADD COLUMN dispatched_at TEXT;
ALTER TABLE email_jobs ADD COLUMN dead_lettered_at TEXT;
ALTER TABLE email_jobs ADD COLUMN dedupe_key TEXT;
ALTER TABLE email_jobs ADD COLUMN sender_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_jobs_dedupe ON email_jobs(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_jobs_due ON email_jobs(status, next_attempt_at);
