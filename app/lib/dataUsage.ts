export type DataCategory = "api" | "audio" | "other";
export interface DataSample {
  category: DataCategory;
  source: "network" | "cache" | "unknown";
  bodyBytes: number | null;
  transferBytes?: number;
  apiGroup?: ApiTrafficGroup;
  at: number;
}

export const DATA_CATEGORIES = ["api", "audio", "other"] as const;
export const API_TRAFFIC_LABELS = {
  midi: "MIDI and contours",
  ratings: "Ratings and review",
  sessions: "Practice sessions",
  taps: "Tap practice",
  songs: "Songs and library",
  playlists: "Playlists",
  warmups: "Warmups",
  other: "Other API requests",
} as const;
export type ApiTrafficGroup = keyof typeof API_TRAFFIC_LABELS;
type ApiTrafficTotals = { requests: number; bodyBytes: number; unknownBody: number };

export function getApiTrafficGroup(pathname: string): ApiTrafficGroup {
  // Persist only these fixed groups. Paths can contain song IDs or share tokens.
  if (/^\/api\/(?:songs\/[^/]+|(?:share|shared)\/playlists\/[^/]+\/songs\/[^/]+)\/midi(?:\/|$)/.test(pathname)) return "midi";
  if (/^\/api\/songs\/[^/]+\/(?:ratings|memory-review)(?:\/|$)/.test(pathname)) return "ratings";
  if (/^\/api\/(?:song-practice-sessions|exercise-practice-sessions)(?:\/|$)/.test(pathname)
    || /^\/api\/songs\/[^/]+\/practice$/.test(pathname)) return "sessions";
  if (/^\/api\/songs\/[^/]+\/(?:tap-sessions|tap-heatmap)(?:\/|$)/.test(pathname)) return "taps";
  if (/^\/api\/(?:share\/|shared\/)?playlists(?:\/|$)/.test(pathname)) return "playlists";
  if (/^\/api\/songs(?:\/|$)/.test(pathname)) return "songs";
  if (/^\/api\/exercises(?:\/|$)/.test(pathname)) return "warmups";
  return "other";
}
export const DATA_USAGE_CHANGED = "cantare-data-usage-changed";
const DB_NAME = "cantare-data-usage";
const STORE_NAME = "totals";

function emptyTotals() {
  return {
    requests: 0, hits: 0, unknownSource: 0, unknownBody: 0,
    transferBytes: 0, estimatedNetworkBody: 0, unknownTransfer: 0, networkBody: 0, cacheBody: 0,
  };
}

export function emptyUsage(since = Date.now()) {
  return {
    since,
    resetAt: null as number | null,
    totals: { api: emptyTotals(), audio: emptyTotals(), other: emptyTotals() },
    apiTraffic: {} as Partial<Record<ApiTrafficGroup, ApiTrafficTotals>>,
  };
}

export type DataUsage = ReturnType<typeof emptyUsage>;

export function addSample(usage: DataUsage, sample: DataSample) {
  if (sample.at < usage.since) return;
  const totals = usage.totals[sample.category];
  totals.requests++;
  if (sample.source === "unknown") {
    totals.unknownSource++;
    return;
  }
  if (sample.bodyBytes === null) totals.unknownBody++;
  totals.transferBytes += sample.transferBytes ?? 0;
  if (sample.source === "cache") {
    totals.hits++;
    totals.cacheBody += sample.bodyBytes ?? 0;
  } else {
    totals.networkBody += sample.bodyBytes ?? 0;
    if (sample.category === "api" && sample.apiGroup) {
      const groups = usage.apiTraffic ??= {};
      const group = groups[sample.apiGroup] ??= { requests: 0, bodyBytes: 0, unknownBody: 0 };
      group.requests++;
      group.bodyBytes += sample.bodyBytes ?? 0;
      if (sample.bodyBytes === null) group.unknownBody++;
    }
    if (sample.transferBytes === undefined) {
      totals.unknownTransfer++;
      totals.estimatedNetworkBody += sample.bodyBytes ?? 0;
    }
  }
}

export type ResourceTimingSample = PerformanceResourceTiming & { deliveryType?: string };

