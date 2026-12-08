-- The platform administrator has default access to every App: its V2 codes and grants are no longer limited to
-- Billing. SQLite cannot alter a CHECK constraint, so the three tables are rebuilt (same columns, all rows copied).
-- The cleanup triggers reference these tables and are dropped first, then recreated unchanged.
PRAGMA defer_foreign_keys = true;

DROP TRIGGER IF EXISTS delete_v2_user_grants;
DROP TRIGGER IF EXISTS delete_v2_admin_grants;

ALTER TABLE auth_v2_codes RENAME TO old_v2_codes;
ALTER TABLE auth_v2_refresh_uses RENAME TO old_v2_refresh_uses;
ALTER TABLE auth_v2_grants RENAME TO old_v2_grants;

CREATE TABLE auth_v2_codes (
  code_hash TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, consumed_by TEXT UNIQUE,
  device_kind TEXT NOT NULL DEFAULT 'user' CHECK(device_kind IN ('user','admin'))
);
CREATE TABLE auth_v2_grants (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, refresh_hash TEXT NOT NULL, rotation_id TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER,
  device_kind TEXT NOT NULL DEFAULT 'user' CHECK(device_kind IN ('user','admin'))
);
CREATE TABLE auth_v2_refresh_uses (
  grant_id TEXT NOT NULL REFERENCES auth_v2_grants(id) ON DELETE CASCADE,
  old_hash TEXT NOT NULL, request_id TEXT NOT NULL, response_ciphertext TEXT, response_expires_at INTEGER NOT NULL,
  PRIMARY KEY(grant_id,old_hash), UNIQUE(grant_id,request_id)
);
INSERT INTO auth_v2_codes SELECT * FROM old_v2_codes;
INSERT INTO auth_v2_grants SELECT * FROM old_v2_grants;
INSERT INTO auth_v2_refresh_uses SELECT * FROM old_v2_refresh_uses;
DROP TABLE old_v2_refresh_uses;
DROP TABLE old_v2_codes;
DROP TABLE old_v2_grants;
CREATE INDEX auth_v2_codes_expiry ON auth_v2_codes(expires_at);
CREATE INDEX auth_v2_grants_expiry ON auth_v2_grants(expires_at);
CREATE INDEX auth_v2_refresh_receipt_expiry ON auth_v2_refresh_uses(response_expires_at);

CREATE TRIGGER delete_v2_user_grants AFTER DELETE ON auth_sessions BEGIN
  DELETE FROM auth_v2_codes WHERE device_id=OLD.id AND device_kind='user';
  DELETE FROM auth_v2_grants WHERE device_id=OLD.id AND device_kind='user';
END;
CREATE TRIGGER delete_v2_admin_grants AFTER DELETE ON admin_auth_sessions BEGIN
  DELETE FROM auth_v2_codes WHERE device_id=OLD.id AND device_kind='admin';
  DELETE FROM auth_v2_grants WHERE device_id=OLD.id AND device_kind='admin';
END;
