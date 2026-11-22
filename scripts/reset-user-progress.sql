\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database() !~ '^masterland_[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'Masterland database required';
  END IF;
END
$$;
-- The API must be in maintenance mode during the reset.
LOCK TABLE users, oauth_attempts, account_deletions IN ACCESS EXCLUSIVE MODE;
DELETE FROM oauth_attempts;
DELETE FROM account_deletions;
-- Foreign keys clear devices, identities, sessions, progress and ads.
-- StoreKit receipt identifiers remain reserved, with their owner cleared.
DELETE FROM users;
SELECT count(*) AS remaining_users FROM users;
COMMIT;
