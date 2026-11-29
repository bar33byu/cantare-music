import { AUDIO_CACHE_NAME } from "./clientCacheScope";

export type AudioPrefetchResult = "cached" | "downloaded" | "skipped" | "failed";

const inFlightPrefetches = new Map<string, Promise<AudioPrefetchResult>>();

function makeAudioRequest(audioUrl: string): Request {
  const url = new URL(audioUrl, window.location.origin);
  return new Request(url.toString(), {
    method: "GET",
    mode: url.origin === window.location.origin ? "same-origin" : "no-cors",
    credentials: "omit",
  });
}

export async function prefetchAudioFile(audioUrl: string): Promise<AudioPrefetchResult> {
  const normalizedUrl = audioUrl.trim();
  if (
    !normalizedUrl ||
    typeof window === "undefined" ||
    !("caches" in window) ||
    (typeof navigator !== "undefined" && !navigator.onLine)
  ) {
    return "skipped";
  }

  let request: Request;
  try {
    request = makeAudioRequest(normalizedUrl);
    const url = new URL(request.url);
    if (url.origin === window.location.origin || url.search || !["http:", "https:"].includes(url.protocol)) return "skipped";
  } catch {
    return "skipped";
  }
  const existing = inFlightPrefetches.get(request.url);
  if (existing) {
    return existing;
  }

  const prefetch = (async (): Promise<AudioPrefetchResult> => {
    try {
      const cache = await window.caches.open(AUDIO_CACHE_NAME);
      if (await cache.match(request)) {
        return "cached";
      }

      const response = await fetch(request, { cache: "force-cache" });
      if (response.status !== 200 && response.type !== "opaque") {
        return "failed";
      }

      // A controlling worker may have already saved the full response.
      if (!navigator.serviceWorker?.controller || !(await cache.match(request))) {
        await cache.put(request, response.clone());
      }
      return "downloaded";
    } catch {
      return "failed";
    }
  })();

  inFlightPrefetches.set(request.url, prefetch);
  try {
    return await prefetch;
  } finally {
    inFlightPrefetches.delete(request.url);
  }
}
