CREATE TABLE auth_signup_gifts (
    signup_id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('reserving','reserved','pending','committed','aborted')),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    delivered_at INTEGER,
    attempt_after INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX auth_signup_gift_delivery ON auth_signup_gifts(state, delivered_at, attempt_after);

CREATE TRIGGER auth_signup_gifts_terminal BEFORE UPDATE OF state ON auth_signup_gifts
WHEN OLD.state IN ('committed','aborted') AND NEW.state <> OLD.state
BEGIN SELECT RAISE(ABORT, 'signup outcome is terminal'); END;

CREATE TRIGGER auth_signup_gifts_create_guard BEFORE INSERT ON users
WHEN EXISTS (SELECT 1 FROM auth_signup_gifts WHERE signup_id=NEW.uuid AND state<>'reserved')
BEGIN SELECT RAISE(ABORT, 'signup gift not reserved'); END;

CREATE TRIGGER auth_signup_gifts_create AFTER INSERT ON users
BEGIN
    UPDATE auth_signup_gifts SET state='pending' WHERE signup_id=NEW.uuid AND state='reserved';
END;

CREATE TRIGGER auth_signup_gifts_verify AFTER UPDATE OF email_verified ON users
WHEN OLD.email_verified=0 AND NEW.email_verified=1 AND NEW.status='active'
BEGIN
    UPDATE auth_signup_gifts SET state='committed' WHERE signup_id=NEW.uuid AND state='pending';
END;

CREATE TRIGGER auth_signup_gifts_delete AFTER DELETE ON users
BEGIN
    UPDATE auth_signup_gifts SET state='aborted' WHERE signup_id=OLD.uuid AND state='pending';
END;
