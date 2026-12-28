import { space } from '@/theme/tokens';
import { View } from 'react-native';
import { Text } from './Text';

export type SectionProps = {
  title: string;
  children: React.ReactNode;
  /** Explanatory line under the heading. */
  description?: string;
};

/** A titled block of settings or form fields. */
export function Section({ title, children, description }: SectionProps) {
  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: space.xs }}>
        <Text variant="heading" accessibilityRole="header">
          {title}
        </Text>
        {description ? (
          <Text variant="caption" tone="secondary">
            {description}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}
