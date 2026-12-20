-- Reverses 20261221000000_instrument_trading_methods. Run only with the previous release's code, after a backup.
-- Options-only instruments go back to the option instrument types with their options settings as the instrument's own.
-- Options set up on an instrument that also trades regular (BTC/USD) are dropped with the columns: export them first
-- if they matter. Trades are untouched either way.

DROP INDEX IF EXISTS "instruments_symbol_normalized_key";

ALTER TABLE "instruments"
  DROP CONSTRAINT IF EXISTS "instruments_method_enabled",
  DROP CONSTRAINT IF EXISTS "instruments_regular_levels",
  DROP CONSTRAINT IF EXISTS "instruments_options_setup",
  DROP CONSTRAINT IF EXISTS "instruments_option_labels",
  DROP CONSTRAINT IF EXISTS "instruments_option_prices",
  DROP CONSTRAINT IF EXISTS "instruments_option_charges",
  DROP CONSTRAINT IF EXISTS "instruments_symbol_format",
  DROP CONSTRAINT IF EXISTS "instruments_display_name_safe";

UPDATE "instruments" SET
  "asset_class" = CASE WHEN "asset_class" = 'EQUITY' THEN 'STOCK_OPTION' ELSE 'INDEX_OPTION' END,
  "price_precision" = "option_price_precision",
  "tick_size" = "option_tick_size",
  "point_size" = "option_point_size",
  "default_target_points" = COALESCE("option_default_target_points", "default_target_points", 1),
  "default_target2_points" = "option_default_target2_points",
  "default_target3_points" = "option_default_target3_points",
  "default_stop_points" = COALESCE("option_default_stop_points", "default_stop_points", 1),
  "roi_model" = 'OPTION_PREMIUM',
  "leverage" = NULL,
  "brokerage_model" = "option_brokerage_model",
  "brokerage_round_trip_pct" = "option_brokerage_round_trip_pct",
  "brokerage_entry_pct" = "option_brokerage_entry_pct",
  "brokerage_exit_pct" = "option_brokerage_exit_pct",
  "brokerage_fixed" = "option_brokerage_fixed",
  "lot_size" = "option_lot_size",
  "reference_margin" = "option_reference_margin"
WHERE "options_enabled" AND NOT "regular_enabled";

UPDATE "instruments" SET "default_target_points" = 1 WHERE "default_target_points" IS NULL;
UPDATE "instruments" SET "default_stop_points" = 1 WHERE "default_stop_points" IS NULL;

ALTER TABLE "instruments"
  ALTER COLUMN "default_target_points" SET NOT NULL,
  ALTER COLUMN "default_stop_points" SET NOT NULL,
  DROP COLUMN "regular_enabled",
  DROP COLUMN "options_enabled",
  DROP COLUMN "option_exchange",
  DROP COLUMN "option_labels",
  DROP COLUMN "option_price_precision",
  DROP COLUMN "option_tick_size",
  DROP COLUMN "option_point_size",
  DROP COLUMN "option_default_target_points",
  DROP COLUMN "option_default_target2_points",
  DROP COLUMN "option_default_target3_points",
  DROP COLUMN "option_default_stop_points",
  DROP COLUMN "option_lot_size",
  DROP COLUMN "option_brokerage_model",
  DROP COLUMN "option_brokerage_round_trip_pct",
  DROP COLUMN "option_brokerage_entry_pct",
  DROP COLUMN "option_brokerage_exit_pct",
  DROP COLUMN "option_brokerage_fixed",
  DROP COLUMN "option_reference_margin";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261221000000_instrument_trading_methods';
