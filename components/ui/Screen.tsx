import { useTheme } from '@/theme/ThemeContext';
import { control, space } from '@/theme/tokens';
import { useRouter } from 'expo-router';
import {
  KeyboardAvoidingView,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton } from './IconButton';
import { Text } from './Text';

export type ScreenHeader = {
  title: string;
  /** Shows an inline back arrow to the left of the title. */
  back?: boolean;
  /** Overrides the default `router.back()`. */
  onBack?: () => void;
};

export type ScreenProps = {
  children: React.ReactNode;
  header?: ScreenHeader;
  /** Wraps the body in a `ScrollView`. */
  scroll?: boolean;
  /** Horizontal padding for the header and body. */
  gutter?: number;
  /** Vertical spacing between direct children of the body. */
  gap?: number;
  /** Pinned below the body, outside the scroll area. */
  footer?: React.ReactNode;
  /** Needed by `useKeyboardSafeScroll` to bring a focused input into view. */
  scrollRef?: React.Ref<ScrollView>;
};

/**
 * The shared screen shell: safe-area handling, background, gutter, header.
 *
 * Screens used to hand-roll this with an absolutely positioned `BackButton`
 * plus `paddingTop: 72` — a magic number that assumed a small status bar and
 * let the button overlap the title on devices with a taller inset. The header
 * here is laid out in flow, so it cannot collide with anything.
 */
export function Screen({
  children,
  header,
  scroll = false,
  gutter = space.xl,
  gap = space.lg,
  footer,
  scrollRef,
}: ScreenProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const goBack = () => {
    if (header?.onBack) {
      header.onBack();
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const body = (
    <View
      style={[
        { gap, paddingHorizontal: gutter },
        // Without `scroll` the body owns the remaining height, so a child can
        // legitimately ask to fill it.
        scroll ? null : { flex: 1 },
      ]}
    >
      {children}
    </View>
  );

  return (
    // Android runs edge-to-edge, so `adjustResize` no longer shrinks the window
    // and the keyboard would cover the field. Pad on both platforms instead.
    <KeyboardAvoidingView
      behavior="padding"
      style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}
    >
      {header ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.md,
            paddingHorizontal: gutter,
            paddingTop: space.md,
            paddingBottom: space.md,
            minHeight: control.md,
          }}
        >
          {header.back ? (
            <IconButton
              icon="arrow-back"
              accessibilityLabel="Go back"
              onPress={goBack}
              variant="surface"
            />
          ) : null}
          <Text
            variant="title"
            numberOfLines={1}
            style={{ flex: 1 }}
          >
            {header.title}
          </Text>
        </View>
      ) : null}

      {scroll ? (
        <ScrollView
          ref={scrollRef}
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingTop: header ? 0 : space.md,
            paddingBottom: insets.bottom + space.xxxl,
          }}
        >
          {body}
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingTop: header ? 0 : space.md }}>{body}</View>
      )}

      {footer ? (
        <View
          style={{
            paddingHorizontal: gutter,
            paddingTop: space.md,
            paddingBottom: insets.bottom + space.md,
            borderTopWidth: 1,
            borderTopColor: colors.border,
            backgroundColor: colors.surface,
          }}
        >
          {footer}
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}
