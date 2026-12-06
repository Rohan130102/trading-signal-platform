import { type AdminTradeDetail, formatDateTime, TERMINAL_STATUSES } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { space } from '@/theme/tokens';
import { Button, Card, errorMessage, Field, FormError, Notice, Sheet, T, useToast } from '@/ui';

/**
 * Whether this trade is on the list of signals on the public About Us page, and the control to take it off or put
 * it back. Any administrator. Trial trades never appear there, so they get nothing.
 */
export function PublicListing({ trade }: { trade: AdminTradeDetail }) {
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const relist = useMutation({
    mutationFn: () => api.post('/admin/public-record/relist', { tradeId: trade.id }),
    onSuccess: () => {
      haptics.notify('success');
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast({ tone: 'success', title: `${trade.ref} is back on the About Us list` });
    },
    onError: (error) => toast({ tone: 'error', title: 'Not listed again', body: errorMessage(error) }),
  });
  if (trade.publishMode !== 'LIVE') return null;
  const off = trade.publicUnlisting;
  return (
    <Card style={{ gap: space.sm }} testID="public-listing">
      <T v="label">About Us page</T>
      {off ? (
        <>
          <T v="small" c="muted">
            {`Not listed. Taken off by ${off.unlistedBy}, ${formatDateTime(off.unlistedAt)}: “${off.reason}”. Still counted in every figure there.`}
          </T>
          <Button
            testID="public-relist"
            label="List on About Us again"
            icon="list-outline"
            loading={relist.isPending}
            onPress={() => relist.mutate()}
          />
        </>
      ) : (
        <>
          <T v="small" c="muted">
            {TERMINAL_STATUSES.includes(trade.status)
              ? 'Listed with the other finished signals.'
              : 'It will be listed by itself when it finishes.'}
          </T>
          <Button
            testID="public-unlist-open"
            label="Remove from About Us"
            icon="eye-off-outline"
            onPress={() => setOpen(true)}
          />
        </>
      )}
      {open && <UnlistSheet trade={trade} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function UnlistSheet({ trade, onClose }: { trade: AdminTradeDetail; onClose: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const unlist = useMutation({
    mutationFn: () => api.post('/admin/public-record/unlist', { tradeId: trade.id, reason: reason.trim() }),
    onSuccess: () => {
      haptics.notify('success');
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast({ tone: 'success', title: `${trade.ref} is off the About Us list` });
      onClose();
    },
  });
  return (
    <Sheet
      testID="public-unlist"
      title="Remove from the About Us page?"
      subtitle={`${trade.ref} · ${trade.symbol}`}
      onClose={onClose}
      footer={
        <View style={{ gap: space.sm }}>
          <FormError error={unlist.error} />
          <Button
            testID="public-unlist-confirm"
            label="Remove from About Us"
            variant="danger"
            large
            heavy
            disabled={reason.trim().length < 5}
            loading={unlist.isPending}
            onPress={() => unlist.mutate()}
          />
        </View>
      }
    >
      <T c="muted">
        Visitors to the About Us page no longer see it in the list of signals. Subscribers still see it as before.
      </T>
      <Notice tone="neutral" icon="stats-chart-outline" title="Still counted in every figure">
        The page keeps counting it and says how many signals are counted but not listed, so leaving out a losing trade
        never improves the results. You can list it again at any time.
      </Notice>
      <Field
        testID="public-unlist-reason"
        label="Reason"
        hint="At least 5 characters. Kept in the audit log with your name and the trade's outcome."
        value={reason}
        onChangeText={setReason}
        multiline
      />
    </Sheet>
  );
}
