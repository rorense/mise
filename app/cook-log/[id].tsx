import { BackButton } from '@/components/BackButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FullscreenImageViewer } from '@/components/FullscreenImageViewer';
import { Button, Card, ScreenLoading, Text } from '@/components/ui';
import { pressedStyle } from '@/components/ui/press';
import { deleteCookLog, getCookLogById } from '@/data/recipes';
import { useTheme } from '@/theme/ThemeContext';
import { space } from '@/theme/tokens';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const HERO_HEIGHT = 280;

export default function CookLogScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<Awaited<ReturnType<typeof getCookLogById>>>(null);
  const [fullscreenImageUri, setFullscreenImageUri] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  useEffect(() => {
    (async () => {
      setData(await getCookLogById(id));
    })();
  }, [id]);

  if (!data) {
    return <ScreenLoading />;
  }

  const { log, recipeTitle } = data;
  const { photoUri, rating } = log;
  const hasPhoto = Boolean(photoUri);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <BackButton overImage={hasPhoto} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxxl }}
      >
        {photoUri ? (
          <Pressable
            accessibilityRole="imagebutton"
            accessibilityLabel="Cook photo"
            accessibilityHint="Opens the photo full screen"
            onPress={() => setFullscreenImageUri(photoUri)}
            style={({ pressed }) => pressedStyle(pressed, 0.9)}
          >
            <Image
              source={{ uri: photoUri }}
              style={{ width: '100%', height: HERO_HEIGHT }}
              resizeMode="cover"
            />
          </Pressable>
        ) : null}

        <View
          style={{
            padding: space.xl,
            // Without a photo, clear the floating back button.
            paddingTop: hasPhoto ? space.xl : insets.top + space.xxxl + space.xl,
            gap: space.md,
          }}
        >
          <Text variant="title" accessibilityRole="header">
            {recipeTitle}
          </Text>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <Text variant="caption" tone="secondary">
              {new Date(log.cookedAt).toLocaleString()}
            </Text>
            {rating !== undefined ? (
              <View
                accessible
                accessibilityLabel={`Rated ${rating} out of 5`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: space.xxs }}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <Ionicons
                    key={n}
                    name={n <= rating ? 'star' : 'star-outline'}
                    size={14}
                    color={n <= rating ? colors.star : colors.textSecondary}
                  />
                ))}
              </View>
            ) : null}
          </View>

          {log.notes ? (
            <Card level={0}>
              <Text variant="body">{log.notes}</Text>
            </Card>
          ) : (
            <Text variant="body" tone="secondary">
              No notes
            </Text>
          )}

          <Button
            label="Delete entry"
            variant="ghost"
            icon="trash-outline"
            accessibilityLabel="Delete this cook log entry"
            onPress={() => setShowDeleteConfirm(true)}
            style={{ marginTop: space.sm }}
          />
        </View>
      </ScrollView>

      <ConfirmDialog
        visible={showDeleteConfirm}
        title="Delete this cook entry?"
        message="Its notes, rating and photo will be removed from the app. This cannot be undone."
        confirmLabel="Delete"
        destructive
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={async () => {
          setShowDeleteConfirm(false);
          await deleteCookLog(log.id);
          router.back();
        }}
      />
      <FullscreenImageViewer
        imageUri={fullscreenImageUri}
        onClose={() => setFullscreenImageUri(null)}
      />
    </View>
  );
}