export function classifyTiming(entry: ResourceTimingSample, origin: string, timeOrigin: number): DataSample | null {
  const url = new URL(entry.name);
  if (!["http:", "https:"].includes(url.protocol)) return null;
  const isAudio = entry.initiatorType === "audio" || /\.(?:mp3|m4a|wav|ogg|aac)$/i.test(url.pathname);
  const category = isAudio ? "audio" : url.origin === origin && url.pathname.startsWith("/api/") ? "api" : "other";
  if (category === "other" && url.origin !== origin) return null;

  // Worker samples come from the worker itself. The outer timing entry does
  // not describe the worker's network request.
  if (entry.workerStart > 0) return null;
  const at = timeOrigin + entry.startTime;
  const bodyBytes = entry.decodedBodySize > 0 ? entry.decodedBodySize : null;
  if (entry.deliveryType === "cache") {
    return { category, source: "cache", bodyBytes, transferBytes: entry.transferSize, at };
  }
  if (entry.transferSize > 0) {
    const apiGroup = category === "api" ? getApiTrafficGroup(url.pathname) : undefined;
    return { category, source: "network", bodyBytes, transferBytes: entry.transferSize, apiGroup, at };
  }
  if (entry.transferSize === 0 && bodyBytes !== null) {
    return { category, source: "cache", bodyBytes, at };
  }
  return { category, source: "unknown", bodyBytes: null, at };
}

let connection: Promise<IDBDatabase> | undefined;
let memory = emptyUsage(0);
let persistent = true;
let pendingSamples: DataSample[] = [];
let scheduled = false;
let updates = Promise.resolve();

function openUsageDb() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return connection;
}

async function accessUsage(update?: (usage: DataUsage) => DataUsage): Promise<DataUsage> {
  try {
    const db = await openUsageDb();
    const usage = await new Promise<DataUsage>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, update ? "readwrite" : "readonly");
      const store = tx.objectStore(STORE_NAME);
      const read = store.get("usage");
      let value: DataUsage;
      read.onsuccess = () => {
        value = read.result ?? emptyUsage(0);
        if (update) {
          value = update(value);
          store.put(value, "usage");
        }
      };
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    persistent = true;
    memory = usage;
    return usage;
  } catch {
    persistent = false;
    if (update) memory = update(memory);
    return memory;
  }
}

export function recordDataSample(sample: DataSample) {
  if (typeof window === "undefined") return;
  pendingSamples.push(sample);
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    const samples = pendingSamples;
    pendingSamples = [];
    updates = updates.then(async () => {
      await accessUsage((usage) => {
        for (const item of samples) addSample(usage, item);
        return usage;
      });
      window.dispatchEvent(new Event(DATA_USAGE_CHANGED));
    });
  });
}

export async function readDataUsage() {
  await updates;
  return { usage: await accessUsage(), persistent };
}

export async function resetDataUsage() {
  const resetAt = Date.now();
  const reset = async () => {
    await accessUsage(() => ({ ...emptyUsage(resetAt), resetAt }));
    window.dispatchEvent(new Event(DATA_USAGE_CHANGED));
  };
  updates = updates.then(reset);
  await updates;
}

export function recordLocalCacheHit(bodyBytes: number | null, at = Date.now()) {
  recordDataSample({ category: "api", source: "cache", bodyBytes, at });
}

export function recordWorkerDataSample(data: unknown) {
  if (!data || typeof data !== "object") return;
  const sample = data as DataSample & { type?: string; apiPath?: string };
  if (sample.type !== "CANTARE_DATA_METRIC" || !DATA_CATEGORIES.includes(sample.category)
      || !["network", "cache", "unknown"].includes(sample.source) || !Number.isFinite(sample.at)
      || (sample.bodyBytes !== null && (!Number.isFinite(sample.bodyBytes) || sample.bodyBytes < 0))) return;
  const apiGroup = sample.category === "api" && typeof sample.apiPath === "string"
    ? getApiTrafficGroup(sample.apiPath) : undefined;
  recordDataSample({ category: sample.category, source: sample.source, bodyBytes: sample.bodyBytes, apiGroup, at: sample.at });
}

const observedEntries = new WeakSet<PerformanceEntry>();

export function observeDataUsage() {
  if (typeof PerformanceObserver !== "function") return;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (observedEntries.has(entry)) continue;
      observedEntries.add(entry);
      const sample = classifyTiming(entry as PerformanceResourceTiming, location.origin, performance.timeOrigin);
      if (sample) recordDataSample(sample);
    }
  });
  try {
    observer.observe({ type: "resource", buffered: true });
  } catch {
    return;
  }
  return () => observer.disconnect();
}
