-- Undoes scripts/backfill-financial-terms: removes the reference terms it added, so those trades show their points
-- again without a percentage return. Terms recorded when a trade was published are not touched. Take a backup first:
--
--   psql "$DATABASE_URL" --single-transaction -f prisma/rollback/backfill-financial-terms.down.sql
--
-- The trigger that keeps terms fixed is paused for this one statement only, inside the transaction.

BEGIN;

ALTER TABLE trades DISABLE TRIGGER trades_financial_terms_fixed;
UPDATE trades SET financial_terms = NULL WHERE financial_terms->>'source' = 'REFERENCE_BACKFILL';
ALTER TABLE trades ENABLE TRIGGER trades_financial_terms_fixed;
INSERT INTO audit_logs (action, target_type, metadata)
VALUES ('FINANCIAL_TERMS_BACKFILL_REVERSED', 'trade', '{"by": "prisma/rollback/backfill-financial-terms.down.sql"}');

COMMIT;
