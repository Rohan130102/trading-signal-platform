'use client';

import type { AdminTradeDetail } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ListPlus, ListX } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, Dialog, Field, FormError, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useMe } from '@/lib/session';

const FINISHED = ['CLOSED', 'CANCELLED', 'EXPIRED'];

/**
 * Whether this trade is on the public About Us page, and, for the Master Admin, the control to take it off or put it
 * back. The page counts exactly what it lists, so a trade off it is in none of its figures. Other administrators see
 * where it stands only. Trial trades never appear there, so they get nothing.
 */
export function PublicListing({ trade }: { trade: AdminTradeDetail }) {
  const client = useQueryClient();
  const master = useMe().data?.isMasterAdmin === true;
  const [open, setOpen] = useState(false);
  const relist = useMutation({
    mutationFn: () => api.post('/admin/public-record/relist', { tradeId: trade.id }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success(`${trade.ref} is back on the About Us list`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  if (trade.publishMode !== 'LIVE') return null;
  const off = trade.publicUnlisting;
  return (
    <div className="border-t border-line p-3" data-testid="public-listing">
      <p className="text-[13px] font-medium">About Us page</p>
      {off ? (
        <>
          <p className="mt-1 text-[13px] text-muted">
            Not listed or counted. Taken off by {off.unlistedBy} on {formatDateTime(off.unlistedAt)}:{' '}
            <span className="text-text">“{off.reason}”</span>.
          </p>
          {master && (
            <Button
              size="sm"
              className="mt-2 w-full justify-start"
              loading={relist.isPending}
              onClick={() => relist.mutate()}
            >
              <ListPlus className="size-4" aria-hidden /> Put back on About Us
            </Button>
          )}
        </>
      ) : trade.removal ? (
        <p className="mt-1 text-[13px] text-muted">Not listed or counted while it is off subscriber screens.</p>
      ) : (
        <>
          <p className="mt-1 text-[13px] text-muted">
            {FINISHED.includes(trade.status)
              ? 'Listed and counted with the other finished signals.'
              : 'It will be listed and counted by itself when it finishes.'}
          </p>
          {master && (
            <Button variant="secondary" size="sm" className="mt-2 w-full justify-start" onClick={() => setOpen(true)}>
              <ListX className="size-4" aria-hidden /> Remove from About Us
            </Button>
          )}
        </>
      )}
      {open && <UnlistDialog trade={trade} onClose={() => setOpen(false)} />}
    </div>
  );
}

function UnlistDialog({ trade, onClose }: { trade: AdminTradeDetail; onClose: () => void }) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const unlist = useMutation({
    mutationFn: () => api.post('/admin/public-record/unlist', { tradeId: trade.id, reason: reason.trim() }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success(`${trade.ref} is off the About Us list`);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Remove this trade from the About Us page?"
      description={`${trade.ref} ${trade.symbol}`}
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-1.5 text-[13px] text-muted">
          <li className="font-medium text-text">
            Visitors to the About Us page no longer see it, and no figure there counts it.
          </li>
          <li>Subscribers still see it as before. You can put it back at any time.</li>
          <li>Your name, the reason and the trade’s outcome are written to the audit log.</li>
        </ul>
        <Field label="Reason" required hint="At least 5 characters. Kept in the audit log.">
          {(c) => (
            <Textarea
              {...c}
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Published by mistake during setup"
            />
          )}
        </Field>
        <FormError error={unlist.error} />
        <div className="flex gap-2">
          <Button
            variant="danger"
            disabled={reason.trim().length < 5}
            loading={unlist.isPending}
            onClick={() => unlist.mutate()}
          >
            <ListX className="size-4" aria-hidden /> Remove from About Us
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
