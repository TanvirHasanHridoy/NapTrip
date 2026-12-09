/**
 * The ringtone is played by expo-av on Android's media (music) stream, which is
 * silent when media volume is 0 even though the ringer switch doesn't affect it.
 * This helper raises the media volume while the alarm rings and restores it after.
 *
 * Needs the react-native-volume-manager native module (real build). In Expo Go
 * every call is a no-op and reads return null.
 */
import { NativeModules, Platform } from 'react-native';

type VolumeManagerModule = typeof import('react-native-volume-manager');

let volumeManager: VolumeManagerModule | null = null;
if (Platform.OS === 'android' && NativeModules.VolumeManager) {
  try {
    volumeManager = require('react-native-volume-manager');
  } catch (e) {
    console.warn('[alarmVolume] Volume manager failed to load:', e);
  }
}

/** Media volume the alarm is raised to, if it is currently lower (0–1). */
export const ALARM_MIN_MEDIA_VOLUME = 0.9;
/** Below this the readiness check warns the user (0–1). */
export const LOW_VOLUME_WARNING_THRESHOLD = 0.3;

let volumeBeforeAlarm: number | null = null;

export const alarmVolume = {
  isAvailable: volumeManager !== null,

  /** Current media volume 0–1, or null if it can't be read. */
  async getMediaVolume(): Promise<number | null> {
    if (!volumeManager) return null;
    try {
      const { volume } = await volumeManager.VolumeManager.getVolume();
      return volume;
    } catch {
      return null;
    }
  },

  /** Raises media volume for the alarm and remembers the user's level. */
  async raiseForAlarm() {
    if (!volumeManager) return;
    try {
      const current = await this.getMediaVolume();
      if (current === null || current >= ALARM_MIN_MEDIA_VOLUME) return;
      if (volumeBeforeAlarm === null) volumeBeforeAlarm = current;
      await volumeManager.VolumeManager.setVolume(ALARM_MIN_MEDIA_VOLUME, { type: 'music', showUI: false });
    } catch (e) {
      console.warn('[alarmVolume] Failed to raise volume:', e);
    }
  },

  /** Puts the media volume back to what it was before the alarm. */
  async restore() {
    if (!volumeManager || volumeBeforeAlarm === null) return;
    const previous = volumeBeforeAlarm;
    volumeBeforeAlarm = null;
    try {
      await volumeManager.VolumeManager.setVolume(previous, { type: 'music', showUI: false });
    } catch (e) {
      console.warn('[alarmVolume] Failed to restore volume:', e);
    }
  },
};
