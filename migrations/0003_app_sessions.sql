CREATE TABLE auth_v2_clients (
    app_id TEXT PRIMARY KEY REFERENCES apps(app_id) ON DELETE CASCADE,
    service_hash TEXT NOT NULL UNIQUE,
    access_mode TEXT NOT NULL DEFAULT 'legacy' CHECK (access_mode IN ('legacy','system')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    CHECK (access_mode <> 'system' OR app_id = 'billing')
);

CREATE TABLE auth_v2_callbacks (
    app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    PRIMARY KEY (app_id, redirect_uri)
);

CREATE TABLE auth_v2_login_intents (
    intent_hash TEXT PRIMARY KEY,
    request_path TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX auth_v2_login_intents_expiry ON auth_v2_login_intents(expires_at);

CREATE TABLE auth_v2_codes (
    code_hash TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_by TEXT UNIQUE
);
CREATE INDEX auth_v2_codes_expiry ON auth_v2_codes(expires_at);

CREATE TABLE auth_v2_grants (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES auth_v2_clients(app_id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    refresh_hash TEXT NOT NULL,
    rotation_id TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
);
CREATE INDEX auth_v2_grants_expiry ON auth_v2_grants(expires_at);

CREATE TABLE auth_v2_refresh_uses (
    grant_id TEXT NOT NULL REFERENCES auth_v2_grants(id) ON DELETE CASCADE,
    old_hash TEXT NOT NULL,
    request_id TEXT NOT NULL,
    response_ciphertext TEXT,
    response_expires_at INTEGER NOT NULL,
    PRIMARY KEY (grant_id, old_hash),
    UNIQUE (grant_id, request_id)
);
CREATE INDEX auth_v2_refresh_receipt_expiry ON auth_v2_refresh_uses(response_expires_at);
