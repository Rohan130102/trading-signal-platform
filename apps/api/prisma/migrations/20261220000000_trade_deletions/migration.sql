-- The Master Admin can delete a finished trade. Additive only: nothing is dropped, no row is removed and no recorded
-- event changes. A deleted trade disappears from every screen (subscribers, administrators, the About Us page) and
-- from every figure, but the trade, its events and its exits stay exactly as recorded. Who deleted it, when and why
-- is kept here and in the audit log. Deleting the row restores the trade.
-- The reverse script is prisma/rollback/20261220000000_trade_deletions.down.sql.
CREATE TABLE trade_deletions (
  trade_id UUID PRIMARY KEY REFERENCES trades(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  deleted_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  deleted_by_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) >= 5),
  removed_from_screens BOOLEAN NOT NULL
);
