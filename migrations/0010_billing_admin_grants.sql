CREATE VIEW auth_v2_central_devices AS
SELECT id,user_id,expires_at,revoked_at,'user' AS device_kind FROM auth_sessions
UNION ALL
SELECT id,'admin',expires_at,revoked_at,'admin' FROM admin_auth_sessions;

ALTER TABLE auth_v2_codes RENAME TO old_v2_codes;
ALTER TABLE auth_v2_refresh_uses RENAME TO old_v2_refresh_uses;
ALTER TABLE auth_v2_grants RENAME TO old_v2_grants;

CREATE TABLE auth_v2_codes (
  code_hash TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, consumed_by TEXT UNIQUE,
  device_kind TEXT NOT NULL DEFAULT 'user' CHECK(device_kind='user' OR (device_kind='admin' AND app_id='billing'))
);
CREATE TABLE auth_v2_grants (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, refresh_hash TEXT NOT NULL, rotation_id TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER,
  device_kind TEXT NOT NULL DEFAULT 'user' CHECK(device_kind='user' OR (device_kind='admin' AND app_id='billing'))
);
CREATE TABLE auth_v2_refresh_uses (
  grant_id TEXT NOT NULL REFERENCES auth_v2_grants(id) ON DELETE CASCADE,
  old_hash TEXT NOT NULL, request_id TEXT NOT NULL, response_ciphertext TEXT, response_expires_at INTEGER NOT NULL,
  PRIMARY KEY(grant_id,old_hash), UNIQUE(grant_id,request_id)
);
INSERT INTO auth_v2_codes SELECT *, 'user' FROM old_v2_codes;
INSERT INTO auth_v2_grants SELECT *, 'user' FROM old_v2_grants;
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
