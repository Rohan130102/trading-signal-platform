-- Trading methods. An instrument is one underlying with a type (what it is: crypto, index...) and switches for how it
-- is traded (regular, options), set independently. Options get their own setup: premium prices, venue, call/put
-- naming, lot size and charges, never copied from the regular leverage and brokerage. A trade is an options trade
-- when it carries a contract, as before, so no trade, event, closure or recorded return changes.
-- Additive: columns are added, two become optional, nothing is dropped. The reverse script is
-- prisma/rollback/20261221000000_instrument_trading_methods.down.sql.

ALTER TABLE "instruments"
  ADD COLUMN "regular_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "options_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "option_exchange" TEXT,
  ADD COLUMN "option_labels" TEXT,
  ADD COLUMN "option_price_precision" INTEGER,
  ADD COLUMN "option_tick_size" DECIMAL(24, 8),
  ADD COLUMN "option_point_size" DECIMAL(24, 8),
  ADD COLUMN "option_default_target_points" DECIMAL(24, 8),
  ADD COLUMN "option_default_target2_points" DECIMAL(24, 8),
  ADD COLUMN "option_default_target3_points" DECIMAL(24, 8),
  ADD COLUMN "option_default_stop_points" DECIMAL(24, 8),
  ADD COLUMN "option_lot_size" DECIMAL(24, 8),
  ADD COLUMN "option_brokerage_model" "BrokerageModel",
  ADD COLUMN "option_brokerage_round_trip_pct" DECIMAL(12, 8),
  ADD COLUMN "option_brokerage_entry_pct" DECIMAL(12, 8),
  ADD COLUMN "option_brokerage_exit_pct" DECIMAL(12, 8),
  ADD COLUMN "option_brokerage_fixed" DECIMAL(24, 8),
  ADD COLUMN "option_reference_margin" DECIMAL(24, 8),
  -- An options-only instrument has no regular levels to calculate. Required again below while regular is on.
  ALTER COLUMN "default_target_points" DROP NOT NULL,
  ALTER COLUMN "default_stop_points" DROP NOT NULL;

-- Index and stock options were instrument types. They become an index or an equity with options switched on and
-- regular switched off, their settings moved to the options setup unchanged. Each move is in the audit log.
WITH moved AS (
  UPDATE "instruments" SET
    "asset_class" = CASE "asset_class" WHEN 'INDEX_OPTION' THEN 'INDEX' ELSE 'EQUITY' END,
    "regular_enabled" = false,
    "options_enabled" = true,
    "option_labels" = 'CE_PE',
    "option_price_precision" = "price_precision",
    "option_tick_size" = "tick_size",
    "option_point_size" = "point_size",
    "option_default_target_points" = "default_target_points",
    "option_default_target2_points" = "default_target2_points",
    "option_default_target3_points" = "default_target3_points",
    "option_default_stop_points" = "default_stop_points",
    "option_lot_size" = "lot_size",
    "option_brokerage_model" = "brokerage_model",
    "option_brokerage_round_trip_pct" = "brokerage_round_trip_pct",
    "option_brokerage_entry_pct" = "brokerage_entry_pct",
    "option_brokerage_exit_pct" = "brokerage_exit_pct",
    "option_brokerage_fixed" = "brokerage_fixed",
    "option_reference_margin" = "reference_margin",
    "roi_model" = NULL,
    "leverage" = NULL,
    "brokerage_model" = NULL,
    "brokerage_round_trip_pct" = NULL,
    "brokerage_entry_pct" = NULL,
    "brokerage_exit_pct" = NULL,
    "brokerage_fixed" = NULL,
    "lot_size" = NULL,
    "reference_margin" = NULL
  WHERE "asset_class" IN ('INDEX_OPTION', 'STOCK_OPTION')
  RETURNING "id", "symbol", "asset_class"
)
INSERT INTO "audit_logs" ("action", "target_type", "target_id", "metadata")
SELECT 'INSTRUMENT_TRADING_METHODS_SET', 'instrument', "id"::text, jsonb_build_object(
  'symbol', "symbol",
  'assetClass', "asset_class",
  'regularEnabled', false,
  'optionsEnabled', true,
  'note', 'Options moved from the instrument type to a trading method; settings unchanged',
  'by', 'migration 20261221000000_instrument_trading_methods'
) FROM moved;

