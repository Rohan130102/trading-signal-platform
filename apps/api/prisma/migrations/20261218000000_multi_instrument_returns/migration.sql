-- Multi-instrument returns: instrument types with option contracts, instrument-level leverage and brokerage, and the
-- financial terms each trade keeps for its percentage return. Additive only: no column is dropped or rewritten, no
-- trade, event or closure changes. The reverse script is prisma/rollback/20261218000000_multi_instrument_returns.down.sql.

CREATE TYPE "RoiModel" AS ENUM ('LEVERAGED_PRICE_MOVE', 'OPTION_PREMIUM');
CREATE TYPE "BrokerageModel" AS ENUM ('PERCENT', 'FIXED_PER_ORDER', 'FIXED_PER_LOT');
CREATE TYPE "OptionRight" AS ENUM ('CE', 'PE');

-- Instrument financial settings. Every one may be missing; a missing value is never read as zero.
-- Percentages are stored as percentages: 0.07 means 0.07%.
ALTER TABLE "instruments"
  ADD COLUMN "roi_model" "RoiModel",
  ADD COLUMN "leverage" DECIMAL(24, 8),
  ADD COLUMN "brokerage_model" "BrokerageModel",
  ADD COLUMN "brokerage_round_trip_pct" DECIMAL(12, 8),
  ADD COLUMN "brokerage_entry_pct" DECIMAL(12, 8),
  ADD COLUMN "brokerage_exit_pct" DECIMAL(12, 8),
  ADD COLUMN "brokerage_fixed" DECIMAL(24, 8),
  ADD COLUMN "lot_size" DECIMAL(24, 8),
  ADD COLUMN "reference_margin" DECIMAL(24, 8),
  ADD COLUMN "financial_config_version" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "instruments_leverage_positive" CHECK ("leverage" IS NULL OR ("leverage" > 0 AND "leverage" <= 10000)),
  ADD CONSTRAINT "instruments_brokerage_pct_range" CHECK (
    ("brokerage_round_trip_pct" IS NULL OR ("brokerage_round_trip_pct" >= 0 AND "brokerage_round_trip_pct" < 100))
    AND ("brokerage_entry_pct" IS NULL OR ("brokerage_entry_pct" >= 0 AND "brokerage_entry_pct" < 100))
    AND ("brokerage_exit_pct" IS NULL OR ("brokerage_exit_pct" >= 0 AND "brokerage_exit_pct" < 100))
  ),
  ADD CONSTRAINT "instruments_brokerage_fixed_nonnegative" CHECK ("brokerage_fixed" IS NULL OR "brokerage_fixed" >= 0),
  ADD CONSTRAINT "instruments_lot_size_positive" CHECK ("lot_size" IS NULL OR "lot_size" > 0),
  ADD CONSTRAINT "instruments_reference_margin_positive" CHECK ("reference_margin" IS NULL OR "reference_margin" > 0);

-- The option contract of an options trade: all three or none.
ALTER TABLE "trades"
  ADD COLUMN "option_expiry" DATE,
  ADD COLUMN "option_strike" DECIMAL(24, 8),
  ADD COLUMN "option_right" "OptionRight",
  ADD COLUMN "financial_terms" JSONB,
  ADD CONSTRAINT "trades_option_contract_complete" CHECK (
    ("option_expiry" IS NULL AND "option_strike" IS NULL AND "option_right" IS NULL)
    OR ("option_expiry" IS NOT NULL AND "option_strike" IS NOT NULL AND "option_strike" > 0 AND "option_right" IS NOT NULL)
  );

-- A published trade keeps its contract: the same contract from publication to close.
CREATE FUNCTION trades_option_contract_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'DRAFT' AND (
    NEW.option_expiry IS DISTINCT FROM OLD.option_expiry
    OR NEW.option_strike IS DISTINCT FROM OLD.option_strike
    OR NEW.option_right IS DISTINCT FROM OLD.option_right
  ) THEN
    RAISE EXCEPTION 'The option contract of a published trade cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trades_option_contract_fixed BEFORE UPDATE OF option_expiry, option_strike, option_right ON trades
  FOR EACH ROW EXECUTE FUNCTION trades_option_contract_fixed();

-- Financial terms are written once: at publication, or later by the audited backfill for a trade that had none.
-- After that they never change, so a later edit of an instrument can never rewrite a past return.
CREATE FUNCTION trades_financial_terms_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.financial_terms IS NOT NULL AND NEW.financial_terms IS DISTINCT FROM OLD.financial_terms THEN
    RAISE EXCEPTION 'The financial terms of a trade cannot change once recorded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trades_financial_terms_fixed BEFORE UPDATE OF financial_terms ON trades
  FOR EACH ROW EXECUTE FUNCTION trades_financial_terms_fixed();

-- The reference configurations the desk specified, set only where nothing is configured yet, each with an audit entry.
-- BTC/USD: 170x leverage, 0.07% brokerage for entry and exit together.
-- GOLD and XAU/USD (the same underlying; XAU/USD is the archived earlier listing): 100x, 0.02% together.
-- Other instruments are left unconfigured: their returns show as not configured until an administrator sets them.
WITH configured AS (
  UPDATE "instruments" SET
    "roi_model" = 'LEVERAGED_PRICE_MOVE',
    "leverage" = CASE WHEN "symbol" = 'BTC/USD' THEN 170 ELSE 100 END,
    "brokerage_model" = 'PERCENT',
    "brokerage_round_trip_pct" = CASE WHEN "symbol" = 'BTC/USD' THEN 0.07 ELSE 0.02 END,
    "financial_config_version" = "financial_config_version" + 1
  WHERE "symbol" IN ('BTC/USD', 'GOLD', 'XAU/USD')
    AND "roi_model" IS NULL AND "leverage" IS NULL AND "brokerage_model" IS NULL
  RETURNING "id", "symbol", "leverage", "brokerage_round_trip_pct"
)
INSERT INTO "audit_logs" ("action", "target_type", "target_id", "metadata")
SELECT 'INSTRUMENT_FINANCIALS_CONFIGURED', 'instrument', "id"::text, jsonb_build_object(
  'symbol', "symbol",
  'roiModel', 'LEVERAGED_PRICE_MOVE',
  'leverage', "leverage"::text,
  'brokerageModel', 'PERCENT',
  'brokerageRoundTripPct', "brokerage_round_trip_pct"::text,
  'by', 'migration 20261218000000_multi_instrument_returns'
) FROM configured;
