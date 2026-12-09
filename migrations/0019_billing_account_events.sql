-- New active accounts are reported to Billing once each (for automatic gifts on registration). Only accounts created
-- after this migration are reported, so existing accounts never receive a registration gift retroactively.
CREATE TABLE auth_billing_account_events (
  user_uuid TEXT PRIMARY KEY,
  notified_at INTEGER NOT NULL
);
CREATE TABLE auth_billing_event_cursor (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  since TEXT NOT NULL
);
INSERT INTO auth_billing_event_cursor (singleton, since) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
