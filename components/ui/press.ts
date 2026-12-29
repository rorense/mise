import { MIN_TOUCH } from '@/theme/tokens';
import { Platform, type PressableAndroidRippleConfig, type ViewStyle } from 'react-native';

/** Pressable gives no touch feedback by itself: a ripple on Android, a dim elsewhere. */
export function ripple(color: string, borderless = false): PressableAndroidRippleConfig | undefined {
  return Platform.OS === 'android' ? { color, borderless, foreground: !borderless } : undefined;
}

/** Opacity fallback for platforms without a ripple. Returns `undefined` on Android. */
export function pressedStyle(pressed: boolean, opacity = 0.72): ViewStyle | undefined {
  if (Platform.OS === 'android') return undefined;
  return pressed ? { opacity } : undefined;
}

/**
 * Grows the tap target of an undersized control up to {@link MIN_TOUCH}
 * without changing how big it looks.
 */
export function hitSlopFor(size: number): number {
  return Math.max(0, Math.round((MIN_TOUCH - size) / 2));
}
