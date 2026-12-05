CREATE TABLE auth_app_storage (
    app_id TEXT PRIMARY KEY REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
    policy_id TEXT NOT NULL,
    registry_version INTEGER NOT NULL CHECK(registry_version >= 1),
    protocol_version INTEGER NOT NULL CHECK(protocol_version >= 1),
    sdk_version TEXT,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);

CREATE TABLE auth_app_integration_checks (
    app_id TEXT PRIMARY KEY REFERENCES apps(app_id) ON DELETE CASCADE,
    checked_at INTEGER NOT NULL,
    checked_by TEXT NOT NULL,
    report_json TEXT NOT NULL CHECK(json_valid(report_json))
);

CREATE TABLE auth_app_storage_outbox (
    app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
    registry_version INTEGER NOT NULL,
    config_json TEXT NOT NULL CHECK(json_valid(config_json)),
    delivered_at INTEGER,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(app_id,registry_version)
);

CREATE TRIGGER auth_app_storage_new AFTER INSERT ON auth_app_storage
BEGIN
    INSERT INTO auth_app_storage_outbox(app_id,registry_version,config_json) VALUES(NEW.app_id,NEW.registry_version,
      json_object('app_id',NEW.app_id,'registry_version',NEW.registry_version,'policy_id',NEW.policy_id,
        'protocol_version',NEW.protocol_version,'enabled',NEW.enabled));
END;

CREATE TRIGGER auth_app_storage_changed AFTER UPDATE ON auth_app_storage
BEGIN
    INSERT INTO auth_app_storage_outbox(app_id,registry_version,config_json) VALUES(NEW.app_id,NEW.registry_version,
      json_object('app_id',NEW.app_id,'registry_version',NEW.registry_version,'policy_id',NEW.policy_id,
        'protocol_version',NEW.protocol_version,'enabled',NEW.enabled));
END;
