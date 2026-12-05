CREATE TABLE auth_identity_authority (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    epoch INTEGER NOT NULL CHECK (epoch > 0),
    state TEXT NOT NULL CHECK (state IN ('shadow','importing','v2_authoritative')),
    legacy_freeze_reference TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (state <> 'v2_authoritative' OR length(legacy_freeze_reference) >= 8),
    CHECK (state <> 'v2_authoritative' OR legacy_freeze_reference IS NOT NULL)
);
INSERT INTO auth_identity_authority (singleton,epoch,state) VALUES (1,1,'shadow');

CREATE TRIGGER auth_authority_no_epoch_reuse BEFORE UPDATE ON auth_identity_authority
WHEN (NEW.epoch < OLD.epoch OR (NEW.state <> OLD.state AND NEW.epoch <= OLD.epoch))
BEGIN SELECT RAISE(ABORT, 'identity epoch must advance'); END;

CREATE TRIGGER auth_authority_no_delete BEFORE DELETE ON auth_identity_authority
BEGIN SELECT RAISE(ABORT, 'identity authority record cannot be deleted'); END;

CREATE TRIGGER auth_authority_user_insert BEFORE INSERT ON users
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
CREATE TRIGGER auth_authority_user_update BEFORE UPDATE ON users
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
CREATE TRIGGER auth_authority_user_delete BEFORE DELETE ON users
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;

CREATE TRIGGER auth_authority_credentials_insert BEFORE INSERT ON user_credentials
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
CREATE TRIGGER auth_authority_credentials_update BEFORE UPDATE ON user_credentials
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
CREATE TRIGGER auth_authority_credentials_delete BEFORE DELETE ON user_credentials
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;

CREATE TRIGGER auth_authority_oauth_insert BEFORE INSERT ON oauth_identities
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
CREATE TRIGGER auth_authority_oauth_update BEFORE UPDATE ON oauth_identities
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
CREATE TRIGGER auth_authority_oauth_delete BEFORE DELETE ON oauth_identities
WHEN NOT EXISTS (SELECT 1 FROM auth_identity_authority WHERE singleton=1 AND state <> 'shadow')
BEGIN SELECT RAISE(ABORT, 'identity store is read only'); END;
