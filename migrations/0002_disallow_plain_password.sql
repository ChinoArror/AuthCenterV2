CREATE TRIGGER users_no_plain_password_on_insert
BEFORE INSERT ON users
WHEN NEW.password_plain IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'Plain credentials are not accepted in AuthCenter V2');
END;

CREATE TRIGGER users_no_plain_password_on_update
BEFORE UPDATE OF password_plain ON users
WHEN NEW.password_plain IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'Plain credentials are not accepted in AuthCenter V2');
END;
