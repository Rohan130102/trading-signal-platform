import Ionicons from '@expo/vector-icons/Ionicons';
import { ATTACHMENT_CAPTION_MAX, type AdminTradeDetail, type TradeAttachmentView } from '@signaldesk/domain';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Image, Pressable, StyleSheet, View } from 'react-native';
import { api, apiImageSource } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import {
  admitImages,
  newShot,
  type PendingShot,
  pickImages,
  useAttachmentLimits,
  useScreenshotQueue,
} from '@/lib/screenshots';
import { useOpenShots } from '@/trade/Screenshots';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import { Button, Card, errorMessage, Field, T, useToast } from '@/ui';

/** Picks images with the system picker and keeps those the server would accept; says why any were left out. */
function usePick(room: number, onPicked: (shots: PendingShot[]) => void) {
  const limits = useAttachmentLimits();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    setBusy(true);
    try {
      const assets = await pickImages(room);
      const { ok, problems } = admitImages(assets, room, limits);
      if (problems.length > 0)
        toast({ tone: 'warning', title: 'Some images were left out', body: problems.join('\n') });
      if (ok.length > 0) onPicked(ok.map((image) => newShot(image)));
    } catch (error) {
      toast({ tone: 'error', title: 'The photo picker did not open', body: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };
  return { pick, busy };
}

/**
 * Screenshots chosen while writing a signal. Nothing uploads yet: they go up right after the signal is published,
 * so an urgent signal is never held back by a slow upload.
 */
export function ScreenshotPicker({
  shots,
  onChange,
}: {
  shots: PendingShot[];
  onChange: (shots: PendingShot[]) => void;
}) {
  const c = useColors();
  const limits = useAttachmentLimits();
  const room = limits.maxCount - shots.length;
  const { pick, busy } = usePick(room, (added) => onChange([...shots, ...added]));
  return (
    <View style={{ gap: space.sm }} testID="compose-screenshots">
      {shots.map((shot) => (
        <View key={shot.id} style={[styles.pending, { borderColor: c.line }]}>
          <Image
            source={{ uri: shot.uri }}
            style={styles.preview}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
          />
          <View style={{ flex: 1, gap: space.xs }}>
            <Field
              testID={`shot-caption-${shot.id}`}
              label="Caption (optional)"
              value={shot.caption}
              onChangeText={(caption) =>
                onChange(
                  shots.map((s) =>
                    s.id === shot.id ? { ...s, caption: caption.slice(0, ATTACHMENT_CAPTION_MAX) } : s,
                  ),
                )
              }
              maxLength={ATTACHMENT_CAPTION_MAX}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Remove this screenshot"
            hitSlop={8}
            onPress={() => onChange(shots.filter((s) => s.id !== shot.id))}
            style={styles.icon}
          >
            <Ionicons name="close-circle" size={22} color={c.muted} />
          </Pressable>
        </View>
      ))}
      <Button
        testID="compose-add-screenshots"
        icon="images-outline"
        label={shots.length === 0 ? 'Add chart screenshots' : 'Add more'}
        disabled={room <= 0}
        loading={busy}
        onPress={() => void pick()}
      />
      <T v="caption" c="subtle">
        {`Up to ${limits.maxCount}, JPEG, PNG or WebP. They upload after the signal is sent, so the alert is never delayed.`}
      </T>
    </View>
  );
}

/** Each screenshot on its way up, with its progress, and a retry for any that failed. */
export function UploadQueue({
  shots,
  onRetry,
  onDismiss,
}: {
  shots: PendingShot[];
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const c = useColors();
  if (shots.length === 0) return null;
  const done = shots.filter((s) => s.status === 'done').length;
  return (
    <View style={{ gap: space.sm }} testID="upload-queue">
      <T v="small" c="muted">
        {done === shots.length
          ? `${done} screenshot${done === 1 ? '' : 's'} added to the trade.`
          : `Adding screenshots: ${done} of ${shots.length}. The signal itself is published.`}
      </T>
      {shots.map((shot) => (
        <View key={shot.id} style={[styles.pending, { borderColor: shot.status === 'failed' ? c.stop : c.line }]}>
          <Image source={{ uri: shot.uri }} style={styles.small} resizeMode="cover" accessibilityIgnoresInvertColors />
          <View style={{ flex: 1, gap: 4 }}>
            <T v="small" numberOfLines={1}>
              {shot.caption || 'Screenshot'}
            </T>
            {shot.status === 'failed' ? (
              <T v="caption" c="stop" numberOfLines={3}>
                {shot.error}
              </T>
            ) : (
              <View style={[styles.bar, { backgroundColor: c.raised }]}>
                <View
                  style={[
                    styles.fillBar,
                    {
                      width: `${Math.round((shot.status === 'done' ? 1 : shot.progress) * 100)}%`,
                      backgroundColor: shot.status === 'done' ? c.success : c.gold,
                    },
                  ]}
                />
              </View>
            )}
          </View>
          {shot.status === 'failed' && (
            <View style={{ gap: 4 }}>
              <Button small label="Retry" icon="refresh" onPress={() => onRetry(shot.id)} />
              <Button small variant="ghost" label="Drop" onPress={() => onDismiss(shot.id)} />
            </View>
          )}
          {shot.status === 'done' && <Ionicons name="checkmark-circle" size={20} color={c.success} />}
        </View>
      ))}
    </View>
  );
}

/** Uploads screenshots chosen in the composer once the signal exists. */
export function PublishedUploads({ tradeId, initial }: { tradeId: string; initial: PendingShot[] }) {
  const queue = useScreenshotQueue(tradeId, initial);
  return <UploadQueue shots={queue.shots} onRetry={queue.retry} onDismiss={queue.dismiss} />;
}

/** The screenshots on a trade, for the desk: add more, change a caption, take one off. */
export function AdminScreenshots({ trade }: { trade: AdminTradeDetail }) {
  const c = useColors();
  const client = useQueryClient();
  const toast = useToast();
  const open = useOpenShots();
  const queue = useScreenshotQueue(trade.id);
  const [editing, setEditing] = useState<{ id: string; caption: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const attachments = trade.attachments;
  const inFlight = queue.shots.filter((s) => s.status !== 'done').length;
  const limits = useAttachmentLimits();
  const room = limits.maxCount - attachments.length - inFlight;
  const { pick, busy } = usePick(room, (added) => queue.add(added));
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'trade', trade.id] });

  const saveCaption = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await api.patch(`/admin/trades/${trade.id}/attachments/${editing.id}`, {
        caption: editing.caption.trim() || null,
      });
      setEditing(null);
      await refresh();
    } catch (error) {
      toast({ tone: 'error', title: 'Caption not saved', body: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  const remove = (a: TradeAttachmentView) =>
    Alert.alert('Remove this screenshot?', 'Members stop seeing it at once. The record of it stays in the audit log.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          api
            .delete(`/admin/trades/${trade.id}/attachments/${a.id}`)
            .then(() => {
              haptics.notify('success');
              return refresh();
            })
            .catch((error: unknown) => toast({ tone: 'error', title: 'Not removed', body: errorMessage(error) }));
        },
      },
    ]);

  return (
    <Card style={{ gap: space.md }} testID="admin-screenshots">
      <View style={styles.head}>
        <Ionicons name="images-outline" size={18} color={c.muted} />
        <T v="strong" style={{ flex: 1 }}>
          {`Chart screenshots (${attachments.length}/${limits.maxCount})`}
        </T>
      </View>
      {attachments.length === 0 && queue.shots.length === 0 && (
        <T v="small" c="muted">
          None yet. Members see screenshots on the trade, in a protected viewer.
        </T>
      )}
      {attachments.map((a, i) => (
        <View key={a.id} style={[styles.pending, { borderColor: c.line }]}>
          <Pressable
            accessibilityRole="imagebutton"
            accessibilityLabel={`Open screenshot ${i + 1}`}
            onPress={() => open(trade.id, i, 'admin')}
          >
            <Image
              source={apiImageSource(a.thumbUrl)}
              style={styles.preview}
              resizeMode="cover"
              accessibilityIgnoresInvertColors
            />
          </Pressable>
          <View style={{ flex: 1, gap: space.xs }}>
            {editing?.id === a.id ? (
              <>
                <Field
                  testID="caption-edit"
                  label="Caption"
                  value={editing.caption}
                  onChangeText={(caption) => setEditing({ id: a.id, caption })}
                  maxLength={ATTACHMENT_CAPTION_MAX}
                  autoFocus
                />
                <View style={styles.buttons}>
                  <Button small variant="primary" label="Save" loading={saving} onPress={() => void saveCaption()} />
                  <Button small variant="ghost" label="Cancel" onPress={() => setEditing(null)} />
                </View>
              </>
            ) : (
              <>
                <T v="small" c={a.caption ? 'text' : 'subtle'} numberOfLines={3}>
                  {a.caption ?? 'No caption'}
                </T>
                <View style={styles.buttons}>
                  <Button
                    small
                    variant="ghost"
                    icon="create-outline"
                    label="Caption"
                    onPress={() => setEditing({ id: a.id, caption: a.caption ?? '' })}
                  />
                  <Button small variant="ghost" icon="trash-outline" label="Remove" onPress={() => remove(a)} />
                </View>
              </>
            )}
          </View>
        </View>
      ))}
      <UploadQueue
        shots={queue.shots.filter((s) => s.status !== 'done')}
        onRetry={queue.retry}
        onDismiss={queue.dismiss}
      />
      <Button
        testID="admin-add-screenshots"
        icon="images-outline"
        label="Add screenshots"
        disabled={room <= 0}
        loading={busy}
        onPress={() => void pick()}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pending: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: space.sm,
  },
  preview: { width: 84, height: 64, borderRadius: radius.sm, backgroundColor: '#000' },
  small: { width: 52, height: 40, borderRadius: radius.sm, backgroundColor: '#000' },
  icon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  bar: { height: 4, borderRadius: 2, overflow: 'hidden' },
  fillBar: { height: 4, borderRadius: 2 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
});
