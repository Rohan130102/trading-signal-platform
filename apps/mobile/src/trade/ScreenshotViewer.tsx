import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  type GestureResponderEvent,
  Image,
  PanResponder,
  type PanResponderGestureState,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiImageSource } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { space } from '@/theme/tokens';
import { T } from '@/ui';

export interface ViewerImage {
  id: string;
  /** API path of the full image. */
  url: string;
  caption: string | null;
  width: number;
  height: number;
}

const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 280;
const ZOOMED = 1.01;

type Touches = GestureResponderEvent['nativeEvent']['touches'];
const distance = (t: Touches) =>
  Math.hypot((t[0]?.pageX ?? 0) - (t[1]?.pageX ?? 0), (t[0]?.pageY ?? 0) - (t[1]?.pageY ?? 0));
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

/**
 * One picture that can be pinched (up to 5×), dragged when enlarged, double-tapped to zoom in or out, and swiped
 * sideways at normal size to move to the next one. Built on the platform's own touch handling, so it needs no extra
 * native module.
 */
function ZoomableImage({
  image,
  pageW,
  pageH,
  enterFrom,
  onSwipe,
  onTap,
}: {
  image: ViewerImage;
  pageW: number;
  pageH: number;
  /** -1 or 1 when arriving from a swipe, so the new picture slides in from that side. */
  enterFrom: number;
  /** Returns false when there is no picture that way. */
  onSwipe: (direction: 1 | -1) => boolean;
  onTap: () => void;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(enterFrom * pageW * 0.3)).current;
  const ty = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(enterFrom ? 0 : 1)).current;
  const now = useRef({ scale: 1, tx: enterFrom * pageW * 0.3, ty: 0 });
  const base = useRef({ touches: 0, dist: 0, scale: 1, tx: 0, ty: 0, dx: 0, dy: 0 });
  const lastTap = useRef(0);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  const aspect = image.width > 0 && image.height > 0 ? image.width / image.height : 1;
  const fitW = Math.min(pageW, pageH * aspect);
  const fitH = fitW / aspect;
  const bounds = (s: number) => ({ x: Math.max(0, (fitW * s - pageW) / 2), y: Math.max(0, (fitH * s - pageH) / 2) });

  const set = (s: number, x: number, y: number) => {
    now.current = { scale: s, tx: x, ty: y };
    scale.setValue(s);
    tx.setValue(x);
    ty.setValue(y);
  };
  const animateTo = (s: number, x: number, y: number) => {
    now.current = { scale: s, tx: x, ty: y };
    Animated.parallel([
      Animated.spring(scale, { toValue: s, useNativeDriver: true, damping: 20, stiffness: 220 }),
      Animated.spring(tx, { toValue: x, useNativeDriver: true, damping: 20, stiffness: 220 }),
      Animated.spring(ty, { toValue: y, useNativeDriver: true, damping: 20, stiffness: 220 }),
    ]).start();
  };

  // Arrive: slide the short way in from the side swiped from.
  useEffect(() => {
    if (!enterFrom) return;
    now.current = { scale: 1, tx: 0, ty: 0 };
    Animated.parallel([
      Animated.spring(tx, { toValue: 0, useNativeDriver: true, damping: 20, stiffness: 220 }),
      Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true }),
    ]).start();
    // Once, when this picture arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rebase = (e: GestureResponderEvent, g: PanResponderGestureState) => {
    const t = e.nativeEvent.touches;
    base.current = {
      touches: t.length,
      dist: t.length >= 2 ? distance(t) : 0,
      scale: now.current.scale,
      tx: now.current.tx,
      ty: now.current.ty,
      dx: g.dx,
      dy: g.dy,
    };
  };

  const settle = (g: PanResponderGestureState) => {
    const s = now.current.scale;
    if (s <= ZOOMED) {
      // Normal size: a long or quick sideways drag moves to the next picture.
      const far = Math.abs(g.dx) > pageW * 0.22 || (Math.abs(g.vx) > 0.5 && Math.abs(g.dx) > 24);
      const dir: 1 | -1 = g.dx < 0 ? 1 : -1;
      if (far && Math.abs(g.dx) > Math.abs(g.dy) && onSwipe(dir)) {
        Animated.timing(tx, { toValue: -dir * pageW, duration: 140, useNativeDriver: true }).start();
        return;
      }
      animateTo(1, 0, 0);
      return;
    }
    const b = bounds(s);
    animateTo(s, clamp(now.current.tx, b.x), clamp(now.current.ty, b.y));
  };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e, g) => rebase(e, g),
        onPanResponderMove: (e, g) => {
          const t = e.nativeEvent.touches;
          if (t.length !== base.current.touches) rebase(e, g);
          if (t.length >= 2 && base.current.dist > 0) {
            const s = Math.min(MAX_SCALE, Math.max(0.8, (base.current.scale * distance(t)) / base.current.dist));
            const b = bounds(s);
            const k = s / base.current.scale;
            set(s, clamp(base.current.tx * k, b.x), clamp(base.current.ty * k, b.y));
            return;
          }
          if (now.current.scale > ZOOMED) {
            const b = bounds(now.current.scale);
            set(
              now.current.scale,
              clamp(base.current.tx + g.dx - base.current.dx, b.x),
              clamp(base.current.ty + g.dy - base.current.dy, b.y),
            );
            return;
          }
          // Normal size: follow a sideways drag a little, as a hint that it moves to the next picture.
          set(1, (g.dx - base.current.dx) * 0.9, 0);
        },
        onPanResponderRelease: (e, g) => {
          const still = Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6 && e.nativeEvent.touches.length === 0;
          if (still && base.current.dist === 0) {
            const time = Date.now();
            if (time - lastTap.current < DOUBLE_TAP_MS) {
              lastTap.current = 0;
              haptics.selection();
              if (now.current.scale > ZOOMED) animateTo(1, 0, 0);
              else {
                // Zoom in on the point tapped.
                const s = DOUBLE_TAP_SCALE;
                const b = bounds(s);
                const px = e.nativeEvent.locationX - pageW / 2;
                const py = e.nativeEvent.locationY - pageH / 2;
                animateTo(s, clamp(-px * (s - 1), b.x), clamp(-py * (s - 1), b.y));
              }
              return;
            }
            lastTap.current = time;
            setTimeout(() => {
              if (lastTap.current === time) onTap();
            }, DOUBLE_TAP_MS);
            return;
          }
          settle(g);
        },
        onPanResponderTerminate: (_e, g) => settle(g),
      }),
    // The handlers read the latest sizes and callbacks through refs and closures made for this page size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pageW, pageH, image.id, onSwipe, onTap],
  );

  return (
    <View style={{ width: pageW, height: pageH }} {...responder.panHandlers} testID={`viewer-image-${image.id}`}>
      <Animated.View
        style={[styles.center, { opacity: fade, transform: [{ translateX: tx }, { translateY: ty }, { scale }] }]}
      >
        <Image
          key={attempt}
          source={apiImageSource(image.url)}
          style={{ width: fitW, height: fitH }}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          accessible
          accessibilityLabel={image.caption ? `Screenshot: ${image.caption}` : 'Screenshot'}
          onLoad={() => setState('shown')}
          onError={() => setState('failed')}
        />
      </Animated.View>
      {state === 'loading' && (
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          <ActivityIndicator color="#fff" />
        </View>
      )}
      {state === 'failed' && (
        <View style={[StyleSheet.absoluteFill, styles.center, { gap: space.md }]}>
          <T style={styles.light}>This screenshot did not load.</T>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setState('loading');
              setAttempt((n) => n + 1);
            }}
            style={styles.retry}
          >
            <T v="strong" style={styles.light}>
              Try again
            </T>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** Screenshots full screen, on black, one at a time: pinch or double-tap to zoom, swipe for the next. */
export function ScreenshotViewer({
  images,
  initialIndex,
  onClose,
}: {
  images: ViewerImage[];
  initialIndex: number;
  onClose: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(Math.min(Math.max(0, initialIndex), Math.max(0, images.length - 1)));
  const [enterFrom, setEnterFrom] = useState(0);
  const [chrome, setChrome] = useState(true);
  const current = images[index];

  const onSwipe = useMemo(
    () => (direction: 1 | -1) => {
      const next = index + direction;
      if (next < 0 || next >= images.length) return false;
      haptics.selection();
      setTimeout(() => {
        setEnterFrom(direction);
        setIndex(next);
      }, 120);
      return true;
    },
    [images.length, index],
  );
  const onTap = useMemo(() => () => setChrome((v) => !v), []);

  return (
    <View style={styles.fill} testID="screenshot-viewer">
      {current && (
        <ZoomableImage
          key={current.id}
          image={current}
          pageW={width}
          pageH={height}
          enterFrom={enterFrom}
          onSwipe={onSwipe}
          onTap={onTap}
        />
      )}
      {chrome && (
        <SafeAreaView style={styles.top} edges={['top']} pointerEvents="box-none">
          <T v="strong" style={[styles.light, { flex: 1 }]} num>
            {images.length > 1 ? `${index + 1} of ${images.length}` : ''}
          </T>
          <Pressable
            testID="viewer-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={8}
            onPress={onClose}
            style={styles.close}
          >
            <Ionicons name="close" size={24} color="#fff" />
          </Pressable>
        </SafeAreaView>
      )}
      {chrome && (
        <SafeAreaView style={styles.bottom} edges={['bottom']} pointerEvents="box-none">
          {current?.caption ? (
            <T style={[styles.light, styles.caption]} testID="viewer-caption">
              {current.caption}
            </T>
          ) : null}
          {images.length > 1 && (
            <View style={styles.dots} accessibilityElementsHidden>
              {images.map((img, i) => (
                <View key={img.id} style={[styles.dot, { opacity: i === index ? 1 : 0.35 }]} />
              ))}
            </View>
          )}
          <T v="caption" style={[styles.light, { opacity: 0.6, textAlign: 'center' }]}>
            Pinch or double-tap to zoom{images.length > 1 ? ' · swipe for the next' : ''}
          </T>
        </SafeAreaView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  light: { color: '#fff' },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
  },
  close: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: space.lg, gap: space.sm },
  caption: { backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 8, padding: space.sm, overflow: 'hidden' },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' },
  retry: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    justifyContent: 'center',
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
});
