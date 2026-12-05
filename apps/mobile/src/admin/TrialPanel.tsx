import { type AdminTradeDetail, canArchiveTrade } from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Alert, View } from 'react-native';
import { api } from '@/lib/api';
import { space } from '@/theme/tokens';
import { Button, errorMessage, Notice, T, useToast } from '@/ui';

/**
 * What only a trial trade has: who sees it, publishing the same setup for real as a new live trade, and deleting
 * it from the lists once it is finished. Deleting archives it: the events of a published trade are an append-only
 * record and are never erased, trial or not.
 */
export function TrialPanel({ trade }: { trade: AdminTradeDetail }) {
  const router = useRouter();
  const client = useQueryClient();
  const toast = useToast();
  const finished = canArchiveTrade(trade.status);
  const remove = useMutation({
    mutationFn: () =>
      api.post('/admin/trade-archive', { tradeIds: [trade.id], expectedCount: 1, reason: 'Trial deleted' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast({ tone: 'success', title: `${trade.ref} deleted from your lists` });
      router.back();
    },
    onError: (error) => toast({ tone: 'error', title: 'Not deleted', body: errorMessage(error) }),
  });
  const confirm = () =>
    Alert.alert(
      `Delete trial ${trade.ref}?`,
      'It leaves your trade lists. Its record of events is kept in the archive, as for every published trade.',
      [
        { text: 'Keep it', style: 'cancel' },
        { text: 'Delete trial', style: 'destructive', onPress: () => remove.mutate() },
      ],
    );
  return (
    <View style={{ gap: space.sm }} testID="trial-panel">
      <Notice tone="neutral" icon="flask-outline" title="Trial">
        Only administrators see this trade and get its alerts, marked TRIAL. Every action works as on a live trade; none
        of it counts in results. It can never become a live trade.
      </Notice>
      <Button
        testID="trial-publish-live"
        label="Publish for real as a new trade"
        icon="send-outline"
        onPress={() => router.push({ pathname: '/compose', params: { from: trade.id } })}
      />
      {trade.archivedAt ? (
        <T v="small" c="subtle">
          Deleted from your lists. Its record is kept in the archive.
        </T>
      ) : (
        <>
          <Button
            testID="trial-delete"
            label="Delete trial"
            icon="trash-outline"
            variant="ghost"
            disabled={!finished}
            loading={remove.isPending}
            onPress={confirm}
          />
          {!finished && (
            <T v="caption" c="subtle" center>
              Close or cancel it first to delete it.
            </T>
          )}
        </>
      )}
    </View>
  );
}
