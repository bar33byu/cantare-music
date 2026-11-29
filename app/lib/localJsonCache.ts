import { recordLocalCacheHit } from "./dataUsage";
import { canReadPrivateSnapshot } from "./clientCacheScope";

export const DEFAULT_LIST_CACHE_TTL_MS = 15 * 60 * 1000;

interface CachedJsonEnvelope<T> {
  value: T;
  cachedAt: number;
}

export interface CachedJsonResult<T> {
  value: T;
  cachedAt: number;
  isFresh: boolean;
}

export function localJsonCachePrefix(userId?: string): string {
  return `cantare:cache:v2:${encodeURIComponent(userId || "default")}:`;
}

export function buildUserScopedCacheKey(scope: string, userId?: string, variant?: string): string {
  const safeVariant = variant ? `:${variant.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-")}` : "";
  return `${localJsonCachePrefix(userId)}${scope}${safeVariant}`;
}

export function readCachedJson<T>(key: string, ttlMs: number = DEFAULT_LIST_CACHE_TTL_MS): CachedJsonResult<T> | null {
  try {
    const userId = decodeURIComponent(key.split(":")[3] ?? "");
    if (!canReadPrivateSnapshot(userId)) return null;
    const raw = window.localStorage.getItem(key);
    const parsed = JSON.parse(raw ?? "null") as CachedJsonEnvelope<T> | null;
    if (!parsed || typeof parsed.cachedAt !== "number" || !("value" in parsed)) {
      return null;
    }
    recordLocalCacheHit(new TextEncoder().encode(raw ?? "").byteLength);
    return {
      value: parsed.value,
      cachedAt: parsed.cachedAt,
      isFresh: Date.now() - parsed.cachedAt <= ttlMs,
    };
  } catch {
    return null;
  }
}

export function writeCachedJson<T>(key: string, value: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ value, cachedAt: Date.now() }));
  } catch {
    // The live network response is still useful even if local caching is unavailable.
  }
}

export function clearLocalJsonCache(userId: string) {
  try {
    const prefix = localJsonCachePrefix(userId);
    const storage = window.localStorage;
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (key?.startsWith(prefix) || key?.startsWith("cantare:cache:v1:")) storage.removeItem(key);
    }
  } catch { /* Storage may be unavailable. */ }
}
