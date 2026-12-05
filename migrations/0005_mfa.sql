ALTER TABLE auth_sessions ADD COLUMN mfa_verified INTEGER NOT NULL DEFAULT 0;

CREATE TABLE auth_mfa_totp (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  sealed_key TEXT NOT NULL,
  last_step INTEGER NOT NULL
);
CREATE TABLE auth_mfa_recovery (
  user_id TEXT NOT NULL REFERENCES auth_mfa_totp(user_id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  PRIMARY KEY (user_id,code_hash)
);
CREATE TABLE auth_mfa_enrollments (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  enrollment_id TEXT NOT NULL UNIQUE,
  sealed_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  verified_step INTEGER
);
CREATE TABLE auth_mfa_challenges (
  challenge_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_mfa_totp(user_id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  callback_url TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_mfa_challenges_expiry ON auth_mfa_challenges(expires_at);
CREATE TABLE auth_mfa_attempts (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  window INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);

CREATE TRIGGER enforce_auth_session_mfa BEFORE INSERT ON auth_sessions
WHEN NEW.mfa_verified <> 1 AND EXISTS (SELECT 1 FROM auth_mfa_totp WHERE user_id = NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'second factor required'); END;
