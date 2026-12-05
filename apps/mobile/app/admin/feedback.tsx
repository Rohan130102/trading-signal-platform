import Ionicons from '@expo/vector-icons/Ionicons';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUS_LABELS,
  type FeedbackCategory,
  type FeedbackPage,
  type FeedbackRow,
  type FeedbackStatus,
  formatDateTime,
} from '@signaldesk/domain';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, apiImageSource, queryString } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import {
  Badge,
  Button,
  Chip,
  ChipRow,
  EmptyState,
  errorMessage,
  ErrorState,
  Field,
  Loading,
  Refresh,
  Sheet,
  T,
  useRefresh,
  useToast,
} from '@/ui';

const STATUS_TONE = { NEW: 'update', REVIEWED: 'buy', RESOLVED: 'success' } as const;

function Rating({ value }: { value: number | null }) {
  const c = useColors();
  if (value === null) return null;
  return (
    <View style={styles.line} accessible accessibilityLabel={`Rated ${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Ionicons
          key={n}
          name={n <= value ? 'star' : 'star-outline'}
          size={12}
          color={n <= value ? c.gold : c.subtle}
        />
      ))}
    </View>
  );
}

/** One piece of feedback in full, with who sent it and the buttons that move it along. */
function FeedbackDetail({ item, onClose }: { item: FeedbackRow; onClose: () => void }) {
  const c = useColors();
  const router = useRouter();
  const client = useQueryClient();
  const toast = useToast();
  const setStatus = useMutation({
    mutationFn: (status: FeedbackStatus) => api.put(`/admin/feedback/${item.id}/status`, { status }),
    onSuccess: (_r, status) => {
      haptics.notify('success');
      toast({ tone: 'success', title: `Marked ${FEEDBACK_STATUS_LABELS[status].toLowerCase()}` });
      void client.invalidateQueries({ queryKey: ['admin', 'feedback'] });
      void client.invalidateQueries({ queryKey: ['admin', 'inbox'] });
      onClose();
    },
    onError: (error) => toast({ tone: 'error', title: 'Nothing was changed', body: errorMessage(error) }),
  });
  const shot = item.screenshot;
  return (
    <Sheet
      title={FEEDBACK_CATEGORY_LABELS[item.category]}
      subtitle={`${FEEDBACK_STATUS_LABELS[item.status]} · ${formatDateTime(item.createdAt)}`}
      onClose={onClose}
      testID="feedback-detail"
      footer={
        <View style={{ gap: space.sm }}>
          {item.status === 'NEW' && (
            <Button
              testID="feedback-mark-reviewed"
              label="Mark reviewed"
              variant="primary"
              large
              loading={setStatus.isPending && setStatus.variables === 'REVIEWED'}
              onPress={() => setStatus.mutate('REVIEWED')}
            />
          )}
          {item.status !== 'RESOLVED' && (
            <Button
              testID="feedback-mark-resolved"
              label="Mark resolved"
              variant={item.status === 'NEW' ? 'secondary' : 'primary'}
              large={item.status !== 'NEW'}
              loading={setStatus.isPending && setStatus.variables === 'RESOLVED'}
              onPress={() => setStatus.mutate('RESOLVED')}
            />
          )}
          {item.status !== 'NEW' && (
            <Button
              testID="feedback-reopen"
              label="Reopen"
              variant="ghost"
              loading={setStatus.isPending && setStatus.variables === 'NEW'}
              onPress={() => setStatus.mutate('NEW')}
            />
          )}
        </View>
      }
    >
      <Rating value={item.rating} />
      <T selectable>{item.message}</T>
      {shot && (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel="Open the screenshot full screen"
          onPress={() =>
            router.push({
              pathname: '/shots',
              params: {
                scope: 'feedback',
                tradeId: item.id,
                url: shot.url,
                w: String(shot.width),
                h: String(shot.height),
              },
            })
          }
          style={[styles.shot, { borderColor: c.line }]}
        >
          <Image source={apiImageSource(shot.thumbUrl)} style={styles.shotImage} resizeMode="cover" />
        </Pressable>
      )}
      <View style={[styles.member, { backgroundColor: c.raised }]}>
        <T v="strong">{item.member.name}</T>
        <T v="small" c="muted" num>
          {item.member.loginId}
        </T>
        {item.member.email ? (
          <Pressable onPress={() => void Linking.openURL(`mailto:${item.member.email}`)} accessibilityRole="link">
            <T v="small" c="buy">
              {item.member.email}
            </T>
          </Pressable>
        ) : null}
        {item.member.phone ? (
          <T v="small" c="muted" num>
            {item.member.phone}
          </T>
        ) : null}
        <Button
          small
          variant="ghost"
          icon="person-outline"
          label="Open member"
          onPress={() => {
            onClose();
            router.push(`/admin/subscribers/${item.member.id}`);
          }}
        />
      </View>
      {(item.platform || item.appVersion) && (
        <T v="caption" c="subtle">
          {[item.platform, item.appVersion ? `version ${item.appVersion}` : null].filter(Boolean).join(' · ')}
        </T>
      )}
    </Sheet>
  );
}

/** Private feedback from members, newest first. New ones are counted on the More tab until marked. */
export default function FeedbackInbox() {
  const c = useColors();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<FeedbackStatus | ''>('');
  const [category, setCategory] = useState<FeedbackCategory | ''>('');
  const [open, setOpen] = useState<FeedbackRow | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const list = useInfiniteQuery({
    queryKey: ['admin', 'feedback', q, status, category],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api.get<FeedbackPage>(`/admin/feedback${queryString({ q, status, category, page: pageParam, pageSize: 25 })}`),
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
    refetchInterval: 30_000,
  });
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const newCount = list.data?.pages[0]?.newCount ?? 0;
  const pull = useRefresh(useCallback(() => list.refetch(), [list]));

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]} edges={['bottom']}>
      <FlatList
        testID="feedback-inbox"
        data={rows}
        keyExtractor={(f) => f.id}
        contentContainerStyle={styles.list}
        refreshControl={<Refresh {...pull} />}
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
        }}
        ListHeaderComponent={
          <View style={styles.header}>
            <Field
              testID="feedback-search"
              label="Search"
              placeholder="Words in the message, member name or login"
              value={search}
              onChangeText={setSearch}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <ChipRow>
              <Chip label="All" on={status === ''} onPress={() => setStatus('')} />
              {(['NEW', 'REVIEWED', 'RESOLVED'] as const).map((s) => (
                <Chip
                  key={s}
                  testID={`feedback-status-${s}`}
                  label={s === 'NEW' && newCount > 0 ? `New (${newCount})` : FEEDBACK_STATUS_LABELS[s]}
                  on={status === s}
                  onPress={() => setStatus(s)}
                />
              ))}
            </ChipRow>
            <ChipRow>
              <Chip label="Any topic" on={category === ''} onPress={() => setCategory('')} />
              {FEEDBACK_CATEGORIES.map((cat) => (
                <Chip
                  key={cat}
                  label={FEEDBACK_CATEGORY_LABELS[cat]}
                  on={category === cat}
                  onPress={() => setCategory(cat)}
                />
              ))}
            </ChipRow>
            {list.isPending && <Loading rows={3} label="Loading feedback" />}
            {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
          </View>
        }
        ListEmptyComponent={
          list.data ? (
            <EmptyState icon="chatbubble-ellipses-outline" title="No feedback matches">
              Members send feedback from their Account screen.
            </EmptyState>
          ) : undefined
        }
        ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator style={{ margin: space.lg }} /> : undefined}
        ItemSeparatorComponent={() => <View style={{ height: space.sm }} />}
        renderItem={({ item }) => (
          <Pressable
            testID={`feedback-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={`${item.status === 'NEW' ? 'New. ' : ''}${FEEDBACK_CATEGORY_LABELS[item.category]} from ${item.member.name}. ${item.message}`}
            onPress={() => setOpen(item)}
            style={({ pressed }) => [
              styles.row,
              { backgroundColor: c.surface, borderColor: item.status === 'NEW' ? c.gold : c.line },
              pressed && { opacity: 0.75 },
            ]}
          >
            <View style={styles.line}>
              {item.status === 'NEW' && <View style={[styles.dot, { backgroundColor: c.gold }]} />}
              <T v="small" style={{ fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>
                {FEEDBACK_CATEGORY_LABELS[item.category]}
              </T>
              <Badge tone={STATUS_TONE[item.status]}>{FEEDBACK_STATUS_LABELS[item.status]}</Badge>
              <View style={{ flex: 1 }} />
              {item.screenshot && <Ionicons name="image-outline" size={14} color={c.muted} />}
              <Rating value={item.rating} />
            </View>
            <T v="small" numberOfLines={2}>
              {item.message}
            </T>
            <T v="caption" c="subtle" num numberOfLines={1}>
              {`${item.member.name} · ${formatDateTime(item.createdAt)}`}
            </T>
          </Pressable>
        )}
      />
      {open && <FeedbackDetail item={open} onClose={() => setOpen(null)} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { padding: space.lg, paddingBottom: space.xxl, flexGrow: 1 },
  header: { gap: space.md, marginBottom: space.md },
  row: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: space.md, gap: 4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  shot: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden', alignSelf: 'flex-start' },
  shotImage: { width: 200, height: 140, backgroundColor: '#000' },
  member: { borderRadius: radius.md, padding: space.md, gap: 2, alignItems: 'flex-start' },
});
