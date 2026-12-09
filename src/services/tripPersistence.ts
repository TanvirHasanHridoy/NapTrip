import AsyncStorage from '@react-native-async-storage/async-storage';
import { DBStation } from './dbApi';
import type { TripTrigger } from './alarmEngine';

const STORAGE_KEY = 'naptrip_active_trip';
const SCHEMA_VERSION = 1;

/** Trips older than this are treated as abandoned and discarded on restore. */
export const MAX_TRIP_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * The subset of trip state needed to resume monitoring after the JS process
 * was killed and restarted (e.g. by the location foreground service).
 * Derived/transient values (current coords, speed, route geometry) are not stored.
 */
export interface PersistedTrip {
  version: number;
  startedAt: number;
  destination: DBStation;
  wakeUpRadiusMeters: number;
  lineName: string;
  plannedArrivalTime: string | null;
  actualArrivalTime: string | null;
  delaySeconds: number;
  startingDistanceMeters: number | null;
  transportMode: 'transit' | 'car' | null;
  activeTripId: string | null;
  /** VBB/HAFAS id of the destination stop (may be missing in older saves) */
  transitStopId?: string | null;
  isAlarmTriggered: boolean;
  isSnoozed: boolean;
  /** Epoch ms at which a snoozed alarm should ring again */
  snoozeUntil: number | null;
  /** Phase 3 fields (optional so older saves still load) */
  trigger?: TripTrigger;
  preAlarmFired?: boolean;
  alarmKind?: 'arrival' | 'missed' | null;
  alarmFiredAt?: number | null;
  snoozeCount?: number;
}

export const tripPersistence = {
  async save(trip: Omit<PersistedTrip, 'version'>): Promise<void> {
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ ...trip, version: SCHEMA_VERSION }));
    } catch (e) {
      console.warn('[tripPersistence] Failed to save active trip:', e);
    }
  },

  /** Returns the stored trip, or null if none, unreadable, outdated or too old. */
  async load(): Promise<PersistedTrip | null> {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const trip = JSON.parse(raw) as PersistedTrip;
      if (
        trip?.version !== SCHEMA_VERSION ||
        !trip.destination?.location ||
        typeof trip.startedAt !== 'number' ||
        Date.now() - trip.startedAt > MAX_TRIP_AGE_MS
      ) {
        await this.clear();
        return null;
      }
      return trip;
    } catch (e) {
      console.warn('[tripPersistence] Failed to load active trip:', e);
      return null;
    }
  },

  async clear(): Promise<void> {
    try {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      console.warn('[tripPersistence] Failed to clear active trip:', e);
    }
  },
};
