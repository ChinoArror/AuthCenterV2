-- Add Codex (CLI, IDE extension and desktop app) to the known-client registry.
-- Values come from the vendor's published Client ID Metadata Document at the client_id URL.
INSERT OR IGNORE INTO oauth_known_clients (client_id, vendor_name, product_name, client_kind, official_redirect_hosts_json, distribution_url, documentation_url, reauth_text_json, logo_source_url, updated_by, updated_at) VALUES
  ('https://chatgpt.com/oauth/codex/client.json', 'OpenAI', 'Codex', 'local', '[]', 'https://chatgpt.com/codex', 'https://developers.openai.com/codex/mcp',
   '{"en":"In Codex, run codex mcp login with the server name, or reconnect the server in the Codex app settings.","ja":"Codex で codex mcp login にサーバー名を付けて実行するか、Codex アプリの設定でサーバーを再接続してください。"}',
   'https://persistent.oaistatic.com/sonic/misc/openai-logo.png', 'system', unixepoch());
