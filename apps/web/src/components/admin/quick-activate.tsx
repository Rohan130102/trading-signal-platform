'use client';

import { type AdminTradeDetail, STATUS_LABELS, type TradeSummary } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Play } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { buttonClass } from '@/components/styles';
import { ActionDialog } from '@/components/admin/trade-actions';
import { Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

/**
 * Activates an awaiting trade from a list, through the very same dialog and server operation as the trade page.
 * The trade is read fresh first: if it expired, was cancelled or was activated by someone else meanwhile, nothing
 * is sent and the lists are refreshed. The dialog sends the version it was opened on and one key per press, so a
 * second administrator, a double tap or a retry cannot activate it twice. Also on the composer's "Published as"
 * screen, beside "Open trade".
 */
export function ActivateButton({
  trade,
  className,
  size = 'sm',
}: {
  trade: Pick<TradeSummary, 'id'>;
  className?: string;
  size?: 'sm' | 'lg';
}) {
  const client = useQueryClient();
  const [detail, setDetail] = useState<AdminTradeDetail | null>(null);
  const load = useMutation({
    mutationFn: () => api.get<AdminTradeDetail>(`/admin/trades/${trade.id}`),
    onSuccess: (fresh) => {
      client.setQueryData(['admin', 'trade', trade.id], fresh);
      if (!fresh.allowedActions.includes('ACTIVATE')) {
        toast.warning(`${fresh.ref} can no longer be activated. It is ${STATUS_LABELS[fresh.status].toLowerCase()}.`);
        void client.invalidateQueries({ queryKey: ['admin'] });
        return;
      }
      setDetail(fresh);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not open the trade'),
  });
  return (
    <>
      <Button
        size={size}
        variant="primary"
        className={className}
        loading={load.isPending}
        onClick={() => load.mutate()}
      >
        <Play className={size === 'lg' ? 'size-4' : 'size-3.5'} aria-hidden /> Activate Trade
      </Button>
      {detail && <ActionDialog trade={detail} kind="ACTIVATE" quick onClose={() => setDetail(null)} />}
    </>
  );
}

/** "Open Trade | Activate Trade", side by side, for a trade awaiting entry. */
export function AwaitingActions({ trade }: { trade: TradeSummary }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Link href={`/admin/trades/${trade.id}`} className={buttonClass('secondary', 'sm')}>
        <ExternalLink className="size-3.5" aria-hidden /> Open Trade
      </Link>
      <ActivateButton trade={trade} />
    </div>
  );
}
