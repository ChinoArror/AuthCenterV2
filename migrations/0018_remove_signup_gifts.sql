-- Gift codes are no longer reserved at sign-up (they are redeemed in Billing after signing in). The reservation table of
-- the removed sign-up gift flow is dropped (it held no rows in production). Its triggers on users must go first: they
-- refer to the table, so leaving them would break every account insert, email verification and delete.
DROP TRIGGER IF EXISTS auth_signup_gifts_create_guard;
DROP TRIGGER IF EXISTS auth_signup_gifts_create;
DROP TRIGGER IF EXISTS auth_signup_gifts_verify;
DROP TRIGGER IF EXISTS auth_signup_gifts_delete;
DROP TRIGGER IF EXISTS auth_signup_gifts_terminal;
DROP TABLE IF EXISTS auth_signup_gifts;
