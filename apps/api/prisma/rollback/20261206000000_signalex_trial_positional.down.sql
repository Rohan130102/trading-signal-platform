-- Reverses 20261206000000_signalex_trial_positional. Run inside one transaction, after taking a backup, with the
-- application stopped and rolled back to the previous release:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261206000000_signalex_trial_positional.down.sql
--
-- Read this first: the previous release does not know about trial trades and would show them to subscribers.
-- The script therefore refuses to run while any trial trade exists. Archive or remove them in the current
-- release, or decide deliberately how to handle them, before rolling back. What is lost: every trade's category
-- (positional trades become ordinary trades again) and the positional alert setting. Every event is kept.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM trades WHERE publish_mode = 'TRIAL') THEN
    RAISE EXCEPTION 'Trial trades exist. The previous release would show them to subscribers. Not rolled back.';
  END IF;
END $$;

ALTER TABLE notification_preferences DROP COLUMN IF EXISTS push_positional;
DROP TRIGGER IF EXISTS trades_publish_mode_fixed ON trades;
DROP FUNCTION IF EXISTS trades_publish_mode_fixed();
DROP SEQUENCE IF EXISTS trial_trade_ref_seq;
DROP INDEX IF EXISTS trades_publish_mode_category_published_at_idx;
ALTER TABLE trades DROP COLUMN IF EXISTS publish_mode;
ALTER TABLE trades DROP COLUMN IF EXISTS category;
DROP TYPE IF EXISTS "PublishMode";
DROP TYPE IF EXISTS "TradeCategory";

DELETE FROM _prisma_migrations WHERE migration_name = '20261206000000_signalex_trial_positional';

COMMIT;
