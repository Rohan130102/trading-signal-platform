import { Image } from 'react-native';
import FULL from '../../assets/logo-full.png';
import MARK from '../../assets/logo-mark.png';

/**
 * The SignalEx mark, exactly as drawn, on its own near-black tile (the same in light and dark themes, like an app
 * icon). `full` adds the wordmark underneath.
 */
export function Logo({ size = 44, full = false }: { size?: number; full?: boolean }) {
  if (full) {
    return (
      <Image
        source={FULL}
        accessibilityRole="image"
        accessibilityLabel="SignalEx"
        style={{ width: size, height: Math.round((size * 486) / 640), borderRadius: size * 0.08 }}
        resizeMode="contain"
      />
    );
  }
  return (
    <Image
      source={MARK}
      accessibilityRole="image"
      accessibilityLabel="SignalEx"
      style={{ width: size, height: size, borderRadius: size * 0.24 }}
      resizeMode="cover"
    />
  );
}
