import type { AdminTradeDetail, TradeDetail } from '@signaldesk/domain';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { api } from '@/lib/api';
import { useScreenProtection } from '@/security/Protected';
import { ScreenshotViewer, type ViewerImage } from '@/trade/ScreenshotViewer';
import { ErrorState, Loading, ModalFrame } from '@/ui';

/** Members' screens with signal content stay protected here too: this is a screen of the same window. */
function Protect() {
  useScreenProtection('shots', 'trade');
  return null;
}

/**
 * Full-screen screenshots of one trade. The pictures come from the trade already loaded (the same query the
 * trade page uses), so the server's own checks decide what can be seen.
 */
function Shots() {
  const router = useRouter();
  const { tradeId, index, scope, url, w, h } = useLocalSearchParams<{
    tradeId: string;
    index?: string;
    scope?: string;
    /** A single image (feedback screenshots, for administrators): its API path and size. */
    url?: string;
    w?: string;
    h?: string;
  }>();
  const single = scope === 'feedback';
  const admin = scope === 'admin' || single;
  const member = useQuery({
    queryKey: ['trade', tradeId],
    queryFn: () => api.get<TradeDetail>(`/trades/${tradeId}`),
    enabled: !admin && !single && Boolean(tradeId),
  });
  const desk = useQuery({
    queryKey: ['admin', 'trade', tradeId],
    queryFn: () => api.get<AdminTradeDetail>(`/admin/trades/${tradeId}`),
    enabled: scope === 'admin' && Boolean(tradeId),
  });
  const source = scope === 'admin' ? desk : member;
  const fromTrade: ViewerImage[] = (source.data?.attachments ?? []).map((a) => ({
    id: a.id,
    url: a.url,
    caption: a.caption,
    width: a.width,
    height: a.height,
  }));
  // Only API paths of this app's own images are shown here.
  const singleUrl = single && url?.startsWith('/admin/feedback/') ? url : null;
  const images: ViewerImage[] = singleUrl
    ? [{ id: tradeId, url: singleUrl, caption: null, width: Number(w) || 1, height: Number(h) || 1 }]
    : fromTrade;
  const close = () => (router.canGoBack() ? router.back() : router.replace(admin ? '/dashboard' : '/feed'));
  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <StatusBar style="light" />
      {!admin && <Protect />}
      {!single && source.isPending && <Loading rows={1} label="Loading screenshots" />}
      {!single && source.isError && <ErrorState error={source.error} onRetry={() => void source.refetch()} />}
      {(single || source.data) && (
        <ScreenshotViewer images={images} initialIndex={Number(index ?? 0) || 0} onClose={close} />
      )}
    </View>
  );
}

export default function ShotsScreen() {
  return (
    <ModalFrame>
      <Shots />
    </ModalFrame>
  );
}
