-- V2.4 trust-based re-verification, method-based 2-Step Verification, risk assessment, administrator MFA and
-- conditional human verification.
--
-- 2-Step Verification no longer requires an authenticator app: it is turned on with at least one configured method
-- (authenticator, passkey or email code). The anchor moves from auth_mfa_totp to auth_mfa_state. Tables that referenced
-- auth_mfa_totp are rebuilt to reference users instead; their rows are copied. MFA challenges are transient (5 minutes)
-- and are recreated empty. Recovery: restore the D1 Time Travel bookmark taken immediately before this migration.
PRAGMA defer_foreign_keys = on;

-- 1. 2-Step Verification state: one row while it is on.
CREATE TABLE auth_mfa_state (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  enabled_at INTEGER NOT NULL
);
INSERT INTO auth_mfa_state (user_id, enabled_at) SELECT user_id, unixepoch() FROM auth_mfa_totp;

-- When the authenticator was added (NULL for authenticators enrolled before this migration).
ALTER TABLE auth_mfa_totp ADD COLUMN created_at INTEGER;

-- 2. Recovery codes and method preferences belong to the user, not to the authenticator.
CREATE TABLE auth_mfa_recovery_v15 (
  user_id TEXT NOT NULL REFERENCES users(uuid) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);
INSERT INTO auth_mfa_recovery_v15 (user_id, code_hash) SELECT user_id, code_hash FROM auth_mfa_recovery;
DROP TABLE auth_mfa_recovery;
ALTER TABLE auth_mfa_recovery_v15 RENAME TO auth_mfa_recovery;

CREATE TABLE auth_mfa_methods_v15 (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  email_otp INTEGER NOT NULL DEFAULT 0 CHECK(email_otp IN (0,1)),
  passkey INTEGER NOT NULL DEFAULT 1 CHECK(passkey IN (0,1)),
  updated_at INTEGER NOT NULL
);
INSERT INTO auth_mfa_methods_v15 (user_id, email_otp, passkey, updated_at) SELECT user_id, email_otp, passkey, updated_at FROM auth_mfa_methods;
DROP TABLE auth_mfa_methods;
ALTER TABLE auth_mfa_methods_v15 RENAME TO auth_mfa_methods;

-- 3. Pending sign-in challenges (transient). user_id is 'admin' for the administrator, so it carries no foreign key.
DROP TABLE auth_mfa_email_codes;
DROP TABLE auth_mfa_passkey_challenges;
DROP TABLE auth_mfa_challenges;
CREATE TABLE auth_mfa_challenges (
  challenge_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  callback_url TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_mfa_challenges_expiry ON auth_mfa_challenges(expires_at);
CREATE TABLE auth_mfa_email_codes (
  challenge_hash TEXT PRIMARY KEY REFERENCES auth_mfa_challenges(challenge_hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sends INTEGER NOT NULL DEFAULT 1,
  last_sent_at INTEGER NOT NULL
);
CREATE TABLE auth_mfa_passkey_challenges (
  challenge_hash TEXT PRIMARY KEY REFERENCES auth_mfa_challenges(challenge_hash) ON DELETE CASCADE,
  webauthn_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 4. The database still refuses a session without a second factor while 2-Step Verification is on.
DROP TRIGGER IF EXISTS enforce_auth_session_mfa;
CREATE TRIGGER enforce_auth_session_mfa BEFORE INSERT ON auth_sessions
WHEN NEW.mfa_verified <> 1 AND EXISTS (SELECT 1 FROM auth_mfa_state WHERE user_id = NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'second factor required'); END;

-- 5. Re-verification ("Verify it's you"): the latest proof per central session (user or administrator session).
CREATE TABLE auth_session_verifications (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  method TEXT NOT NULL,
  verified_at INTEGER NOT NULL
);
CREATE INDEX auth_session_verifications_user ON auth_session_verifications(user_id);
-- One pending passkey or email challenge per session.
CREATE TABLE auth_reauth_challenges (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('passkey','email')),
  value TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sends INTEGER NOT NULL DEFAULT 1,
  last_sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 6. Risk assessment. Scores are internal: shown only to administrators.
CREATE TABLE risk_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  event TEXT NOT NULL,
  score INTEGER NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('low','elevated','high')),
  signals TEXT NOT NULL,
  context TEXT NOT NULL,
  ai_score INTEGER,
  ai_summary TEXT,
  ai_status TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX risk_events_user_time ON risk_events(user_id, created_at);
CREATE INDEX risk_events_time ON risk_events(created_at);
CREATE TABLE risk_user_state (
  user_id TEXT PRIMARY KEY,
  restriction TEXT NOT NULL DEFAULT 'none' CHECK(restriction IN ('none','sensitive','apps','all')),
  restriction_reason TEXT,
  restricted_by TEXT,
  restricted_at INTEGER,
  reviewed_at INTEGER,
  user_alerted_at INTEGER,
  user_alert_level TEXT,
  admin_alerted_at INTEGER
);

-- 7. Security alerts shown in the user's notifications (orange = warning, red = critical).
CREATE TABLE account_security_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('warning','critical')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX account_security_alerts_user ON account_security_alerts(user_id, created_at);

-- 8. Administrator authenticator app (second step after the administrator password).
CREATE TABLE admin_mfa_totp (
  id TEXT PRIMARY KEY CHECK(id = 'admin'),
  sealed_key TEXT NOT NULL,
  last_step INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE admin_mfa_enrollments (
  id TEXT PRIMARY KEY CHECK(id = 'admin'),
  session_id TEXT NOT NULL,
  sealed_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 9. Attempt counters for conditional human verification (per IP hash or account, per scope and hour).
CREATE TABLE auth_attempt_counters (
  key TEXT PRIMARY KEY,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL
);
