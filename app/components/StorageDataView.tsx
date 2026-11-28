"use client";

import { useEffect, useState } from "react";
import { readCacheStorageUsage } from "../lib/cacheStorageUsage";
import { DATA_CATEGORIES, DATA_USAGE_CHANGED, readDataUsage, resetDataUsage } from "../lib/dataUsage";

const LABELS = { api: "API data", audio: "Audio", other: "App files" };

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function percentage(part: number, whole: number) {
  return whole > 0 ? `${Math.round(100 * part / whole)}%` : "—";
}

export function StorageDataView({ userId }: { userId: string }) {
  const [metrics, setMetrics] = useState<Awaited<ReturnType<typeof readDataUsage>>>();
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof readCacheStorageUsage>>>();
  const [resetting, setResetting] = useState(false);
  const [storageRevision, setStorageRevision] = useState(0);

  useEffect(() => {
    let active = true;
    const refresh = () => void readDataUsage().then((value) => { if (active) setMetrics(value); });
    refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener(DATA_USAGE_CHANGED, refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener(DATA_USAGE_CHANGED, refresh);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void readCacheStorageUsage(userId).then((value) => { if (active) setStorage(value); });
    return () => { active = false; };
  }, [storageRevision, userId]);

  return (
    <div className="space-y-3 text-sm text-slate-700">
      <p>Downloads and cache reads in this browser since the last reset. Cache storage shows known sizes for this account’s API snapshots and the browser’s app and audio files.</p>
      {metrics ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {DATA_CATEGORIES.map((category) => {
            const totals = metrics.usage.totals[category];
            const stored = storage?.totals[category];
            return (
              <div key={category} className="space-y-1 rounded-lg border border-slate-200 bg-white p-3">
                <h4 className="font-semibold text-slate-900">{LABELS[category]}</h4>
                <dl className="space-y-1 text-xs">
                  <div><dt>Network transfer (browser reported)</dt><dd className="font-semibold">{totals.transferBytes > 0 ? formatBytes(totals.transferBytes) : totals.unknownTransfer || totals.unknownSource ? "Unavailable" : "0 B"}</dd></div>
                  {totals.estimatedNetworkBody > 0 && <div><dt>Additional network response bodies (estimate)</dt><dd>{formatBytes(totals.estimatedNetworkBody)}</dd></div>}
                  <div><dt>Served from cache (known body sizes)</dt><dd className="font-semibold">{totals.hits > 0 && totals.cacheBody === 0 ? "Size unavailable" : formatBytes(totals.cacheBody)}</dd></div>
                  <div><dt>Stored in app caches (estimate)</dt><dd>{!stored ? "Checking…" : !stored.available || (stored.bytes === 0 && stored.unknown > 0) ? "Size unavailable" : formatBytes(stored.bytes)}{stored && stored.unknown > 0 ? ` · ${stored.unknown} of ${stored.entries} sizes unavailable` : ""}</dd></div>
                  <div><dt>Cache hit rates</dt><dd>{percentage(totals.hits, totals.requests - totals.unknownSource)} of known requests · {percentage(totals.cacheBody, totals.cacheBody + totals.networkBody)} of known body bytes</dd></div>
                </dl>
                {(totals.unknownSource > 0 || totals.unknownBody > 0 || totals.unknownTransfer > 0) && (
                  <p className="text-xs text-slate-500">{totals.unknownSource} source unknown · {totals.unknownBody} body size unknown among classified requests · {totals.unknownTransfer} transfers unmeasured among network requests</p>
                )}
              </div>
            );
          })}
        </div>
      ) : <p>Loading usage…</p>}
      <p className="text-xs text-slate-500">Some responses, especially cross-origin audio and range requests, expose limited timing or size information. Body sizes and browser transfer estimates use different measurements.</p>
      {metrics && !metrics.persistent && <p className="text-xs text-amber-800">Persistent metrics are unavailable in this browser. Counts last until reload.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs text-slate-500">{metrics?.usage.resetAt ? `Last reset ${new Date(metrics.usage.resetAt).toLocaleString()}` : "Metrics have not been reset"}</span>
        <button type="button" className="rounded-md border border-slate-300 px-2.5 py-1.5" onClick={() => setStorageRevision((value) => value + 1)}>Refresh storage size</button>
        <button type="button" className="rounded-md border border-slate-300 px-2.5 py-1.5 disabled:opacity-50" disabled={resetting || !metrics} onClick={() => {
          setResetting(true);
          void resetDataUsage().finally(() => setResetting(false));
        }}>Reset metrics</button>
      </div>
    </div>
  );
}
