import Constants from 'expo-constants';

const TIMER_CHANNEL_ID = 'step-timers';

/** Null in Expo Go, which has no notification module. */
async function getNotificationsModule() {
  if (Constants.executionEnvironment === 'storeClient') return null;
  return import('expo-notifications').catch(() => null);
}

export async function configureGlobalNotificationHandler() {
  const Notifications = await getNotificationsModule();
  if (!Notifications) return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: false,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

/** Android needs a channel before it shows the permission prompt. */
async function createTimerChannel(Notifications: typeof import('expo-notifications')) {
  try {
    await Notifications.setNotificationChannelAsync(TIMER_CHANNEL_ID, {
      name: 'Step timers',
      importance: Notifications.AndroidImportance.DEFAULT,
      vibrationPattern: [0],
      sound: null,
    });
  } catch {
    // The alert still goes out, on Expo's default channel.
  }
}

export async function ensureTimerNotificationPermission(): Promise<void> {
  const Notifications = await getNotificationsModule();
  if (!Notifications) return;
  await createTimerChannel(Notifications);
  const permissions = await Notifications.getPermissionsAsync();
  if (!permissions.granted) await Notifications.requestPermissionsAsync();
}

export async function presentTimerDoneNotification(label: string) {
  const Notifications = await getNotificationsModule();
  if (!Notifications) return;
  await createTimerChannel(Notifications);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Timer done',
      body: `${label} finished.`,
    },
    trigger: null,
  });
}
