-- Administrators can take a trade off the list of signals on the public About Us page. Additive only: nothing is
-- deleted and no recorded event changes. An unlisted trade still counts in every public figure, so leaving a
-- losing trade unlisted can never improve the results shown. Who did it and why is kept here and in the audit log.
-- Deleting the row lists the trade again.
-- The reverse script is prisma/rollback/20261207000000_public_record_unlisting.down.sql.
CREATE TABLE trade_public_unlistings (
  trade_id UUID PRIMARY KEY REFERENCES trades(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  unlisted_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  unlisted_by_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) >= 5)
);
