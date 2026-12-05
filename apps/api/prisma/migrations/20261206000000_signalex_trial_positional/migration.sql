-- SignalEx: trial (test) trades, positional trades and their own alert setting.
-- Additive only. No row is deleted and no recorded event is changed. Every existing trade becomes a LIVE,
-- REGULAR trade, which is what it was: nothing is classified as positional or as a trial after the fact.
-- The reverse script is prisma/rollback/20261206000000_signalex_trial_positional.down.sql.

CREATE TYPE "TradeCategory" AS ENUM ('REGULAR', 'POSITIONAL');
CREATE TYPE "PublishMode" AS ENUM ('LIVE', 'TRIAL');

ALTER TABLE "trades" ADD COLUMN "category" "TradeCategory" NOT NULL DEFAULT 'REGULAR';
ALTER TABLE "trades" ADD COLUMN "publish_mode" "PublishMode" NOT NULL DEFAULT 'LIVE';
CREATE INDEX "trades_publish_mode_category_published_at_idx" ON "trades"("publish_mode", "category", "published_at" DESC);

-- Trial trades are numbered on their own (TT-0001), so the live numbering subscribers see has no gaps.
CREATE SEQUENCE trial_trade_ref_seq AS BIGINT;

-- A trial is a trial for good, and a live trade can never be turned into one: once a trade leaves DRAFT,
-- its publishing mode cannot change. Publishing a tested setup for real creates a new trade.
CREATE FUNCTION trades_publish_mode_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'DRAFT' AND NEW.publish_mode IS DISTINCT FROM OLD.publish_mode THEN
    RAISE EXCEPTION 'The publishing mode of a published trade cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trades_publish_mode_fixed BEFORE UPDATE OF publish_mode ON trades
  FOR EACH ROW EXECUTE FUNCTION trades_publish_mode_fixed();

-- Alerts about positional trades can be switched off on their own. On by default, like the others.
ALTER TABLE "notification_preferences" ADD COLUMN "push_positional" BOOLEAN NOT NULL DEFAULT true;
