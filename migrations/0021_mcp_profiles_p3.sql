-- App profiles (icon, homepage, privacy policy, terms), AI client icons, and MCP phase 3 (personal tokens, DCR,
-- revocation events). Additive only.

CREATE TABLE IF NOT EXISTS app_profiles (
  app_id TEXT PRIMARY KEY REFERENCES apps(app_id) ON DELETE CASCADE,
  icon_png TEXT,
  icon_key TEXT,
  homepage_url TEXT,
  privacy_url TEXT,
  terms_url TEXT,
  description TEXT,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE oauth_known_clients ADD COLUMN icon_png TEXT;
ALTER TABLE oauth_known_clients ADD COLUMN icon_key TEXT;
ALTER TABLE oauth_known_clients ADD COLUMN logo_source_url TEXT;
-- logo_uri published in the vendors' own client metadata documents (official vendor metadata). Imported once by the
-- scheduled job; administrators can replace any icon by uploading a PNG.
UPDATE oauth_known_clients SET logo_source_url='https://persistent.oaistatic.com/sonic/misc/openai-logo.png' WHERE client_id='https://chatgpt.com/oauth/client.json';
UPDATE oauth_known_clients SET logo_source_url='https://code.visualstudio.com/assets/branding/code-stable.png' WHERE client_id='https://vscode.dev/oauth/client-metadata.json';

ALTER TABLE mcp_grants ADD COLUMN token_hash TEXT;
ALTER TABLE mcp_grants ADD COLUMN token_prefix TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mcp_grants_token ON mcp_grants(token_hash) WHERE token_hash IS NOT NULL;

ALTER TABLE mcp_resources ADD COLUMN events_url TEXT;

CREATE TABLE IF NOT EXISTS oauth_dcr_registrations (
  client_id TEXT PRIMARY KEY REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  ip_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_dcr_ip ON oauth_dcr_registrations(ip_hash, created_at);

CREATE TABLE IF NOT EXISTS mcp_revocation_outbox (
  event_id TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  grant_version INTEGER NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('grant_revoked','grant_suspended','grant_narrowed','client_blocked')),
  not_after INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  delivered_at INTEGER
);
CREATE INDEX IF NOT EXISTS mcp_revocation_pending ON mcp_revocation_outbox(delivered_at, next_attempt_at);

-- Pseudo-client that owns personal MCP tokens (grants of kind 'manual'); it has no redirect URIs and cannot authorize.
INSERT OR IGNORE INTO oauth_clients (client_id, registration, application_type, claimed_name, token_auth_method, metadata_json, metadata_hash, created_at)
VALUES ('personal-token', 'pre', 'native', 'Personal MCP token', 'none', '{}', 'builtin', unixepoch());
