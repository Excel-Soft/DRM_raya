/**
 * Short TTL cache for expensive legacy-archive PP manager queries.
 * Same dashboard paint often hits queue + links summary back-to-back.
 */
const DEFAULT_TTL_MS = 120_000;

type Entry<T> = { expiresAt: number; value: T };

const store = new Map<string, Entry<unknown>>();

export async function withPpLegacyCache<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value as T;
  }
  const value = await loader();
  store.set(key, { expiresAt: now + ttlMs, value });
  return value;
}

/** Call after deploy when legacy link status logic changes (forces fresh summary rows). */
export function bumpPpLegacyCacheGeneration() {
  store.clear();
}

export function invalidatePpLegacyCache(prefix?: string) {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k);
  }
}

export { DEFAULT_TTL_MS };