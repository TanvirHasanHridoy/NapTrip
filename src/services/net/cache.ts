import AsyncStorage from '@react-native-async-storage/async-storage';

const PERSIST_PREFIX = 'naptrip_cache:';
/** Cap on in-memory entries; the oldest are dropped first */
const MAX_MEMORY_ENTRIES = 300;

interface Entry {
  value: unknown;
  storedAt: number;
}

const memory = new Map<string, Entry>();
const inFlight = new Map<string, Promise<unknown>>();

export interface CacheOptions {
  /** How long a value is fresh */
  ttlMs: number;
  /** Also keep it in AsyncStorage (survives restarts and offline launches) */
  persist?: boolean;
  /** On failure, serve a value this old instead of throwing (0 = never) */
  staleIfErrorMs?: number;
}

function remember(key: string, entry: Entry) {
  memory.delete(key);
  memory.set(key, entry);
  if (memory.size > MAX_MEMORY_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
}

async function readPersisted(key: string): Promise<Entry | null> {
  try {
    const raw = await AsyncStorage.getItem(PERSIST_PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw) as Entry;
    remember(key, entry);
    return entry;
  } catch {
    return null;
  }
}

/**
 * Returns a cached value if fresh, otherwise runs `load` (deduplicating
 * concurrent calls for the same key). Empty results are not cached, so a
 * failed-but-swallowed lookup is retried next time.
 */
export async function cached<T>(key: string, options: CacheOptions, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  let entry: Entry | null = memory.get(key) ?? null;
  if (!entry && options.persist) entry = await readPersisted(key);
  if (entry && now - entry.storedAt < options.ttlMs) return entry.value as T;

  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const promise = (async () => {
    try {
      const value = await load();
      const empty = value === null || value === undefined || (Array.isArray(value) && value.length === 0);
      if (!empty) {
        const fresh = { value, storedAt: Date.now() };
        remember(key, fresh);
        if (options.persist) {
          AsyncStorage.setItem(PERSIST_PREFIX + key, JSON.stringify(fresh)).catch(() => {});
        }
      }
      return value;
    } catch (error) {
      const stale = options.staleIfErrorMs ?? 0;
      if (entry && stale > 0 && Date.now() - entry.storedAt < stale) {
        console.warn(`[cache] Serving stale "${key}" after error:`, (error as Error)?.message ?? error);
        return entry.value as T;
      }
      throw error;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

/** Rounds coordinates for cache keys (3 decimals ≈ 100 m) */
export const roundCoord = (value: number, decimals = 3) => value.toFixed(decimals);

/** Test helper */
export function clearMemoryCache() {
  memory.clear();
  inFlight.clear();
}
