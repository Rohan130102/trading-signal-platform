import Ionicons from '@expo/vector-icons/Ionicons';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_MESSAGE_MIN,
  FEEDBACK_STATUS_LABELS,
  type FeedbackCategory,
  type FeedbackSubmitted,
  formatDateTime,
  type MyFeedbackItem,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Image, Platform, Pressable, StyleSheet, View } from 'react-native';
import { api, type LocalImage, uploadImage } from '@/lib/api';
import { APP_VERSION } from '@/lib/config';
import { haptics } from '@/lib/haptics';
import { newKey } from '@/lib/ids';
import { admitImages, pickImages } from '@/lib/screenshots';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import {
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  errorMessage,
  Field,
  FormError,
  ListRow,
  SectionTitle,
  Sheet,
  T,
  useToast,
} from '@/ui';

/** The feedback screenshot limits: one image, the same kinds and size as trade screenshots. */
const SCREENSHOT_LIMITS = {
  maxCount: 1,
  maxBytes: 12 * 1024 * 1024,
  mimeTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
};

function Stars({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const c = useColors();
  return (
    <View style={{ gap: space.xs }}>
      <T v="small" c="muted" style={{ fontWeight: '600' }}>
        Rating (optional)
      </T>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable
            key={n}
            testID={`rating-${n}`}
            accessibilityRole="radio"
            accessibilityLabel={`${n} of 5`}
            accessibilityState={{ checked: value === n }}
            onPress={() => {
              haptics.selection();
              onChange(value === n ? null : n);
            }}
            style={styles.star}
          >
            <Ionicons
              name={value !== null && n <= value ? 'star' : 'star-outline'}
              size={28}
              color={value !== null && n <= value ? c.gold : c.subtle}
            />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/**
 * Private feedback to the desk: what it is about, an optional rating, the message and an optional screenshot.
 * The same key is kept until it is sent, so a double tap or a retry sends it once. If the screenshot fails, the
 * message has still arrived and only the screenshot is retried.
 */
function FeedbackSheet({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const c = useColors();
  const [category, setCategory] = useState<FeedbackCategory | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [image, setImage] = useState<LocalImage | null>(null);
  const [key] = useState(newKey);
  const [sent, setSent] = useState<{ id: string; screenshot: 'none' | 'uploading' | 'failed' | 'done' } | null>(null);
  const [shotError, setShotError] = useState<string | null>(null);

  const attach = async (id: string, picked: LocalImage) => {
    setSent({ id, screenshot: 'uploading' });
    setShotError(null);
    try {
      await uploadImage(`/me/feedback/${id}/screenshot`, picked);
      setSent({ id, screenshot: 'done' });
      void client.invalidateQueries({ queryKey: ['my-feedback'] });
    } catch (error) {
      setShotError(errorMessage(error));
      setSent({ id, screenshot: 'failed' });
    }
  };

  const submit = useMutation({
    mutationFn: () =>
      api.post<FeedbackSubmitted>('/me/feedback', {
        category,
        rating,
        message: message.trim(),
        idempotencyKey: key,
        appVersion: APP_VERSION || undefined,
        platform: Platform.OS === 'ios' ? 'ios' : 'android',
      }),
    onSuccess: async (result) => {
      haptics.notify('success');
      void client.invalidateQueries({ queryKey: ['my-feedback'] });
      if (image) await attach(result.id, image);
      else setSent({ id: result.id, screenshot: 'none' });
    },
  });

  const pick = async () => {
    try {
      const assets = await pickImages(1);
      const { ok, problems } = admitImages(assets, 1, SCREENSHOT_LIMITS);
      if (problems.length > 0)
        toast({ tone: 'warning', title: 'That image cannot be used', body: problems.join('\n') });
      if (ok[0]) setImage(ok[0]);
    } catch (error) {
      toast({ tone: 'error', title: 'The photo picker did not open', body: errorMessage(error) });
    }
  };

  const length = message.trim().length;
  const valid = category !== null && length >= FEEDBACK_MESSAGE_MIN && length <= FEEDBACK_MESSAGE_MAX;

  if (sent) {
    return (
      <Sheet title="Thank you" onClose={onClose} testID="feedback-sent">
        <View style={{ gap: space.md }} accessibilityLiveRegion="polite">
          <T>Your feedback reached the team. You can see where it stands under Account.</T>
          {sent.screenshot === 'uploading' && (
            <T v="small" c="muted">
              Adding your screenshot…
            </T>
          )}
          {sent.screenshot === 'failed' && image && (
            <View style={[styles.failed, { backgroundColor: c.stopSoft }]}>
              <T v="small" c="stop">
                {shotError}
              </T>
              <T v="small">Your message itself was sent.</T>
              <Button small icon="refresh" label="Retry screenshot" onPress={() => void attach(sent.id, image)} />
            </View>
          )}
          <Button testID="feedback-done" variant="primary" large label="Done" onPress={onClose} />
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet
      title="Send feedback"
      subtitle="Private: only the SignalEx team reads it. Other members never see it."
      onClose={onClose}
      testID="feedback-sheet"
      footer={
        <>
          <FormError error={submit.error} />
          {!category && (
            <T v="caption" c="subtle" center>
              Choose what it is about to send.
            </T>
          )}
          <Button
            testID="feedback-submit"
            variant="primary"
            large
            heavy
            label="Send feedback"
            loading={submit.isPending}
            disabled={!valid}
            onPress={() => submit.mutate()}
          />
        </>
      }
    >
      <View style={{ gap: space.xs }}>
        <T v="small" c="muted" style={{ fontWeight: '600' }}>
          What is it about?
        </T>
        <View style={styles.wrap}>
          {FEEDBACK_CATEGORIES.map((cat) => (
            <Chip
              key={cat}
              testID={`feedback-category-${cat}`}
              label={FEEDBACK_CATEGORY_LABELS[cat]}
              on={category === cat}
              onPress={() => setCategory(cat)}
            />
          ))}
        </View>
      </View>
      <Stars value={rating} onChange={setRating} />
      <Field
        testID="feedback-message"
        label="Your message"
        hint={`${length} / ${FEEDBACK_MESSAGE_MAX}${length > 0 && length < FEEDBACK_MESSAGE_MIN ? ' · a little more, please' : ''}`}
        value={message}
        onChangeText={setMessage}
        multiline
        maxLength={FEEDBACK_MESSAGE_MAX}
        placeholder="What works, what does not, what you would like to see…"
      />
      {image ? (
        <View style={styles.row}>
          <Image
            source={{ uri: image.uri }}
            style={styles.preview}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
          />
          <T v="small" c="muted" style={{ flex: 1 }}>
            Screenshot attached
          </T>
          <Button small variant="ghost" icon="close" label="Remove" onPress={() => setImage(null)} />
        </View>
      ) : (
        <Button
          testID="feedback-add-screenshot"
          icon="image-outline"
          label="Add a screenshot (optional)"
          onPress={() => void pick()}
        />
      )}
    </Sheet>
  );
}

const STATUS_TONE = { NEW: 'neutral', REVIEWED: 'buy', RESOLVED: 'success' } as const;

/** On the member's Account screen: send private feedback, and see what happened to what was sent. */
export function FeedbackSection() {
  const [open, setOpen] = useState(false);
  const mine = useQuery({
    queryKey: ['my-feedback'],
    queryFn: () => api.get<{ items: MyFeedbackItem[] }>('/me/feedback'),
  });
  const items = mine.data?.items ?? [];
  return (
    <>
      <SectionTitle>Feedback to the team</SectionTitle>
      <Card padded={false} style={{ paddingHorizontal: space.lg }} testID="feedback-section">
        <ListRow
          testID="feedback-open"
          icon="chatbubble-ellipses-outline"
          title="Send feedback"
          subtitle="Ideas, problems, anything about SignalEx. Private to the team."
          onPress={() => setOpen(true)}
        />
        {items.slice(0, 5).map((f) => (
          <View key={f.id}>
            <Divider />
            <View style={styles.item}>
              <View style={[styles.row, { gap: space.sm }]}>
                <T v="small" style={{ fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>
                  {FEEDBACK_CATEGORY_LABELS[f.category]}
                </T>
                <Badge tone={STATUS_TONE[f.status]}>{FEEDBACK_STATUS_LABELS[f.status]}</Badge>
              </View>
              <T v="small" c="muted" numberOfLines={2}>
                {f.message}
              </T>
              <T v="caption" c="subtle" num>
                {formatDateTime(f.createdAt)}
              </T>
            </View>
          </View>
        ))}
      </Card>
      {open && <FeedbackSheet onClose={() => setOpen(false)} />}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  star: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  preview: { width: 64, height: 64, borderRadius: radius.sm },
  failed: { borderRadius: radius.md, padding: space.md, gap: space.sm },
  item: { paddingVertical: space.md, gap: 2 },
});
