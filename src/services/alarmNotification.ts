/**
 * Alarm-grade notifications for Android.
 *
 * In a real build (dev client / APK) this uses Notifee for:
 *  - a full-screen intent that turns the screen on and shows the app over the lock screen
 *  - exact AlarmManager triggers (snooze + arrival backup) that fire even if the JS
 *    process is dead or the device is dozing
 *  - a Snooze action button on the notification
 *
 * In Expo Go (no Notifee native module) it falls back to expo-notifications, which
 * cannot show full-screen intents and only schedules inexact notifications.
 */
import { NativeModules, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type NotifeeType from '@notifee/react-native';

type NotifeeModule = typeof import('@notifee/react-native');

let notifeeModule: NotifeeModule | null = null;
if (Platform.OS === 'android' && NativeModules.NotifeeApiModule) {
  try {
    notifeeModule = require('@notifee/react-native');
  } catch (e) {
    console.warn('[alarmNotification] Notifee failed to load, using expo-notifications fallback:', e);
  }
}

const notifee: typeof NotifeeType | null = notifeeModule?.default ?? null;

/** True when exact alarms and full-screen intents are available (real Android build). */
export const isNotifeeAvailable = notifee !== null;

export const ALARM_CHANNEL_ID = 'naptrip-alarm';
/** Quiet, ongoing trip progress (task 3.3) */
export const PROGRESS_CHANNEL_ID = 'naptrip-progress';
/** Gentle "get ready" heads-up before the main alarm (task 3.1) */
export const PRE_ALARM_CHANNEL_ID = 'naptrip-pre-alarm';
/** Notification ids */
export const ALARM_NOTIFICATION_ID = 'naptrip-alarm';
export const SNOOZE_TRIGGER_ID = 'naptrip-snooze';
export const ARRIVAL_BACKUP_TRIGGER_ID = 'naptrip-arrival-backup';
export const PROGRESS_NOTIFICATION_ID = 'naptrip-progress';
export const PRE_ALARM_NOTIFICATION_ID = 'naptrip-pre-alarm';
/** Notification action ids */
export const SNOOZE_ACTION_ID = 'snooze';

const EXPO_FALLBACK_CHANNEL_ID = 'alarm-channel';

let channelsReady: Promise<void> | null = null;

function ensureChannels(): Promise<void> {
  if (!channelsReady) {
    channelsReady = (async () => {
      if (notifee && notifeeModule) {
        await notifee.createChannel({
          id: ALARM_CHANNEL_ID,
          name: 'Wake-up alarms',
          description: 'Rings when you approach your stop',
          importance: notifeeModule.AndroidImportance.HIGH,
          sound: 'default',
          vibration: true,
          vibrationPattern: [300, 500, 300, 500],
          bypassDnd: true,
          lights: true,
          lightColor: '#66FCF1',
        });
        await notifee.createChannel({
          id: PROGRESS_CHANNEL_ID,
          name: 'Trip progress',
          description: 'Stops or minutes left on your current trip',
          importance: notifeeModule.AndroidImportance.LOW,
          vibration: false,
        });
        await notifee.createChannel({
          id: PRE_ALARM_CHANNEL_ID,
          name: 'Get-ready reminders',
          description: 'A gentle heads-up shortly before the wake-up alarm',
          importance: notifeeModule.AndroidImportance.HIGH,
          vibration: true,
          vibrationPattern: [200, 300, 200, 300],
        });
      } else if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync(EXPO_FALLBACK_CHANNEL_ID, {
          name: 'Critical Commuter Alarms',
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#66FCF1',
          bypassDnd: true,
        });
      }
    })().catch((e) => {
      channelsReady = null; // retry next time
      console.warn('[alarmNotification] Failed to create channels:', e);
    });
  }
  return channelsReady;
}

