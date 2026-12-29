import Constants from 'expo-constants';

/** Android keeps a channel's sound settings forever, so changing them needs a new id. */
const TIMER_CHANNEL_ID = 'step-timer-alerts';
const OLD_SILENT_CHANNEL_ID = 'step-timers';

/** There is one timer, so a new alert replaces the last one. */
const TIMER_NOTIFICATION_ID = 'step-timer';

/** Null in Expo Go, which has no notification module. */
async function getNotificationsModule() {
  if (Constants.executionEnvironment === 'storeClient') return null;
  return import('expo-notifications').catch(() => null);
}

/** With the app open, the "Timer done" dialog shows and the alert only adds the sound. */
export async function configureGlobalNotificationHandler() {
  const Notifications = await getNotificationsModule();
  if (!Notifications) return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/** Android needs a channel before it shows the permission prompt. */
async function createTimerChannel(Notifications: typeof import('expo-notifications')) {
  try {
    await Notifications.deleteNotificationChannelAsync(OLD_SILENT_CHANNEL_ID);
    await Notifications.setNotificationChannelAsync(TIMER_CHANNEL_ID, {
      name: 'Step timers',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 400, 200, 400],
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

// One at a time, so pausing right after starting cannot cancel too early.
let lastChange: Promise<void> = Promise.resolve();

function queueChange(
  change: (Notifications: typeof import('expo-notifications')) => Promise<unknown>
): Promise<void> {
  lastChange = lastChange
    .then(async () => {
      const Notifications = await getNotificationsModule();
      if (Notifications) await change(Notifications);
    })
    .catch(() => {
      // The in-app dialog still reports the end of the timer.
    });
  return lastChange;
}

/** Handed to Android, so it goes off with the screen locked or the app closed. */
export function scheduleTimerNotification(label: string, endsAtMs: number): Promise<void> {
  return queueChange(async (Notifications) => {
    await createTimerChannel(Notifications);
    await Notifications.scheduleNotificationAsync({
      identifier: TIMER_NOTIFICATION_ID,
      content: {
        title: 'Timer done',
        body: `${label} finished.`,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: endsAtMs,
        channelId: TIMER_CHANNEL_ID,
      },
    });
  });
}

export function cancelTimerNotification(): Promise<void> {
  return queueChange((Notifications) =>
    Notifications.cancelScheduledNotificationAsync(TIMER_NOTIFICATION_ID)
  );
}
