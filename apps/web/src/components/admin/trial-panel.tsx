'use client';

import { type AdminTradeDetail, canArchiveTrade } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { buttonClass } from '@/components/styles';
import { Button, Dialog, FormError } from '@/components/ui';
import { api } from '@/lib/api';

/**
 * What only a trial trade has: a reminder of who sees it, publishing the same setup for real as a new live trade,
 * and deleting it from the lists once it is finished. Deleting archives it: the events of a published trade are an
 * append-only record and are never erased, trial or not.
 */
export function TrialPanel({ trade }: { trade: AdminTradeDetail }) {
  const client = useQueryClient();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const finished = canArchiveTrade(trade.status);
  const remove = useMutation({
    mutationFn: () =>
      api.post<{ archived: number }>('/admin/trade-archive', {
        tradeIds: [trade.id],
        expectedCount: 1,
        reason: 'Trial deleted',
      }),
    onSuccess: () => {
      toast.success(`${trade.ref} deleted from your lists`);
      setConfirming(false);
      void client.invalidateQueries({ queryKey: ['admin'] });
      router.push('/admin/trades');
    },
  });
  return (
    <div role="status" className="mb-4 rounded-xl border border-dashed border-line-strong bg-surface px-4 py-3 text-sm">
      <p>
        <span className="font-semibold">Trial.</span>{' '}
        <span className="text-muted">
          Only administrators see this trade and get its alerts, marked TRIAL. Every action works as on a live trade;
          none of it counts in results. It can never become a live trade.
        </span>
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Link href={`/admin/compose?from=${trade.id}`} className={buttonClass('secondary', 'sm')}>
          <Send className="size-3.5" aria-hidden /> Publish for real as a new trade
        </Link>
        {trade.archivedAt ? (
          <span className="text-xs text-subtle">Deleted from your lists. Its record is kept in the archive.</span>
        ) : (
          <>
            <Button size="sm" variant="ghost" disabled={!finished} onClick={() => setConfirming(true)}>
              <Trash2 className="size-3.5" aria-hidden /> Delete trial
            </Button>
            {!finished && <span className="text-xs text-subtle">Close or cancel it first to delete it.</span>}
          </>
        )}
      </div>
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          setConfirming(open);
          if (!open) remove.reset();
        }}
        title={`Delete trial ${trade.ref}?`}
        description="It leaves your trade lists. Its record of events is kept in the archive (Archive: Archived), as for every published trade, and you can put it back from there."
      >
        <div className="flex flex-col gap-3">
          <FormError error={remove.error} />
          <Button variant="danger" size="lg" loading={remove.isPending} onClick={() => remove.mutate()}>
            Delete trial
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
