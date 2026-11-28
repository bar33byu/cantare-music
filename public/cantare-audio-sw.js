// Cantare offline runtime and background progress sync.
const VERSION = "v4";
const APP_CACHE = `cantare-app-${VERSION}`;
const API_CACHE_PREFIX = `cantare-api-${VERSION}:`;
const apiCacheName = (userId) => API_CACHE_PREFIX + encodeURIComponent(userId);
const AUDIO_CACHE = `cantare-audio-${VERSION}`;
const DB_NAME = "cantare-offline";
const QUEUE_STORE = "requests";
const USER_HEADER = "x-user-id";
const DATA_USER_HEADER = "x-cantare-data-user";
const PROGRESS_USER_HEADER = "x-cantare-progress-user";
let cacheRevision = 0;
let cacheChanges = Promise.resolve();
let queueFlush;
const SYNCABLE_PROGRESS_PATHS = [
  /^\/api\/songs\/[^/]+\/ratings$/,
  /^\/api\/song-practice-sessions(?:\/[^/]+)?$/,
  /^\/api\/exercise-practice-sessions(?:\/[^/]+)?$/,
];
const CACHEABLE_API_PATHS = [
  /^\/api\/songs(?:\/[^/]+(?:\/(?:ratings|midi|tap-sessions|tap-heatmap|memory-review))?)?$/,
  /^\/api\/playlists(?:\/[^/]+(?:\/knowledge)?)?$/,
  /^\/api\/exercises$/,
  /^\/api\/shared\/playlists(?:\/[^/]+)?$/,
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.add(new Request("/", { cache: "reload" })).catch(() => undefined);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const currentCaches = new Set([APP_CACHE, AUDIO_CACHE]);
    await Promise.all((await caches.keys())
      .filter((name) => name.startsWith("cantare-") && !currentCaches.has(name) && !name.startsWith(API_CACHE_PREFIX))
      .map((name) => caches.delete(name)));
    await self.clients.claim();
    await flushQueue();
  })());
});

self.addEventListener("sync", (event) => {
  if (event.tag === "cantare-progress-sync") event.waitUntil(flushQueue());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "CANTARE_FLUSH_OFFLINE_QUEUE") event.waitUntil(flushQueue());
  if (event.data?.type === "CANTARE_GET_OFFLINE_STATUS") event.waitUntil(notifyQueueSize());
  if (event.data?.type === "CANTARE_CLEAR_PRIVATE_CACHE" && event.data.userId) {
    event.waitUntil(invalidateApiCache(event.data.userId));
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  const isAudioRequest = request.destination === "audio"
    || /\.(?:mp3|m4a|wav|ogg|aac)(?:$|\?)/i.test(url.href);
  if (request.method === "GET") {
    if (url.origin === self.location.origin && request.headers.get(USER_HEADER)
        && CACHEABLE_API_PATHS.some((pattern) => pattern.test(url.pathname))) {
      event.respondWith(networkFirstApi(event));
    } else if (isAudioRequest && request.headers.has("range")) {
      // Media elements, especially Safari on iOS, use byte-range requests.
      // A full response from Cache Storage is not a valid substitute for the
      // requested 206 response, so let the browser preserve native range I/O.
      return;
    } else if (isAudioRequest && url.origin !== self.location.origin && !url.search) {
      event.respondWith(cacheFirst(event, AUDIO_CACHE, "audio"));
    } else if (url.origin === self.location.origin && request.mode === "navigate" && url.pathname === "/") {
      // The root is a static shell. Stats and share pages can contain account
      // data and cannot be cached under the shared app shell namespace.
      event.respondWith(networkFirstNavigation(request));
    } else if (url.origin === self.location.origin && url.pathname.startsWith("/_next/static/")) {
      event.respondWith(cacheFirst(event, APP_CACHE, "other"));
    }
    return;
  }
  if (url.origin === self.location.origin) {
    if (request.headers.get(USER_HEADER) && ["POST", "PATCH"].includes(request.method)
        && SYNCABLE_PROGRESS_PATHS.some((pattern) => pattern.test(url.pathname))) {
      event.respondWith(networkOrQueueProgress(event));
    } else if (["POST", "PATCH", "PUT", "DELETE"].includes(request.method)
        && /^\/api\/(?:songs|playlists|shared\/playlists|exercises)(?:\/|$)/.test(url.pathname)) {
      event.respondWith(networkAndInvalidate(event));
    }
  }
});

