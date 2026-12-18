-- Reverses 20261219000000_instrument_max_loss. Run inside one transaction, after taking a backup, with the
-- application rolled back to the previous release:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261219000000_instrument_max_loss.down.sql
--
-- What is lost: the maximum loss setting of every instrument. Trades keep the maximum loss already copied into their
-- recorded terms. The XAUT/USD leverage and brokerage stay; change them on the instrument if needed. The audit log
-- keeps every configuration change.

BEGIN;
ALTER TABLE instruments
  DROP CONSTRAINT IF EXISTS instruments_max_loss_range,
  DROP COLUMN IF EXISTS max_loss_pct;
DELETE FROM _prisma_migrations WHERE migration_name = '20261219000000_instrument_max_loss';
COMMIT;
