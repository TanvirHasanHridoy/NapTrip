/**
 * Pre-trip readiness checks (task 1.5): everything that can silently stop the
 * alarm from waking the user, each with a one-tap fix where Android allows it.
 */
import { Linking, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as IntentLauncher from 'expo-intent-launcher';
import { alarmNotification, isNotifeeAvailable } from './alarmNotification';
import { alarmVolume, LOW_VOLUME_WARNING_THRESHOLD } from './alarmVolume';

const ANDROID_PACKAGE = 'com.commuter.naptrip';

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface ReadinessCheck {
  id: string;
  title: string;
  detail: string;
  status: CheckStatus;
  /** A failing critical check means the alarm very likely won't fire in the background */
  critical: boolean;
  fixLabel?: string;
  fix?: () => Promise<void>;
}

const openAppSettings = async () => {
  await Linking.openSettings();
};

async function checkBackgroundLocation(): Promise<ReadinessCheck> {
  const { status, canAskAgain } = await Location.getBackgroundPermissionsAsync();
  const ok = status === 'granted';
  return {
    id: 'background-location',
    title: 'Location: "Allow all the time"',
    detail: ok
      ? 'Naptrip can track your trip with the screen off.'
      : 'Without it, the alarm only works while the app is open on screen.',
    status: ok ? 'ok' : 'fail',
    critical: true,
    fixLabel: ok ? undefined : 'Allow',
    fix: ok
      ? undefined
      : async () => {
          if (canAskAgain) {
            // On Android 11+ this opens the app's location settings page
            await Location.requestBackgroundPermissionsAsync();
          } else {
            await openAppSettings();
          }
        },
  };
}

async function checkLocationServices(): Promise<ReadinessCheck> {
  const enabled = await Location.hasServicesEnabledAsync();
  return {
    id: 'location-services',
    title: 'Location services on',
    detail: enabled ? 'GPS is switched on.' : 'Location is switched off on this phone.',
    status: enabled ? 'ok' : 'fail',
    critical: true,
    fixLabel: enabled ? undefined : 'Turn on',
    fix: enabled
      ? undefined
      : async () => {
          await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.LOCATION_SOURCE_SETTINGS);
        },
  };
}

async function checkNotifications(): Promise<ReadinessCheck> {
  const { granted, canAskAgain } = await Notifications.getPermissionsAsync();
  return {
    id: 'notifications',
    title: 'Notifications allowed',
    detail: granted
      ? 'The alarm can appear on the lock screen.'
      : 'The alarm screen and Snooze button need notifications.',
    status: granted ? 'ok' : 'fail',
    critical: false,
    fixLabel: granted ? undefined : 'Allow',
    fix: granted
      ? undefined
      : async () => {
          if (canAskAgain) {
            await Notifications.requestPermissionsAsync();
          } else {
            await openAppSettings();
          }
        },
  };
}

async function checkExactAlarms(): Promise<ReadinessCheck | null> {
  const allowed = await alarmNotification.canScheduleExactAlarms();
  if (allowed === null) return null;
  return {
    id: 'exact-alarms',
    title: 'Alarms & reminders allowed',
    detail: allowed
      ? 'Snooze and timetable backups ring on time.'
      : 'Snooze and backup alarms may ring late without this.',
    status: allowed ? 'ok' : 'warn',
    critical: false,
    fixLabel: allowed ? undefined : 'Allow',
    fix: allowed ? undefined : () => alarmNotification.openExactAlarmSettings(),
  };
}

async function checkBatteryOptimization(): Promise<ReadinessCheck | null> {
  const optimized = await alarmNotification.isBatteryOptimized();
  if (optimized === null) return null;
  return {
    id: 'battery',
    title: 'Battery optimisation off',
    detail: optimized
      ? 'Android may stop Naptrip in the background to save battery.'
      : 'Android won\'t restrict Naptrip in the background.',
    status: optimized ? 'warn' : 'ok',
    critical: false,
    fixLabel: optimized ? 'Fix' : undefined,
    fix: optimized
      ? async () => {
          await alarmNotification.openBatteryOptimizationSettings();
        }
      : undefined,
  };
}

/** Phones from Xiaomi, Huawei, Samsung etc. have their own background killers. */
async function checkVendorPowerManager(): Promise<ReadinessCheck | null> {
  if (!isNotifeeAvailable) return null;
  return {
    id: 'vendor-power',
    title: 'Phone-maker battery settings',
    detail: 'Some phones close apps in the background on their own. If yours has such a setting, allow Naptrip there.',
    status: 'info',
    critical: false,
    fixLabel: 'Open',
    fix: async () => {
      const opened = await alarmNotification.openVendorPowerSettingsIfAny();
      if (!opened) await Linking.openURL('https://dontkillmyapp.com');
    },
  };
}

function checkFullScreenIntent(): ReadinessCheck | null {
  // Android 14 (API 34) made full-screen intents a user-revocable permission
  if (Platform.OS !== 'android' || (Platform.Version as number) < 34 || !isNotifeeAvailable) return null;
  return {
    id: 'full-screen',
    title: 'Full-screen alarm allowed',
    detail: 'Lets the alarm turn on the screen over the lock screen. Check once that it\'s on.',
    status: 'info',
    critical: false,
    fixLabel: 'Check',
    fix: async () => {
      try {
        await IntentLauncher.startActivityAsync('android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT', {
          data: `package:${ANDROID_PACKAGE}`,
        });
      } catch {
        await openAppSettings();
      }
    },
  };
}

async function checkVolume(): Promise<ReadinessCheck | null> {
  const volume = await alarmVolume.getMediaVolume();
  if (volume === null) return null;
  const low = volume < LOW_VOLUME_WARNING_THRESHOLD;
  return {
    id: 'volume',
    title: 'Alarm volume',
    detail: low
      ? `Media volume is low (${Math.round(volume * 100)}%). Naptrip turns it up when the alarm rings.`
      : `Media volume is ${Math.round(volume * 100)}%.`,
    status: 'ok',
    critical: false,
  };
}

function checkBuildType(): ReadinessCheck | null {
  if (isNotifeeAvailable || Platform.OS !== 'android') return null;
  return {
    id: 'expo-go',
    title: 'Limited test mode (Expo Go)',
    detail: 'Full-screen alarms, exact backups and background tracking need an installed build of Naptrip.',
    status: 'warn',
    critical: false,
  };
}

/** Runs every check; a check that throws is reported as a warning instead of breaking the list. */
export async function runReadinessChecks(): Promise<ReadinessCheck[]> {
  const runners: Array<() => Promise<ReadinessCheck | null> | ReadinessCheck | null> = [
    checkBuildType,
    checkBackgroundLocation,
    checkLocationServices,
    checkNotifications,
    checkExactAlarms,
    checkFullScreenIntent,
    checkBatteryOptimization,
    checkVendorPowerManager,
    checkVolume,
  ];
  const results = await Promise.all(
    runners.map(async (run, i) => {
      try {
        return await run();
      } catch (e) {
        console.warn('[readiness] Check failed:', e);
        return {
          id: `check-${i}`,
          title: 'A check could not run',
          detail: String(e),
          status: 'warn' as const,
          critical: false,
        };
      }
    })
  );
  return results.filter((r): r is ReadinessCheck => r !== null);
}
