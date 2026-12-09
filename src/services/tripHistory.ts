import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'naptrip_trip_history';
const MAX_ENTRIES = 100;

/** How a trip ended */
export type TripOutcome =
  /** The alarm rang and the user slid "I'm awake" */
  | 'woken'
  /** The user ended the trip before any alarm */
  | 'ended';

export interface TripHistoryEntry {
  id: string;
  destinationName: string;
  category: 'transit' | 'address' | 'poi';
  startedAt: number;
  endedAt: number;
  outcome: TripOutcome;
  /** Trigger used, e.g. "2 stops before" */
  triggerLabel: string;
  /** When the alarm first rang (epoch ms), if it did */
  alarmFiredAt: number | null;
  snoozeCount: number;
  /** True if the alarm was the missed-stop warning */
  missedStop: boolean;
}

export interface TripStats {
  trips: number;
  woken: number;
  missedStops: number;
  averageSnoozes: number;
}

/** Finished-trip log (task 3.7), newest first. */
export const tripHistory = {
  async list(): Promise<TripHistoryEntry[]> {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      console.warn('[tripHistory] Failed to load:', e);
      return [];
    }
  },

  async record(entry: Omit<TripHistoryEntry, 'id'>): Promise<void> {
    try {
      const list = await this.list();
      const withId: TripHistoryEntry = { ...entry, id: `${entry.startedAt}-${Math.random().toString(36).slice(2, 8)}` };
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify([withId, ...list].slice(0, MAX_ENTRIES)));
    } catch (e) {
      console.warn('[tripHistory] Failed to record trip:', e);
    }
  },

  async clear(): Promise<void> {
    try {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      console.warn('[tripHistory] Failed to clear:', e);
    }
  },

  stats(list: TripHistoryEntry[]): TripStats {
    const woken = list.filter((t) => t.outcome === 'woken').length;
    const snoozes = list.reduce((sum, t) => sum + t.snoozeCount, 0);
    return {
      trips: list.length,
      woken,
      missedStops: list.filter((t) => t.missedStop).length,
      averageSnoozes: list.length > 0 ? snoozes / list.length : 0,
    };
  },
};
