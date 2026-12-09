import { HttpError, OfflineError, isOutageStatus } from './http';

/** Anything with an id and a display name: a transit, routing or geocoding endpoint */
export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
}

export interface PoolOptions {
  /** Requests per minute per provider (stay under the provider's own limit) */
  maxPerMinute: number;
  /** Consecutive error responses (5xx/429) before the circuit opens. A timeout or
   *  network failure opens it at once: each one costs the user a full timeout. */
  failureThreshold: number;
  /** First open period; doubles on each further failure up to maxCooldownMs */
  baseCooldownMs: number;
  maxCooldownMs: number;
  /** Retries on 429/5xx when no other provider is left */
  maxRetries: number;
  /** Backoff before the first retry (doubles each time) */
  retryBaseMs: number;
}

const DEFAULTS: PoolOptions = {
  maxPerMinute: 60,
  failureThreshold: 2,
  baseCooldownMs: 60 * 1000,
  maxCooldownMs: 10 * 60 * 1000,
  maxRetries: 2,
  retryBaseMs: 1000,
};

interface Health {
  failures: number;
  /** Times the circuit opened in a row (cooldown doubles each time) */
  opens: number;
  openUntil: number;
  /** Request start times within the last minute (rate limiting) */
  recent: number[];
}

export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs requests against an ordered list of equivalent providers (task 4.2):
 * - rate limit per provider (waits for a free slot)
 * - circuit breaker: after `failureThreshold` failures a provider is skipped,
 *   with a cooldown that doubles while it keeps failing
 * - falls through to the next provider on timeouts, network errors, 429/5xx and 4xx
 *   (an id from one provider may be unknown to another)
 * - exponential backoff retries on 429/5xx when no other provider is left
 * - no attempts at all while offline, and offline failures don't trip breakers
 */
export class ProviderPool<P extends Provider> {
  private health = new Map<string, Health>();
  private options: PoolOptions;
  private lastUsed: P | null = null;

  constructor(
    public readonly label: string,
    private readonly providers: P[],
    options: Partial<PoolOptions> = {},
    private readonly sleep: Sleep = realSleep,
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  get lastProvider(): P | null {
    return this.lastUsed;
  }

  private stateOf(p: P): Health {
    let h = this.health.get(p.id);
    if (!h) {
      h = { failures: 0, opens: 0, openUntil: 0, recent: [] };
      this.health.set(p.id, h);
    }
    return h;
  }

  /** True while the provider's circuit is open (being skipped) */
  isOpen(p: P): boolean {
    return this.stateOf(p).openUntil > Date.now();
  }

  private recordSuccess(p: P) {
    const h = this.stateOf(p);
    h.failures = 0;
    h.opens = 0;
    h.openUntil = 0;
  }

  private recordFailure(p: P, openNow: boolean) {
    const h = this.stateOf(p);
    h.failures += 1;
    if (openNow || h.failures >= this.options.failureThreshold) {
      const cooldown = Math.min(this.options.baseCooldownMs * 2 ** h.opens, this.options.maxCooldownMs);
      h.opens += 1;
      h.failures = 0;
      h.openUntil = Date.now() + cooldown;
      console.warn(`[${this.label}] ${p.name} skipped for ${Math.round(cooldown / 1000)} s`);
    }
  }

  /** Waits until the provider has a free request slot this minute */
  private async takeSlot(p: P) {
    const h = this.stateOf(p);
    for (;;) {
      const now = Date.now();
      h.recent = h.recent.filter((t) => now - t < 60 * 1000);
      if (h.recent.length < this.options.maxPerMinute) {
        h.recent.push(now);
        return;
      }
      await this.sleep(60 * 1000 - (now - h.recent[0]) + 10);
    }
  }

  async run<T>(request: (provider: P) => Promise<T>): Promise<T> {
    const healthy = this.providers.filter((p) => !this.isOpen(p));
    // Every circuit open: try them all anyway (half-open) rather than fail outright
    const candidates = healthy.length > 0 ? healthy : this.providers;
    let lastError: unknown = null;

    for (let i = 0; i < candidates.length; i++) {
      const provider = candidates[i];
      const isLast = i === candidates.length - 1;
      for (let attempt = 0; ; attempt++) {
        try {
          await this.takeSlot(provider);
          const result = await request(provider);
          this.recordSuccess(provider);
          this.lastUsed = provider;
          return result;
        } catch (error) {
          lastError = error;
          if (error instanceof OfflineError) throw error; // nobody can answer; not the provider's fault
          const unreachable = !(error instanceof HttpError); // timeout or network failure
          if (unreachable || isOutageStatus((error as HttpError).status)) this.recordFailure(provider, unreachable);

          const retryable = error instanceof HttpError && isOutageStatus(error.status);
          if (isLast && retryable && attempt < this.options.maxRetries) {
            const backoff = error.retryAfterMs ?? this.options.retryBaseMs * 2 ** attempt;
            await this.sleep(Math.min(backoff, 10 * 1000));
            continue;
          }
          if (!isLast) {
            console.warn(`[${this.label}] ${provider.name} failed, trying ${candidates[i + 1].name}:`, (error as Error)?.message ?? error);
          }
          break;
        }
      }
    }
    throw lastError ?? new Error(`[${this.label}] No provider available`);
  }
}