function apiCacheKey(request) {
  const url = new URL(request.url);
  // The list's refresh counter is not part of the data requested.
  if (url.pathname === "/api/songs") url.searchParams.delete("v");
  url.searchParams.set("__cantare_user", request.headers.get(USER_HEADER));
  return new Request(url.toString(), { method: "GET" });
}

async function networkFirstApi(event) {
  const request = event.request;
  const key = apiCacheKey(request);
  const userId = request.headers.get(USER_HEADER);
  const name = apiCacheName(userId);
  const revision = cacheRevision;
  let response;
  try {
    response = await fetch(request, { cache: "no-store" });
  } catch (error) {
    await cacheChanges;
    const cached = await caches.open(name).then((cache) => cache.match(key)).catch(() => undefined);
    if (cached?.headers.get(DATA_USER_HEADER) === userId) {
      reportData(event, "api", "cache", cached);
      const headers = new Headers(cached.headers);
      headers.set("X-Cantare-Offline", "cached");
      return new Response(cached.body, { status: cached.status, headers });
    }
    reportData(event, "api", "unknown");
    throw error;
  }
  reportData(event, "api", "network", response);
  const owner = response.headers.get(DATA_USER_HEADER);
  if (owner && owner !== userId) return new Response(null, { status: 409 });
  await cacheChanges;
  if (response.ok && owner === userId) {
    await caches.open(name).then((cache) => {
      if (revision === cacheRevision) return cache.put(key, response.clone());
    }).catch(() => undefined);
  } else if ([401, 403, 404].includes(response.status)) {
    await caches.open(name).then((cache) => cache.delete(key)).catch(() => undefined);
  }
  return response;
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(APP_CACHE).catch(() => null);
  try {
    const response = await fetch(request);
    if (response.ok) await cache?.put("/", response.clone()).catch(() => undefined);
    return response;
  } catch (error) {
    const cached = await cache?.match("/").catch(() => undefined);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(event, cacheName, category) {
  const request = event.request;
  const cache = await caches.open(cacheName).catch(() => null);
  const cached = await cache?.match(request).catch(() => undefined);
  if (cached) {
    reportData(event, category, "cache", cached);
    return cached;
  }
  const response = await fetch(request).catch(async (error) => {
    reportData(event, category, "unknown");
    throw error;
  });
  // This fetch may itself use the HTTP cache. Without its timing there is no
  // reliable way to tell how much went over the network.
  reportData(event, category, "unknown", response);
  // CacheStorage rejects partial (206) media responses; never turn a successful
  // online play into a failure just because that response cannot be persisted.
  if ((response.status === 200 || response.type === "opaque")
      && (category !== "audio" || request.credentials !== "include"
        || /(?:^|,)\s*public(?:,|$)/i.test(response.headers.get("cache-control") || ""))) {
    if (cache) {
      const write = cache.put(request, response.clone()).catch(() => undefined);
      if (request.destination === "audio") event.waitUntil(write);
      else await write;
    }
  }
  return response;
}

function reportData(event, category, source, response) {
  if (!event.clientId || !self.clients.get) return;
  const at = Number.isFinite(event.timeStamp) ? performance.timeOrigin + event.timeStamp : Date.now();
  const apiPath = category === "api" && source === "network" ? new URL(event.request.url).pathname : undefined;
  const bodySize = source === "unknown" ? Promise.resolve(null) : responseBodySize(response, category);
  event.waitUntil(Promise.all([self.clients.get(event.clientId), bodySize]).then(([client, bodyBytes]) => {
    client?.postMessage({ type: "CANTARE_DATA_METRIC", category, source, bodyBytes, at, apiPath });
  }).catch(() => undefined));
}

async function responseBodySize(response, category) {
  if (!response) return null;
  const length = response.headers.get("content-length");
  if (length !== null && /^\d+$/.test(length) && !response.headers.has("content-encoding")) return Number(length);
  if (category !== "api") return null;
  if (!response.body) return response.type === "opaque" ? null : 0;
  // Cap the extra stream reading needed to estimate small JSON response sizes.
  const reader = response.clone().body.getReader();
  try {
    let size = 0;
    while (size <= 256 * 1024) {
      const { value, done } = await reader.read();
      if (done) return size;
      size += value.byteLength;
    }
    return null;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function invalidateApiCache(userId, paths = []) {
  cacheRevision += 1;
  cacheChanges = cacheChanges.then(async () => {
    const names = (await caches.keys()).filter((name) => userId ? name === apiCacheName(userId) : name.startsWith(API_CACHE_PREFIX));
    await Promise.all(names.map(async (name) => {
      if (!paths.length) return caches.delete(name);
      const cache = await caches.open(name);
      await Promise.all((await cache.keys()).map((key) => {
        const { pathname } = new URL(key.url);
        if (paths.some((path) => path instanceof RegExp
          ? path.test(pathname)
          : pathname === path || (path !== "/api/songs" && pathname.startsWith(path + "/")))) {
          return cache.delete(key);
        }
      }));
    }));
  }).catch(() => undefined);
  return cacheChanges;
}

async function invalidateMutation(request) {
  const pathname = new URL(request.url).pathname;
  const [, , family, id, subresource] = pathname.split("/");
  if (family === "songs" && subresource === "ratings") {
    await invalidateApiCache(request.headers.get(USER_HEADER), [pathname, /^\/api\/playlists\/[^/]+\/knowledge$/]);
    await notifyClients("CANTARE_RATINGS_INVALIDATED", { songId: id, userId: request.headers.get(USER_HEADER) });
  } else if (family === "songs" && subresource === "memory-review") {
    await invalidateApiCache(null, [pathname, `/api/songs/${id}/ratings`, /^\/api\/playlists\/[^/]+\/knowledge$/]);
    await notifyClients("CANTARE_RATINGS_INVALIDATED", { songId: id });
  } else if (family === "songs" && subresource === "tap-sessions") {
    await invalidateApiCache(request.headers.get(USER_HEADER), [`/api/songs/${id}/tap-sessions`, `/api/songs/${id}/tap-heatmap`]);
  } else if (family === "songs" && id) {
    await invalidateApiCache(null, ["/api/songs", `/api/songs/${id}`, "/api/playlists", "/api/shared/playlists"]);
    await notifyClients("CANTARE_RATINGS_INVALIDATED", { songId: id });
  } else if (family === "songs") {
    await invalidateApiCache(null, ["/api/songs"]);
  } else {
    await invalidateApiCache(null, family === "exercises" ? ["/api/exercises"] : ["/api/playlists", "/api/shared/playlists"]);
  }
}

async function networkAndInvalidate(event) {
  const response = await fetch(event.request);
  reportData(event, "api", "network", response);
  if (response.ok) {
    await invalidateMutation(event.request);
    if (!/\/tap-sessions(?:\/|$)/.test(new URL(event.request.url).pathname)) {
      await notifyClients("CANTARE_LISTS_INVALIDATED");
    }
  }
  return response;
}

async function networkOrQueueProgress(event) {
  const request = event.request;
  const headers = new Headers(request.headers);
  headers.set(PROGRESS_USER_HEADER, request.headers.get(USER_HEADER));
  const scopedRequest = new Request(request, { headers });
  const copy = scopedRequest.clone();
  let response;
  try {
    response = await fetch(scopedRequest);
  } catch {
    await enqueueRequest(copy);
    await updateRatingsCache(copy);
    reportData(event, "api", "unknown");
    await self.registration.sync?.register("cantare-progress-sync").catch(() => undefined);
    await notifyQueueSize();
    return new Response(JSON.stringify({ queued: true, offline: true }), {
      status: 202,
      headers: { "Content-Type": "application/json", "X-Cantare-Offline": "queued" },
    });
  }
  reportData(event, "api", "network", response);
  if (response.ok && response.headers.get(DATA_USER_HEADER)) await invalidateMutation(copy);
  return response;
}

async function updateRatingsCache(request) {
  const url = new URL(request.url);
  if (request.method !== "POST" || !/^\/api\/songs\/[^/]+\/ratings$/.test(url.pathname)) return;
  try {
    const revision = cacheRevision;
    await cacheChanges;
    const payload = await request.clone().json();
    if (!Array.isArray(payload.ratings)) return;
    const getRequest = new Request(url.toString(), { headers: { [USER_HEADER]: request.headers.get(USER_HEADER) || "" } });
    const key = apiCacheKey(getRequest);
    const userId = request.headers.get(USER_HEADER);
    const cache = await caches.open(apiCacheName(userId));
    // Only apply an optimistic write to a snapshot whose account was confirmed.
    if ((await cache.match(key))?.headers.get(DATA_USER_HEADER) !== userId) return;
    if (revision !== cacheRevision) return;
    const body = JSON.stringify({ ratings: payload.ratings });
    await cache.put(key, new Response(body, {
      status: 200, headers: { "Content-Type": "application/json", [DATA_USER_HEADER]: userId },
    }));
  } catch { /* The queued write remains valid if the optimistic cache update fails. */ }
}

function openQueueDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(QUEUE_STORE)) {
        request.result.createObjectStore(QUEUE_STORE, { keyPath: "id", autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function enqueueRequest(request) {
  const headers = {};
  request.headers.forEach((value, name) => { headers[name] = value; });
  const body = await request.clone().arrayBuffer();
  const db = await openQueueDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(QUEUE_STORE, "readwrite");
    transaction.objectStore(QUEUE_STORE).add({
      url: request.url, method: request.method, headers, body,
      credentials: request.credentials, queuedAt: Date.now(),
    });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  }).finally(() => db.close());
}

async function getQueuedRequests() {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(QUEUE_STORE, "readonly").objectStore(QUEUE_STORE).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  }).finally(() => db.close());
}

async function deleteQueuedRequest(id) {
  const db = await openQueueDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(QUEUE_STORE, "readwrite");
    transaction.objectStore(QUEUE_STORE).delete(id);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  }).finally(() => db.close());
}

