'use client';

import { DELETE_CONFIRMATION, TERMINAL_STATUSES, type TradeStatus } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, Dialog, Field, FormError, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

export interface DeletableTrade {
  id: string;
  ref: string;
  symbol: string;
  status: TradeStatus;
  deletedAt?: string | null;
}

export const canDelete = (t: DeletableTrade) => TERMINAL_STATUSES.includes(t.status) && !t.deletedAt;

/**
 * The Master Admin deleting finished trades. Asks for a reason and the typed word, and says plainly what happens:
 * gone for everyone and out of every figure, but kept in the database so it can be restored.
 */
export function DeleteTradesDialog({
  trades,
  onClose,
  onDone,
}: {
  trades: DeletableTrade[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const remove = useMutation({
    mutationFn: () =>
      api.post<{ deleted: number }>('/admin/trade-deletions', {
        tradeIds: trades.map((t) => t.id),
        expectedCount: trades.length,
        reason: reason.trim(),
        confirm: typed.trim(),
      }),
    onSuccess: (r) => {
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success(r.deleted === 1 ? `${trades[0]?.ref ?? 'Trade'} deleted` : `${r.deleted} trades deleted`);
      onDone?.();
      onClose();
    },
  });
  const ready = reason.trim().length >= 5 && typed.trim() === DELETE_CONFIRMATION;
  const one = trades.length === 1;
  return (
    <Dialog
      open
      sheet
      onOpenChange={(o) => !o && onClose()}
      title={one ? 'Delete this trade?' : `Delete ${trades.length} trades?`}
      description={trades.map((t) => `${t.ref} ${t.symbol}`).join(', ')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            className="flex-1"
            disabled={!ready}
            loading={remove.isPending}
            onClick={() => remove.mutate()}
          >
            <Trash2 className="size-4" aria-hidden /> {one ? 'Delete trade' : `Delete ${trades.length} trades`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-1.5 text-[13px] text-muted">
          <li>
            Nobody sees {one ? 'it' : 'them'} any more: subscribers, other administrators and visitors to the About Us
            page.
          </li>
          <li className="font-medium text-text">
            No figure counts {one ? 'it' : 'them'}: not the About Us page, not Performance.
          </li>
          <li>
            Kept in the database with every update and exit, so you can restore {one ? 'it' : 'them'} from Trades,
            Filters, Deleted.
          </li>
          <li>Your name, the reason and the outcome are written to the audit log.</li>
        </ul>
        <Field label="Reason" required hint="At least 5 characters. Kept in the audit log.">
          {(c) => (
            <Textarea
              {...c}
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Test trade published as live by mistake"
            />
          )}
        </Field>
        <Field label={`Type ${DELETE_CONFIRMATION} to confirm`} required>
          {(c) => (
            <Input
              {...c}
              autoCapitalize="characters"
              autoComplete="off"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          )}
        </Field>
        <FormError error={remove.error} />
      </div>
    </Dialog>
  );
}

export function useRestoreDeleted(onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api.post<{ restored: number }>('/admin/trade-deletions/restore', { tradeIds: ids }),
    onSuccess: (r) => {
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success(r.restored === 1 ? 'Trade restored' : `${r.restored} trades restored`);
      onDone?.();
    },
    onError: (error: Error) => toast.error(error.message),
  });
}
