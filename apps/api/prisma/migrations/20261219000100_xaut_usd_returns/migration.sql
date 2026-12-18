-- XAUT/USD (gold, priced in US dollars) takes the gold settings: 100x leverage and 0.02% brokerage for entry and exit
-- together. Only when nothing is configured on it yet, so a setting an administrator already made is kept.
WITH configured AS (
  UPDATE "instruments" SET
    "roi_model" = 'LEVERAGED_PRICE_MOVE',
    "leverage" = 100,
    "brokerage_model" = 'PERCENT',
    "brokerage_round_trip_pct" = 0.02,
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
  'by', 'migration 20261219000100_xaut_usd_returns'
) FROM configured;
