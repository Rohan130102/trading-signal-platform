-- Reverses 20261219000100_xaut_usd_returns. Run inside one transaction, after taking a backup:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/20261219000100_xaut_usd_returns.down.sql
--
-- Clears the XAUT/USD leverage and brokerage only while they still hold the values the migration set; a setting an
-- administrator changed since is kept. Trades keep the terms already recorded on them. The audit log keeps both.

BEGIN;
WITH cleared AS (
  UPDATE instruments SET
    roi_model = NULL,
    leverage = NULL,
    brokerage_model = NULL,
    brokerage_round_trip_pct = NULL,
    financial_config_version = financial_config_version + 1
  WHERE symbol = 'XAUT/USD'
    AND roi_model = 'LEVERAGED_PRICE_MOVE' AND leverage = 100
    AND brokerage_model = 'PERCENT' AND brokerage_round_trip_pct = 0.02
  RETURNING id, symbol, financial_config_version
)
INSERT INTO audit_logs (action, target_type, target_id, metadata)
SELECT 'INSTRUMENT_FINANCIALS_UPDATED', 'instrument', id::text, jsonb_build_object(
  'symbol', symbol,
  'before', jsonb_build_object('roiModel', 'LEVERAGED_PRICE_MOVE', 'leverage', '100', 'brokerageModel', 'PERCENT',
    'brokerageRoundTripPct', '0.02'),
  'after', jsonb_build_object('roiModel', NULL, 'leverage', NULL, 'brokerageModel', NULL, 'brokerageRoundTripPct', NULL),
  'version', financial_config_version,
  'by', 'rollback 20261219000100_xaut_usd_returns'
) FROM cleared;
DELETE FROM _prisma_migrations WHERE migration_name = '20261219000100_xaut_usd_returns';
COMMIT;
