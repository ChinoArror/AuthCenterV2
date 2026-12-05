ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT 'standard' CHECK (account_type IN ('standard','beta'));

CREATE TABLE legacy_identity_imports (
    user_uuid TEXT PRIMARY KEY REFERENCES users(uuid) ON DELETE CASCADE,
    source_revision TEXT NOT NULL,
    import_epoch INTEGER NOT NULL,
    credential_state TEXT NOT NULL CHECK (credential_state IN ('rehashed','oauth_only','reset_required')),
    imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER legacy_identity_import_only_in_importing BEFORE INSERT ON legacy_identity_imports
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1
    AND state='importing' AND epoch=NEW.import_epoch)
BEGIN SELECT RAISE(ABORT, 'identity import epoch not active'); END;