/** Shared Android options for every alarm notification. */
function alarmAndroidOptions(loopSound: boolean) {
  if (!notifeeModule) return undefined;
  return {
    channelId: ALARM_CHANNEL_ID,
    category: notifeeModule.AndroidCategory.ALARM,
    importance: notifeeModule.AndroidImportance.HIGH,
    // Launch the app over the lock screen and turn the display on
    fullScreenAction: { id: 'default' },
    pressAction: { id: 'default' },
    actions: [{ title: 'Snooze 5 min', pressAction: { id: SNOOZE_ACTION_ID } }],
    ongoing: true,
    autoCancel: false,
    lightUpScreen: true,
    loopSound,
    color: '#45A29E',
  };
}

export const alarmNotification = {
  async init() {
    await ensureChannels();
  },

  /**
   * Shows the ringing-alarm notification. The app itself plays the looping ringtone,
   * so the notification sound is not looped here.
   */
  async showAlarm(destinationName: string, reason: string) {
    await ensureChannels();
    const title = '⏰ Wake up! Your stop is coming up';
    const body = `${reason}: approaching ${destinationName || 'your stop'}`;
    try {
      if (notifee) {
        await notifee.displayNotification({
          id: ALARM_NOTIFICATION_ID,
          title,
          body,
          android: alarmAndroidOptions(false),
        });
        return;
      }
      await Notifications.scheduleNotificationAsync({
        identifier: ALARM_NOTIFICATION_ID,
        content: { title, body, sound: true, data: { destinationName } },
        trigger: Platform.OS === 'android' ? { channelId: EXPO_FALLBACK_CHANNEL_ID } : null,
      });
    } catch (e) {
      console.warn('[alarmNotification] Failed to show alarm notification:', e);
    }
  },

  /**
   * Schedules an alarm notification at an exact time. It loops its sound and opens
   * the app full-screen, so it still wakes the user if the app process is dead.
   */
  async scheduleAt(id: string, timestamp: number, destinationName: string, reason: string) {
    if (timestamp <= Date.now()) return;
    await ensureChannels();
    await this.cancel(id);
    const title = '⏰ Wake up! Your stop is coming up';
    const body = `${reason}: approaching ${destinationName || 'your stop'}`;
    try {
      if (notifee && notifeeModule) {
        const trigger = {
          type: notifeeModule.TriggerType.TIMESTAMP,
          timestamp,
          // Exact and allowed in Doze; shows the alarm icon in the status bar
          alarmManager: { type: notifeeModule.AlarmType.SET_ALARM_CLOCK },
        } as const;
        await notifee.createTriggerNotification(
          { id, title, body, android: alarmAndroidOptions(true) },
          trigger,
        );
        return;
      }
      await Notifications.scheduleNotificationAsync({
        identifier: id,
        content: { title, body, sound: true },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(timestamp),
          channelId: Platform.OS === 'android' ? EXPO_FALLBACK_CHANNEL_ID : undefined,
        },
      });
    } catch (e) {
      console.warn(`[alarmNotification] Failed to schedule "${id}":`, e);
    }
  },

  /** Cancels a scheduled trigger and removes it if already displayed. */
  async cancel(id: string) {
    try {
      if (notifee) {
        await notifee.cancelNotification(id);
      } else {
        await Notifications.cancelScheduledNotificationAsync(id);
        await Notifications.dismissNotificationAsync(id);
      }
    } catch {
      // Nothing scheduled or displayed under this id
    }
  },

  /** Removes the ringing notification, every pending backup and the trip notifications. */
  async cancelAll() {
    await Promise.all([
      this.cancel(ALARM_NOTIFICATION_ID),
      this.cancel(SNOOZE_TRIGGER_ID),
      this.cancel(ARRIVAL_BACKUP_TRIGGER_ID),
      this.cancel(PROGRESS_NOTIFICATION_ID),
      this.cancel(PRE_ALARM_NOTIFICATION_ID),
    ]);
  },

  /**
   * Shows or updates the quiet ongoing "3 stops · ~6 min to X" notification.
   * Needs Notifee (real build); a no-op in Expo Go.
   */
  async showProgress(title: string, body: string) {
    if (!notifee || !notifeeModule) return;
    await ensureChannels();
    try {
      await notifee.displayNotification({
        id: PROGRESS_NOTIFICATION_ID,
        title,
        body,
        android: {
          channelId: PROGRESS_CHANNEL_ID,
          ongoing: true,
          onlyAlertOnce: true,
          autoCancel: false,
          pressAction: { id: 'default' },
          color: '#45A29E',
        },
      });
    } catch (e) {
      console.warn('[alarmNotification] Failed to update progress:', e);
    }
  },

  /** A short, gentle heads-up before the main alarm. */
  async showPreAlarm(destinationName: string, text: string) {
    await ensureChannels();
    const title = `Get ready: ${destinationName || 'your stop'}`;
    try {
      if (notifee) {
        await notifee.displayNotification({
          id: PRE_ALARM_NOTIFICATION_ID,
          title,
          body: text,
          android: { channelId: PRE_ALARM_CHANNEL_ID, pressAction: { id: 'default' }, color: '#45A29E' },
        });
        return;
      }
      await Notifications.scheduleNotificationAsync({
        identifier: PRE_ALARM_NOTIFICATION_ID,
        content: { title, body: text },
        trigger: Platform.OS === 'android' ? { channelId: EXPO_FALLBACK_CHANNEL_ID } : null,
      });
    } catch (e) {
      console.warn('[alarmNotification] Failed to show pre-alarm:', e);
    }
  },

  /**
   * Subscribes to notification action presses (e.g. Snooze) while the app is in the
   * foreground. Returns an unsubscribe function.
   */
  onForegroundAction(handler: (actionId: string) => void): () => void {
    if (!notifee || !notifeeModule) return () => {};
    const { EventType } = notifeeModule;
    return notifee.onForegroundEvent(({ type, detail }) => {
      if (type === EventType.ACTION_PRESS && detail.pressAction?.id) {
        handler(detail.pressAction.id);
      }
    });
  },

  /**
   * Registers the background handler for action presses. Must be called in the
   * global scope of the JS bundle (index.ts).
   */
  registerBackgroundActionHandler(handler: (actionId: string) => Promise<void>) {
    if (!notifee || !notifeeModule) return;
    const { EventType } = notifeeModule;
    notifee.onBackgroundEvent(async ({ type, detail }) => {
      if (type === EventType.ACTION_PRESS && detail.pressAction?.id) {
        await handler(detail.pressAction.id);
      }
    });
  },

  // --- Readiness helpers (used by the pre-trip checklist) ---

  /** null = cannot be determined here (e.g. Expo Go) */
  async canScheduleExactAlarms(): Promise<boolean | null> {
    if (!notifee || !notifeeModule) return null;
    try {
      const settings = await notifee.getNotificationSettings();
      return settings.android.alarm !== notifeeModule.AndroidNotificationSetting.DISABLED;
    } catch {
      return null;
    }
  },

  async openExactAlarmSettings() {
    await notifee?.openAlarmPermissionSettings();
  },

  async isBatteryOptimized(): Promise<boolean | null> {
    if (!notifee) return null;
    try {
      return await notifee.isBatteryOptimizationEnabled();
    } catch {
      return null;
    }
  },

  async openBatteryOptimizationSettings() {
    await notifee?.openBatteryOptimizationSettings();
  },

  /** Vendor-specific background-kill settings (Xiaomi, Huawei, Samsung…), if the device has them. */
  async openVendorPowerSettingsIfAny(): Promise<boolean> {
    if (!notifee) return false;
    try {
      const info = await notifee.getPowerManagerInfo();
      if (info.activity) {
        await notifee.openPowerManagerSettings();
        return true;
      }
    } catch {}
    return false;
  },
};
