-- V2.4 Plus MFA methods. Additive only: TOTP enrollment remains the MFA anchor (recovery codes are issued with it);
-- Email OTP and Passkey become additional selectable second-factor methods the user opts into.
CREATE TABLE auth_mfa_methods (
  user_id TEXT PRIMARY KEY REFERENCES auth_mfa_totp(user_id) ON DELETE CASCADE,
  email_otp INTEGER NOT NULL DEFAULT 0 CHECK(email_otp IN (0,1)),
  passkey INTEGER NOT NULL DEFAULT 0 CHECK(passkey IN (0,1)),
  updated_at INTEGER NOT NULL
);

-- One Email OTP per MFA challenge. Only an HMAC of the code is stored; the row dies with the challenge.
CREATE TABLE auth_mfa_email_codes (
  challenge_hash TEXT PRIMARY KEY REFERENCES auth_mfa_challenges(challenge_hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sends INTEGER NOT NULL DEFAULT 1,
  last_sent_at INTEGER NOT NULL
);

-- Per-user hourly cap on MFA email sends, independent of the per-challenge resend limit.
CREATE TABLE auth_mfa_email_sends (
  user_id TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
  window INTEGER NOT NULL,
  sends INTEGER NOT NULL
);

-- WebAuthn challenge for a Passkey used as a second factor (distinct from primary Passkey login).
CREATE TABLE auth_mfa_passkey_challenges (
  challenge_hash TEXT PRIMARY KEY REFERENCES auth_mfa_challenges(challenge_hash) ON DELETE CASCADE,
  webauthn_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Records which method completed the second factor, for amr reporting (otp/hwk/swk + mfa).
ALTER TABLE auth_sessions ADD COLUMN mfa_method TEXT;
