-- A06: record how each account was created. Additive; existing rows are marked 'unrecorded' (source unknown
-- before tracking began) and keep their account_type. New rows are classified at insert time.
ALTER TABLE users ADD COLUMN creation_source TEXT CHECK (creation_source IS NULL OR creation_source IN
  ('self_registration','register_code','oauth_google','oauth_github','admin','legacy_import','unrecorded'));

UPDATE users SET creation_source = 'unrecorded' WHERE creation_source IS NULL;

-- Rows inserted without an explicit source are classified from the sign-up provider.
CREATE TRIGGER users_creation_source_default AFTER INSERT ON users
WHEN NEW.creation_source IS NULL
BEGIN
  UPDATE users SET creation_source = CASE NEW.auth_provider
    WHEN 'email' THEN 'self_registration'
    WHEN 'code' THEN 'register_code'
    WHEN 'google' THEN 'oauth_google'
    WHEN 'github' THEN 'oauth_github'
    ELSE 'unrecorded' END
  WHERE uuid = NEW.uuid;
END;
