import AsyncStorage from '@react-native-async-storage/async-storage';
import { DBStation } from './dbApi';
import type { TripTrigger } from './alarmEngine';

const STORAGE_KEY = 'naptrip_commutes';
export const MAX_COMMUTES = 6;

/**
 * A saved commute (task 3.4): destination plus the wake-up settings, so a regular
 * trip starts with one tap. `lineName` picks the next matching train automatically.
 */
export interface Commute {
  id: string;
  name: string;
  station: DBStation;
  lineName: string | null;
  trigger: TripTrigger;
  radiusMeters: number;
  createdAt: number;
}

async function write(list: Commute[]) {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export const commutes = {
  async list(): Promise<Commute[]> {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      console.warn('[commutes] Failed to load:', e);
      return [];
    }
  },

  /** Adds a commute, replacing one with the same destination and line. Returns the new list. */
  async save(entry: Omit<Commute, 'id' | 'createdAt'>): Promise<Commute[]> {
    const list = await this.list();
    const same = (c: Commute) =>
      c.station.id === entry.station.id && (c.lineName ?? '') === (entry.lineName ?? '');
    const commute: Commute = { ...entry, id: `${Date.now()}`, createdAt: Date.now() };
    const updated = [commute, ...list.filter((c) => !same(c))].slice(0, MAX_COMMUTES);
    await write(updated);
    return updated;
  },

  async remove(id: string): Promise<Commute[]> {
    const updated = (await this.list()).filter((c) => c.id !== id);
    await write(updated);
    return updated;
  },
};

/** Case/space-insensitive line match, e.g. "S 41" == "s41" */
export function lineMatches(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, '');
  return n(a) !== '' && n(a) === n(b);
}
