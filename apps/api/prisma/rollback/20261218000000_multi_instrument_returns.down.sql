-- Reverses 20261218000000_multi_instrument_returns. Run inside one transaction, after taking a backup, with the
-- application stopped and rolled back to the previous release:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261218000000_multi_instrument_returns.down.sql
--
-- What is lost: instrument leverage and brokerage settings, the financial terms recorded on trades (returns can no
-- longer be shown) and the option contracts of options trades (their prices stay; the strike, expiry and CE or PE
-- do not). Refuses to run while any trade carries an option contract, so no published contract is lost by accident.
-- Entries, exits, points, outcomes and events are not touched. The audit log keeps every configuration change.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM trades WHERE option_right IS NOT NULL AND status <> 'DRAFT') THEN
    RAISE EXCEPTION 'Published options trades exist: export them before rolling back';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trades_financial_terms_fixed ON trades;
DROP FUNCTION IF EXISTS trades_financial_terms_fixed();
DROP TRIGGER IF EXISTS trades_option_contract_fixed ON trades;
DROP FUNCTION IF EXISTS trades_option_contract_fixed();
ALTER TABLE trades
  DROP CONSTRAINT IF EXISTS trades_option_contract_complete,
  DROP COLUMN IF EXISTS financial_terms,
  DROP COLUMN IF EXISTS option_right,
  DROP COLUMN IF EXISTS option_strike,
  DROP COLUMN IF EXISTS option_expiry;
ALTER TABLE instruments
  DROP COLUMN IF EXISTS financial_config_version,
  DROP COLUMN IF EXISTS reference_margin,
  DROP COLUMN IF EXISTS lot_size,
  DROP COLUMN IF EXISTS brokerage_fixed,
  DROP COLUMN IF EXISTS brokerage_exit_pct,
  DROP COLUMN IF EXISTS brokerage_entry_pct,
  DROP COLUMN IF EXISTS brokerage_round_trip_pct,
  DROP COLUMN IF EXISTS brokerage_model,
  DROP COLUMN IF EXISTS leverage,
  DROP COLUMN IF EXISTS roi_model;
DROP TYPE IF EXISTS "OptionRight";
DROP TYPE IF EXISTS "BrokerageModel";
DROP TYPE IF EXISTS "RoiModel";
DELETE FROM _prisma_migrations WHERE migration_name = '20261218000000_multi_instrument_returns';

COMMIT;
