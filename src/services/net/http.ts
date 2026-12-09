import { network } from './network';

/**
 * Identifies the app to public APIs. Photon rejects Android's default client
 * ("okhttp/x.y") with HTTP 403, and fair-use policies ask for an app name.
 * Providers such as Transitous also want a contact URL; add one here (e.g. the
 * project's issue tracker) before using them: `Naptrip/1.0.0 (Android; +https://…)`.
 */
export const USER_AGENT = 'Naptrip/1.0.0 (Android)';
export const DEFAULT_TIMEOUT_MS = 8000;

/** Non-2xx response */
export class HttpError extends Error {
  constructor(public readonly status: number, public readonly provider: string, public readonly retryAfterMs: number | null) {
    super(`${provider} HTTP ${status}`);
  }
}

/** No connection: thrown before any request is made, so nothing waits for a timeout */
export class OfflineError extends Error {
  constructor() {
    super('No network connection');
  }
}

export class TimeoutError extends Error {
  constructor() {
    super('Network request timed out');
  }
}

/** 429 and 5xx mean "the service is unhealthy", not "your request was wrong". */
export const isOutageStatus = (status: number) => status === 429 || status >= 500;

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

/** GET a JSON document with a timeout and the app's User-Agent. */
export async function getJson(url: string, providerName: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<any> {
  if (!network.isOnline()) throw new OfflineError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal as any,
    });
    if (!response.ok) {
      throw new HttpError(response.status, providerName, parseRetryAfter(response.headers.get('Retry-After')));
    }
    return await response.json();
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new TimeoutError();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
