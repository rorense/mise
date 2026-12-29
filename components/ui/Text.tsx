import { typeScale, type TextVariant } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeContext';
import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

export type TextTone =
  | 'primary'
  | 'secondary'
  | 'accent'
  | 'onAccent'
  | 'onAccentSoft'
  | 'destructive'
  | 'onImage';

export type TextProps = RNTextProps & {
  variant?: TextVariant;
  tone?: TextTone;
};

/** Pick a role, not a size. */
export function Text({
  variant = 'body',
  tone = 'primary',
  style,
  ...rest
}: TextProps) {
  const { colors } = useTheme();

  const color = {
    primary: colors.textPrimary,
    secondary: colors.textSecondary,
    accent: colors.primary,
    onAccent: colors.onPrimaryFill,
    onAccentSoft: colors.onPrimarySoft,
    destructive: colors.destructive,
    onImage: colors.onImage,
  }[tone];

  return <RNText {...rest} style={[typeScale[variant], { color }, style]} />;
}
