import { DELETE_CONFIRMATION } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { space } from '@/theme/tokens';
import { Button, Field, FormError, Notice, Sheet, T, useToast } from '@/ui';

/**
 * The Master Admin deleting a finished trade. A reason and the typed word are needed, and the sheet says plainly
 * what happens: gone for everyone and out of every figure, but kept so it can be restored.
 */
export function DeleteTradeSheet({
  trade,
  onClose,
}: {
  trade: { id: string; ref: string; symbol: string };
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const remove = useMutation({
    mutationFn: () =>
      api.post<{ deleted: number }>('/admin/trade-deletions', {
        tradeIds: [trade.id],
        expectedCount: 1,
        reason: reason.trim(),
        confirm: typed.trim(),
      }),
    onSuccess: () => {
      haptics.notify('success');
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast({ tone: 'success', title: `${trade.ref} deleted` });
      onClose();
    },
  });
  const ready = reason.trim().length >= 5 && typed.trim() === DELETE_CONFIRMATION;
  return (
    <Sheet
      testID="delete-trade"
      title="Delete this trade?"
      subtitle={`${trade.ref} · ${trade.symbol}`}
      onClose={onClose}
      footer={
        <View style={{ gap: space.sm }}>
          <FormError error={remove.error} />
          <Button
            testID="delete-confirm"
            label="Delete trade"
            variant="danger"
            large
            heavy
            disabled={!ready}
            loading={remove.isPending}
            onPress={() => remove.mutate()}
          />
        </View>
      }
    >
      <T c="muted">Nobody sees it any more: subscribers, other administrators and visitors to the About Us page.</T>
      <Notice tone="neutral" icon="stats-chart-outline" title="Out of every figure">
        No figure counts it, on the About Us page or in Performance. It is kept with every update and exit, so it can be
        restored: from this page, or from Trades, Filters, Deleted on the web.
      </Notice>
      <Field
        testID="delete-reason"
        label="Reason"
        hint="At least 5 characters. Kept in the audit log with your name and the trade's outcome."
        value={reason}
        onChangeText={setReason}
        multiline
      />
      <Field
        testID="delete-typed"
        label={`Type ${DELETE_CONFIRMATION} to confirm`}
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="characters"
        autoCorrect={false}
      />
    </Sheet>
  );
}
