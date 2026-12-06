-- Reverses 20261207000000_public_record_unlisting. Run inside one transaction, after taking a backup, with the
-- application stopped and rolled back to the previous release:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261207000000_public_record_unlisting.down.sql
--
-- What is lost: which trades were taken off the public list. Every trade goes back on it. The audit log still
-- records who unlisted which trade and why. No trade, event or figure changes.

BEGIN;

DROP TABLE IF EXISTS trade_public_unlistings;
DELETE FROM _prisma_migrations WHERE migration_name = '20261207000000_public_record_unlisting';

COMMIT;