-- BTC/USD gets options beside its regular trading, as the desk asked. Only the premium's input granularity is set
-- (the same decimals and tick as the underlying, changeable): no lot size, charges or margin, so options returns show
-- as not configured until an administrator enters them. Its 170x leverage and 0.07% brokerage stay regular-only.
WITH enabled AS (
  UPDATE "instruments" SET
    "options_enabled" = true,
    "option_labels" = 'CALL_PUT',
    "option_price_precision" = "price_precision",
    "option_tick_size" = "tick_size",
    "option_point_size" = 1
  WHERE "symbol" = 'BTC/USD' AND "archived_at" IS NULL AND "options_enabled" = false
  RETURNING "id", "symbol"
)
INSERT INTO "audit_logs" ("action", "target_type", "target_id", "metadata")
SELECT 'INSTRUMENT_TRADING_METHODS_SET', 'instrument', "id"::text, jsonb_build_object(
  'symbol', "symbol",
  'regularEnabled', true,
  'optionsEnabled', true,
  'optionLabels', 'CALL_PUT',
  'by', 'migration 20261221000000_instrument_trading_methods'
) FROM enabled;

ALTER TABLE "instruments"
  -- An instrument in use supports at least one way of trading.
  ADD CONSTRAINT "instruments_method_enabled" CHECK (NOT "active" OR "regular_enabled" OR "options_enabled"),
  ADD CONSTRAINT "instruments_regular_levels" CHECK (
    NOT "regular_enabled" OR ("default_target_points" IS NOT NULL AND "default_stop_points" IS NOT NULL)
  ),
  ADD CONSTRAINT "instruments_options_setup" CHECK (
    NOT "options_enabled" OR (
      "option_labels" IS NOT NULL AND "option_price_precision" IS NOT NULL
      AND "option_tick_size" IS NOT NULL AND "option_point_size" IS NOT NULL
    )
  ),
  ADD CONSTRAINT "instruments_option_labels" CHECK ("option_labels" IS NULL OR "option_labels" IN ('CALL_PUT', 'CE_PE')),
  ADD CONSTRAINT "instruments_option_prices" CHECK (
    ("option_price_precision" IS NULL OR "option_price_precision" BETWEEN 0 AND 8)
    AND ("option_tick_size" IS NULL OR "option_tick_size" > 0)
    AND ("option_point_size" IS NULL OR "option_point_size" > 0)
  ),
  ADD CONSTRAINT "instruments_option_charges" CHECK (
    ("option_brokerage_round_trip_pct" IS NULL OR ("option_brokerage_round_trip_pct" >= 0 AND "option_brokerage_round_trip_pct" < 100))
    AND ("option_brokerage_entry_pct" IS NULL OR ("option_brokerage_entry_pct" >= 0 AND "option_brokerage_entry_pct" < 100))
    AND ("option_brokerage_exit_pct" IS NULL OR ("option_brokerage_exit_pct" >= 0 AND "option_brokerage_exit_pct" < 100))
    AND ("option_brokerage_fixed" IS NULL OR "option_brokerage_fixed" >= 0)
    AND ("option_lot_size" IS NULL OR "option_lot_size" > 0)
    AND ("option_reference_margin" IS NULL OR "option_reference_margin" > 0)
  ),
  -- The same symbol rules as the apps and the API (packages/domain/src/trading-methods.ts): letters, digits, spaces
  -- and the punctuation real symbols use; never a control character.
  ADD CONSTRAINT "instruments_symbol_format" CHECK (
    char_length("symbol") BETWEEN 1 AND 32 AND "symbol" ~ '^[A-Za-z0-9^][A-Za-z0-9 /._&+:#^=()!''-]*$'
  ),
  ADD CONSTRAINT "instruments_display_name_safe" CHECK (
    char_length("display_name") BETWEEN 1 AND 80 AND "display_name" !~ '[[:cntrl:]]'
  );

-- One instrument per symbol whatever the case or spacing: "btc/usd" and "BTC/USD" are the same instrument.
CREATE UNIQUE INDEX "instruments_symbol_normalized_key" ON "instruments" (upper(regexp_replace(btrim("symbol"), '\s+', ' ', 'g')));
