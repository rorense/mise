import { useTheme } from '@/theme/ThemeContext';
import { elevation, radius, space } from '@/theme/tokens';
import { View, type StyleProp, type ViewStyle } from 'react-native';

export type CardProps = {
  children: React.ReactNode;
  /** 0 flattens the card to a plain outline. */
  level?: 0 | 1;
  style?: StyleProp<ViewStyle>;
};

export function Card({ children, level = 1, style }: CardProps) {
  const { colors, resolved } = useTheme();

  const base: ViewStyle = {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    // Light mode separates cards with a soft shadow alone; dark mode cannot
    // render one, so it keeps the hairline.
    borderWidth: resolved === 'dark' || level === 0 ? 1 : 0,
    borderColor: colors.border,
    padding: space.lg,
    overflow: 'hidden',
    ...elevation(level, resolved),
  };

  return <View style={[base, style]}>{children}</View>;
}
