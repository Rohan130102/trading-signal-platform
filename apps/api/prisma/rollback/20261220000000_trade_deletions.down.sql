-- Reverses 20261220000000_trade_deletions. Run inside one transaction, after taking a backup, with the application
-- stopped and rolled back to the previous release:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261220000000_trade_deletions.down.sql
--
-- Every deleted trade comes back for administrators. A trade that deleting also took off subscriber screens stays
-- off them (its trade_removals row is kept); put it back from the Trades list if wanted. The audit log keeps both.

BEGIN;
DROP TABLE IF EXISTS trade_deletions;
DELETE FROM _prisma_migrations WHERE migration_name = '20261220000000_trade_deletions';
COMMIT;
