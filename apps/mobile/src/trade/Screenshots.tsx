import Ionicons from '@expo/vector-icons/Ionicons';
import type { TradeAttachmentView } from '@signaldesk/domain';
import { useRouter } from 'expo-router';
import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { apiImageSource } from '@/lib/api';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import { T } from '@/ui';

export type ShotScope = 'member' | 'admin';

/** Opens the full-screen viewer at one screenshot of a trade. */
export function useOpenShots() {
  const router = useRouter();
  return (tradeId: string, index: number, scope: ShotScope) =>
    router.push({ pathname: '/shots', params: { tradeId, index: String(index), scope } });
}

/**
 * Chart screenshots the desk attached to a trade, as a row of thumbnails: small images, loaded only when this
 * part of the page is drawn. Tap one to see it full screen.
 */
export function ScreenshotStrip({
  tradeId,
  attachments,
  scope = 'member',
}: {
  tradeId: string;
  attachments: TradeAttachmentView[];
  scope?: ShotScope;
}) {
  const c = useColors();
  const open = useOpenShots();
  if (attachments.length === 0) return null;
  return (
    <View style={{ gap: space.sm }} testID="screenshot-strip">
      <View style={styles.title}>
        <Ionicons name="images-outline" size={16} color={c.muted} />
        <T v="label" c="muted" style={{ textTransform: 'uppercase' }}>
          {`Chart screenshots (${attachments.length})`}
        </T>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {attachments.map((a, i) => (
          <Pressable
            key={a.id}
            testID={`screenshot-${i}`}
            accessibilityRole="imagebutton"
            accessibilityLabel={a.caption ? `Screenshot ${i + 1}: ${a.caption}` : `Screenshot ${i + 1}`}
            accessibilityHint="Opens it full screen"
            onPress={() => open(tradeId, i, scope)}
            style={({ pressed }) => [styles.thumb, { borderColor: c.line, opacity: pressed ? 0.8 : 1 }]}
          >
            <Image
              source={apiImageSource(a.thumbUrl)}
              style={styles.image}
              resizeMode="cover"
              accessibilityIgnoresInvertColors
            />
            {a.caption ? (
              <View style={styles.caption}>
                <T v="caption" style={{ color: '#fff' }} numberOfLines={1}>
                  {a.caption}
                </T>
              </View>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  row: { gap: space.sm },
  thumb: {
    width: 148,
    height: 104,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  image: { width: '100%', height: '100%' },
  caption: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 6,
    paddingVertical: 3,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
});
