ALTER TABLE apps ADD COLUMN app_version TEXT NOT NULL DEFAULT 'legacy' CHECK(app_version IN ('legacy','v2'));
ALTER TABLE apps ADD COLUMN converted_at INTEGER;
UPDATE apps SET app_version='v2',converted_at=unixepoch() WHERE app_id='billing';

CREATE TABLE app_version_commands (
  app_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK(action IN ('register','convert','update')),
  revision INTEGER NOT NULL CHECK(revision>0),
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  service_hash TEXT,
  actor TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','applied')),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  applied_at INTEGER
);

CREATE TABLE app_version_audit (
  operation_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  revision INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL DEFAULT(unixepoch())
);

CREATE UNIQUE INDEX app_version_pending_service ON app_version_commands(service_hash)
WHERE state='pending' AND service_hash IS NOT NULL;

CREATE TRIGGER app_version_no_downgrade BEFORE UPDATE OF app_version ON apps
WHEN OLD.app_version='v2' AND NEW.app_version<>'v2'
BEGIN SELECT RAISE(ABORT,'V2 App conversion is irreversible'); END;

CREATE TRIGGER app_conversion_time_immutable BEFORE UPDATE OF converted_at ON apps
WHEN OLD.converted_at IS NOT NULL AND NEW.converted_at IS NOT OLD.converted_at
BEGIN SELECT RAISE(ABORT,'Retain the original V2 conversion time'); END;

CREATE TRIGGER v2_app_no_replacement BEFORE INSERT ON apps
WHEN EXISTS (SELECT 1 FROM apps a WHERE a.app_id=NEW.app_id AND a.app_version='v2')
BEGIN SELECT RAISE(ABORT,'Update V2 App configuration without replacing its identity'); END;

CREATE TRIGGER v2_app_id_immutable BEFORE UPDATE OF app_id ON apps
WHEN OLD.app_version='v2' AND NEW.app_id<>OLD.app_id
BEGIN SELECT RAISE(ABORT,'Retain the V2 App ID'); END;

CREATE TRIGGER v2_app_no_hard_delete BEFORE DELETE ON apps WHEN OLD.app_version='v2'
BEGIN SELECT RAISE(ABORT,'Retain V2 App identity for its history'); END;

CREATE TRIGGER v2_app_no_legacy_meter BEFORE UPDATE ON user_apps
WHEN EXISTS (SELECT 1 FROM apps a WHERE a.app_id=NEW.app_id AND a.app_version='v2')
AND (NEW.rpm_limit IS NOT OLD.rpm_limit OR NEW.rpd_limit IS NOT OLD.rpd_limit OR NEW.daily_token_limit IS NOT OLD.daily_token_limit
  OR NEW.used_tokens_today IS NOT OLD.used_tokens_today OR NEW.used_requests_today IS NOT OLD.used_requests_today
  OR NEW.last_reset_date IS NOT OLD.last_reset_date)
BEGIN SELECT RAISE(ABORT,'V2 App metering belongs to Billing'); END;

CREATE TRIGGER v2_app_no_legacy_meter_insert BEFORE INSERT ON user_apps
WHEN EXISTS (SELECT 1 FROM apps a WHERE a.app_id=NEW.app_id AND a.app_version='v2')
AND (NEW.rpm_limit IS NOT NULL OR NEW.rpd_limit IS NOT NULL OR NEW.daily_token_limit IS NOT NULL
  OR coalesce(NEW.used_tokens_today,0)<>0 OR coalesce(NEW.used_requests_today,0)<>0 OR NEW.last_reset_date IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'V2 App metering belongs to Billing'); END;
