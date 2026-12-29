import { Button, ModalCard, Text, type ButtonVariant } from '@/components/ui';
import { space } from '@/theme/tokens';
import { View } from 'react-native';

type AppDialogAction = {
  label: string;
  variant?: ButtonVariant;
  onPress?: () => void | Promise<void>;
};

type AppDialogProps = {
  visible: boolean;
  title: string;
  message: string;
  actions?: AppDialogAction[];
  onClose: () => void;
};

export type AppDialogContent = Pick<AppDialogProps, 'title' | 'message' | 'actions'>;

export function AppDialog({
  visible,
  title,
  message,
  actions = [{ label: 'OK', variant: 'primary' }],
  onClose,
}: AppDialogProps) {
  return (
    <ModalCard visible={visible} onClose={onClose} title={title}>
      <Text variant="body" tone="secondary">
        {message}
      </Text>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'flex-end',
          gap: space.sm,
          marginTop: space.xs,
          flexWrap: 'wrap',
        }}
      >
        {actions.map((action, idx) => (
          <Button
            key={`${action.label}-${idx}`}
            label={action.label}
            variant={action.variant ?? 'secondary'}
            onPress={async () => {
              onClose();
              try {
                await action.onPress?.();
              } catch {
                // A throwing action must not surface as an unhandled
                // rejection; the action itself owns its error reporting.
              }
            }}
          />
        ))}
      </View>
    </ModalCard>
  );
}
