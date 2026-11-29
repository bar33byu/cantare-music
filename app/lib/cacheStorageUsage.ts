import { apiCacheName, APP_CACHE_NAME, AUDIO_CACHE_NAME, isScopedResponse } from "./clientCacheScope";
import { localJsonCachePrefix } from "./localJsonCache";
import { DATA_CATEGORIES, type DataCategory } from "./dataUsage";

function sum() {
  return { bytes: 0, entries: 0, unknown: 0, available: false };
}

export async function readCacheStorageUsage(userId: string) {
  const totals = { api: sum(), audio: sum(), other: sum() };
  const encoder = new TextEncoder();

  try {
    const prefix = localJsonCachePrefix(userId);
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const value = storage.getItem(key);
      if (value === null) continue;
      totals.api.entries++;
      totals.api.bytes += encoder.encode(value).byteLength;
    }
    totals.api.available = true;
  } catch { /* Local storage may be disabled. */ }

  const cacheNames = { api: apiCacheName(userId), audio: AUDIO_CACHE_NAME, other: APP_CACHE_NAME } satisfies Record<DataCategory, string>;
  try {
    const existing = await window.caches.keys();
    for (const category of DATA_CATEGORIES) {
      const total = totals[category];
      total.available = true;
      if (!existing.includes(cacheNames[category])) continue;
      const cache = await window.caches.open(cacheNames[category]);
      for (const request of await cache.keys()) {
        if (category === "api" && new URL(request.url).searchParams.get("__cantare_user") !== userId) continue;
        const response = await cache.match(request);
        if (!response || (category === "api" && !isScopedResponse(response, userId))) continue;
        total.entries++;
        const length = response.headers.get("content-length");
        if (length !== null && /^\d+$/.test(length) && Number.isSafeInteger(Number(length))) {
          total.bytes += Number(length);
        } else if (category === "api" && response.type !== "opaque") {
          // API snapshots are readable, even when their response lacks a length.
          try { total.bytes += (await response.arrayBuffer()).byteLength; } catch { total.unknown++; }
        } else {
          total.unknown++;
        }
      }
    }
  } catch { /* Cache Storage may be disabled. */ }
  return { totals };
}
