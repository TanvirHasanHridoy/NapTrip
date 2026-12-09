import { useEffect, useState } from 'react';
import * as Network from 'expo-network';

/**
 * Device connectivity (task 4.3). `null` = not known yet, treated as online so
 * requests are still attempted. Works in background JS too (no React needed).
 */
let online: boolean | null = null;
const listeners = new Set<(online: boolean) => void>();
let started = false;

function set(next: boolean) {
  if (next === online) return;
  online = next;
  listeners.forEach((l) => l(next));
}

function fromState(state: Network.NetworkState): boolean | null {
  if (state.isConnected === false) return false;
  if (state.isInternetReachable === false) return false;
  if (state.isConnected === true) return true;
  return null;
}

function start() {
  if (started) return;
  started = true;
  try {
    Network.getNetworkStateAsync()
      .then((s) => {
        const v = fromState(s);
        if (v !== null) set(v);
      })
      .catch(() => {});
    Network.addNetworkStateListener((s) => {
      const v = fromState(s);
      if (v !== null) set(v);
    });
  } catch (e) {
    console.warn('[network] Connectivity monitoring unavailable:', e);
  }
}

export const network = {
  /** False only when the OS says there is no connection. */
  isOnline(): boolean {
    start();
    return online !== false;
  },
  subscribe(listener: (online: boolean) => void): () => void {
    start();
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** React hook: true while the device has a connection (or it isn't known yet). */
export function useIsOnline(): boolean {
  const [value, setValue] = useState(network.isOnline());
  useEffect(() => network.subscribe(setValue), []);
  return value;
}
