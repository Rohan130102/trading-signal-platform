-- The most a trade can lose, in percent: 100 means no trade shows worse than -100%, as if it was closed before
-- liquidation. Missing means no limit. Trades copy it with the other settings when they are published.
ALTER TABLE "instruments"
  ADD COLUMN "max_loss_pct" DECIMAL(12, 8),
  ADD CONSTRAINT "instruments_max_loss_range" CHECK (
    "max_loss_pct" IS NULL OR ("max_loss_pct" > 0 AND "max_loss_pct" <= 1000)
  );

-- The desk's choice: BTC/USD, GOLD and XAU/USD start with a 100% maximum loss. Only where it is not set yet.
WITH limited AS (
  UPDATE "instruments" SET
    "max_loss_pct" = 100,
    "financial_config_version" = "financial_config_version" + 1
  WHERE "symbol" IN ('BTC/USD', 'GOLD', 'XAU/USD')
    AND "roi_model" IS NOT NULL AND "max_loss_pct" IS NULL
  RETURNING "id", "symbol", "financial_config_version"
)
INSERT INTO "audit_logs" ("action", "target_type", "target_id", "metadata")
SELECT 'INSTRUMENT_FINANCIALS_UPDATED', 'instrument', "id"::text, jsonb_build_object(
  'symbol', "symbol",
  'before', jsonb_build_object('maxLossPct', NULL),
  'after', jsonb_build_object('maxLossPct', '100'),
  'version', "financial_config_version",
  'by', 'migration 20261219000000_instrument_max_loss'
) FROM limited;

-- XAUT/USD (gold, priced in US dollars) takes the gold settings: 100x, 0.02% for entry and exit together, 100%
-- maximum loss. Only when nothing is configured on it yet.
WITH configured AS (
  UPDATE "instruments" SET
    "roi_model" = 'LEVERAGED_PRICE_MOVE',
    "leverage" = 100,
    "brokerage_model" = 'PERCENT',
    "brokerage_round_trip_pct" = 0.02,
    "max_loss_pct" = 100,
    "financial_config_version" = "financial_config_version" + 1
  WHERE "symbol" = 'XAUT/USD'
    AND "roi_model" IS NULL AND "leverage" IS NULL AND "brokerage_model" IS NULL
  RETURNING "id", "symbol"
)
INSERT INTO "audit_logs" ("action", "target_type", "target_id", "metadata")
SELECT 'INSTRUMENT_FINANCIALS_CONFIGURED', 'instrument', "id"::text, jsonb_build_object(
  'symbol', "symbol",
  'roiModel', 'LEVERAGED_PRICE_MOVE',
  'leverage', '100',
  'brokerageModel', 'PERCENT',
  'brokerageRoundTripPct', '0.02',
  'maxLossPct', '100',
  'by', 'migration 20261219000000_instrument_max_loss'
) FROM configured;
