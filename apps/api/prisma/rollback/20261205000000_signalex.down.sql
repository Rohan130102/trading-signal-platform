-- Reverses 20261205000000_signalex. Run inside one transaction, after taking a backup, with the application
-- stopped and rolled back to the previous release:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261205000000_signalex.down.sql
--
-- What is lost: trade screenshots, member feedback and every trade's type. Kept: every published event,
-- including trailing instructions already sent (the TRAIL_INSTRUCTION enum value stays, because Postgres
-- cannot remove an enum value in use and the event log is append-only; check how the previous release shows
-- those events before relying on it). Template wording changed by the migration is not reverted: edit it in
-- Templates.

BEGIN;

DROP TABLE IF EXISTS feedback_screenshots;
DROP TABLE IF EXISTS feedback;
DROP TABLE IF EXISTS trade_attachments;
DROP INDEX IF EXISTS trades_trade_type_published_at_idx;
ALTER TABLE trades DROP COLUMN IF EXISTS trade_type;
DROP TYPE IF EXISTS "FeedbackStatus";
DROP TYPE IF EXISTS "FeedbackCategory";
DROP TYPE IF EXISTS "TradeType";
ALTER TABLE app_settings ALTER COLUMN service_name SET DEFAULT 'SignalDesk';
DELETE FROM _prisma_migrations WHERE migration_name = '20261205000000_signalex';

COMMIT;
