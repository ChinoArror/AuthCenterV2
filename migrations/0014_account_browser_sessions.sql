-- V2.4 indexed multi-account routing (/user/0, /user/1, ...). Additive only: two new tables, no change to existing data.
--
-- A browser session is identified by the random, HttpOnly cookie __Host-aryuki_bs; only its SHA-256 is stored.
-- Each slot maps a session-scoped account index to a central auth session the browser actually signed in with.
-- Indices are allocated from next_index, so a removed index is never reused within the same browser session.
-- The index is a routing aid only: every request re-validates the referenced auth session in auth_sessions/user_sessions.
CREATE TABLE IF NOT EXISTS account_browser_sessions (
    id TEXT PRIMARY KEY,
    next_index INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS account_browser_slots (
    browser_session_id TEXT NOT NULL REFERENCES account_browser_sessions(id) ON DELETE CASCADE,
    account_index INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    user_uuid TEXT NOT NULL,
    added_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    removed_at TEXT,
    removed_reason TEXT,
    PRIMARY KEY (browser_session_id, account_index)
);

-- At most one live slot per account in a browser session.
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_browser_slots_live_user
    ON account_browser_slots(browser_session_id, user_uuid) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_account_browser_slots_session ON account_browser_slots(session_id);
CREATE INDEX IF NOT EXISTS idx_account_browser_sessions_expiry ON account_browser_sessions(expires_at);
