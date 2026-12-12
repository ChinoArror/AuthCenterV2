-- MCP authorization (design/mcp-authorization, phases 1-2). Additive only: no existing table changes.
-- AuthCenter is the OAuth authorization server; every SubApp MCP endpoint is a protected resource.

CREATE TABLE IF NOT EXISTS oauth_known_clients (
  client_id TEXT PRIMARY KEY,
  vendor_name TEXT NOT NULL,
  product_name TEXT NOT NULL,
  client_kind TEXT NOT NULL CHECK (client_kind IN ('hosted','local')),
  official_redirect_hosts_json TEXT NOT NULL DEFAULT '[]',
  distribution_url TEXT,
  documentation_url TEXT NOT NULL,
  reauth_text_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  registration TEXT NOT NULL CHECK (registration IN ('pre','cimd','dcr')),
  application_type TEXT NOT NULL CHECK (application_type IN ('web','native')),
  claimed_name TEXT NOT NULL,
  domain TEXT,
  token_auth_method TEXT NOT NULL DEFAULT 'none' CHECK (token_auth_method IN ('none','client_secret_basic','client_secret_post','private_key_jwt')),
  secret_hash TEXT,
  trust_override TEXT CHECK (trust_override IS NULL OR trust_override IN ('first_party','blocked')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  metadata_hash TEXT NOT NULL DEFAULT '',
  metadata_fetched_at INTEGER,
  metadata_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  blocked_reason TEXT
);

CREATE TABLE IF NOT EXISTS oauth_client_redirects (
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  PRIMARY KEY (client_id, redirect_uri)
);

CREATE TABLE IF NOT EXISTS mcp_resources (
  resource_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  resource_uri TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','active','suspended','retiring','retired')),
  active_revision INTEGER,
  allow_manual_tokens INTEGER NOT NULL DEFAULT 0,
  allow_unverified_clients INTEGER NOT NULL DEFAULT 1,
  allow_critical_local INTEGER NOT NULL DEFAULT 0,
  enforce_manifest INTEGER NOT NULL DEFAULT 1,
  privacy_url TEXT,
  retire_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS mcp_resources_app ON mcp_resources(app_id);

CREATE TABLE IF NOT EXISTS mcp_manifest_revisions (
  resource_id TEXT NOT NULL REFERENCES mcp_resources(resource_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  manifest_json TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  diff_json TEXT NOT NULL DEFAULT '{}',
  validation_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL CHECK (state IN ('submitted','rejected','approved','active','superseded')),
  submitted_by TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  decided_by TEXT,
  decided_at INTEGER,
  decision_note TEXT,
  PRIMARY KEY (resource_id, revision)
);

CREATE TABLE IF NOT EXISTS mcp_policies (
  scope_key TEXT PRIMARY KEY,
  access_ttl INTEGER NOT NULL,
  std_idle INTEGER NOT NULL,
  std_max INTEGER NOT NULL,
  high_idle INTEGER NOT NULL,
  high_max INTEGER NOT NULL,
  manual_max INTEGER NOT NULL,
  replay_window INTEGER NOT NULL,
  consent_reuse INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO mcp_policies (scope_key, access_ttl, std_idle, std_max, high_idle, high_max, manual_max, replay_window, consent_reuse, version, updated_by, updated_at)
VALUES ('platform', 600, 7776000, 31536000, 1209600, 7776000, 7776000, 10, 15552000, 1, 'system', unixepoch());

CREATE TABLE IF NOT EXISTS mcp_consent_requests (
  request_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_kind TEXT NOT NULL,
  client_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  request_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE TABLE IF NOT EXISTS mcp_grants (
  grant_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  user_id TEXT NOT NULL,
  identity_kind TEXT NOT NULL CHECK (identity_kind IN ('user','admin','test')),
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id),
  resource_id TEXT NOT NULL REFERENCES mcp_resources(resource_id),
  kind TEXT NOT NULL DEFAULT 'oauth' CHECK (kind IN ('oauth','manual')),
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active','suspended','expired','revoked')),
  status_reason TEXT,
  selected_duration TEXT NOT NULL,
  authorized_expires_at INTEGER NOT NULL,
  idle_timeout INTEGER NOT NULL,
  high_idle_timeout INTEGER NOT NULL,
  last_meaningful_activity_at INTEGER NOT NULL,
  last_refreshed_at INTEGER,
  policy_version INTEGER NOT NULL,
  acr TEXT NOT NULL,
  consented_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  UNIQUE (user_id, client_id, resource_id, kind, label)
);
CREATE INDEX IF NOT EXISTS mcp_grants_user ON mcp_grants(user_id, status);
CREATE INDEX IF NOT EXISTS mcp_grants_client ON mcp_grants(client_id, status);

CREATE TABLE IF NOT EXISTS mcp_grant_scopes (
  grant_id TEXT NOT NULL REFERENCES mcp_grants(grant_id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  consented_major INTEGER NOT NULL,
  high_risk INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','needs_reconsent','expired','lapsed_idle','removed')),
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (grant_id, scope)
);

CREATE TABLE IF NOT EXISTS mcp_codes (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES mcp_grants(grant_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  resource_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE TABLE IF NOT EXISTS mcp_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES mcp_grants(grant_id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('current','rotated','revoked')),
  rotated_at INTEGER,
  replay_ciphertext TEXT,
  replay_expires_at INTEGER,
  replay_count INTEGER NOT NULL DEFAULT 0,
  request_fingerprint TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_refresh_grant ON mcp_refresh_tokens(grant_id, generation);

CREATE TABLE IF NOT EXISTS mcp_activity_marks (
  grant_id TEXT NOT NULL REFERENCES mcp_grants(grant_id) ON DELETE CASCADE,
  hour INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('tool','resource','prompt','exchange','manual_token','consent')),
  PRIMARY KEY (grant_id, hour, source)
);

CREATE TABLE IF NOT EXISTS mcp_activity_daily (
  grant_id TEXT NOT NULL REFERENCES mcp_grants(grant_id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  token_issues INTEGER NOT NULL DEFAULT 0,
  refreshes INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  denied_calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (grant_id, day)
);

CREATE TABLE IF NOT EXISTS mcp_audit (
  id TEXT PRIMARY KEY,
  occurred_at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  event TEXT NOT NULL,
  user_id TEXT,
  client_id TEXT,
  resource_id TEXT,
  grant_id TEXT,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS mcp_audit_user ON mcp_audit(user_id, occurred_at);
CREATE INDEX IF NOT EXISTS mcp_audit_resource ON mcp_audit(resource_id, occurred_at);

-- Known AI clients (decision D11): official vendor metadata from the vendors' own documentation. Administrators maintain
-- this registry in the console; entries never prove a local copy is genuine (local apps always show the official-source notice).
INSERT OR IGNORE INTO oauth_known_clients (client_id, vendor_name, product_name, client_kind, official_redirect_hosts_json, distribution_url, documentation_url, reauth_text_json, updated_by, updated_at) VALUES
  ('https://chatgpt.com/oauth/client.json', 'OpenAI', 'ChatGPT', 'hosted', '["chatgpt.com"]', 'https://chatgpt.com', 'https://developers.openai.com/apps-sdk/build/auth',
   '{"en":"In ChatGPT, open Settings, then Plugins, choose the App and reconnect it.","ja":"ChatGPT の設定からプラグインを開き、アプリを再接続してください。"}', 'system', unixepoch()),
  ('https://claude.ai/oauth/claude-code-client-metadata', 'Anthropic', 'Claude Code', 'local', '[]', 'https://code.claude.com/docs', 'https://claude.com/docs/connectors/building/authentication.md',
   '{"en":"In Claude Code, run /mcp, choose the server and authenticate again.","ja":"Claude Code で /mcp を実行し、サーバーを選んで再認証してください。"}', 'system', unixepoch()),
  ('https://vscode.dev/oauth/client-metadata.json', 'Microsoft', 'Visual Studio Code', 'local', '["vscode.dev"]', 'https://code.visualstudio.com', 'https://code.visualstudio.com/api/extension-guides/ai/mcp',
   '{"en":"In VS Code, open the MCP server list, choose the server and sign in again.","ja":"VS Code で MCP サーバー一覧を開き、サーバーを選んで再度サインインしてください。"}', 'system', unixepoch()),
  ('https://kiro.dev/oauth/client-metadata.json', 'Amazon Web Services', 'Kiro', 'local', '[]', 'https://kiro.dev', 'https://kiro.dev/docs/mcp/configuration/',
   '{"en":"In Kiro, run /mcp auth for the server and sign in again.","ja":"Kiro でサーバーに対して /mcp auth を実行し、再度サインインしてください。"}', 'system', unixepoch());