function flushQueue() {
  queueFlush ??= replayQueue().finally(() => { queueFlush = undefined; });
  return queueFlush;
}

async function replayQueue() {
  const queued = await getQueuedRequests().catch(() => []);
  for (const item of queued) {
    try {
      const userId = item.headers[USER_HEADER];
      if (!userId) continue;
      const response = await fetch(item.url, {
        method: item.method, headers: { ...item.headers, [PROGRESS_USER_HEADER]: userId }, body: item.body,
        credentials: item.credentials || "same-origin",
      });
      if (!response.ok) {
        if ([401, 403, 409].includes(response.status)) continue;
        break;
      }
      if (/\/ratings$/.test(new URL(item.url).pathname)) {
        await invalidateApiCache(userId, [new URL(item.url).pathname]);
        await notifyClients("CANTARE_RATINGS_INVALIDATED", { songId: new URL(item.url).pathname.split("/")[3], userId });
      }
      await deleteQueuedRequest(item.id);
    } catch { break; }
  }
  await notifyQueueSize();
}

async function notifyClients(type, fields = {}) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []);
  for (const client of windows) client.postMessage({ type, ...fields });
}

async function notifyQueueSize() {
  const queued = await getQueuedRequests().catch(() => []);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) client.postMessage({ type: "CANTARE_OFFLINE_STATUS", pending: queued.length });
}
