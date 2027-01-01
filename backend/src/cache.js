/**
 * In-memory TTL cache. CoinGecko keyless access is shared and slow (~5 calls/min),
 * so quotes and history are reused until the TTL expires. Stale entries can still
 * be returned when a later refresh fails (rate limit or network).
 */
export class TtlCache {
  constructor() {
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    return {
      value: entry.value,
      fresh: Date.now() < entry.expiresAt,
      storedAt: entry.storedAt,
    };
  }

  set(key, value, ttlMs) {
    const storedAt = Date.now();
    this.store.set(key, {
      value,
      storedAt,
      expiresAt: storedAt + ttlMs,
    });
    return value;
  }
}

export const cache = new TtlCache();

export async function cachedFetch(key, ttlMs, loader) {
  const hit = cache.get(key);
  if (hit?.fresh) {
    return { data: hit.value, cached: true, stale: false, storedAt: hit.storedAt };
  }

  try {
    const data = await loader();
    cache.set(key, data, ttlMs);
    return { data, cached: false, stale: false, storedAt: Date.now() };
  } catch (error) {
    if (hit) {
      return {
        data: hit.value,
        cached: true,
        stale: true,
        storedAt: hit.storedAt,
        warning: error.message,
      };
    }
    throw error;
  }
}
