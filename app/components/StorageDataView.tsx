"use client";

import { useEffect, useState } from "react";
import { readCacheStorageUsage } from "../lib/cacheStorageUsage";
import { API_TRAFFIC_LABELS, DATA_CATEGORIES, DATA_USAGE_CHANGED, readDataUsage, resetDataUsage, type ApiTrafficGroup } from "../lib/dataUsage";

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

  const apiGroups = Object.entries(metrics?.usage.apiTraffic ?? {}).sort(([, a], [, b]) => b.bodyBytes - a.bodyBytes || b.requests - a.requests);
  const apiTotals = metrics?.usage.totals.api;
  const attributedRequests = apiGroups.reduce((total, [, group]) => total + group.requests, 0);
  const earlierRequests = apiTotals ? apiTotals.requests - apiTotals.hits - apiTotals.unknownSource - attributedRequests : 0;

  return (
    <div className="space-y-3 text-sm text-slate-700">
      <p>This browser’s observed downloads and cache reads since the last reset.</p>
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <h4 className="font-semibold text-slate-900">Traffic across all devices</h4>
        <p className="mt-1 text-xs">Use the same date range in both hosting dashboards. Vercel reports web and API transfers. Cloudflare reports downloads from the audio bucket and excludes individual transfers below 100 KiB.</p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-xs">
          <a className="font-semibold text-indigo-700 underline" href="https://vercel.com/dashboard" target="_blank" rel="noreferrer">Vercel usage</a>
          <a className="font-semibold text-indigo-700 underline" href="https://dash.cloudflare.com/?to=/:account/r2/overview" target="_blank" rel="noreferrer">Cloudflare R2 bucket metrics</a>
        </div>
      </div>
      {metrics ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {DATA_CATEGORIES.map((category) => {
            const totals = metrics.usage.totals[category];
            const stored = storage?.totals[category];
            const knownRequests = totals.requests - totals.unknownSource;
            const cacheSizeUnavailable = totals.cacheBody === 0 && (totals.hits > 0 || totals.unknownSource > 0);
            return (
              <section key={category} aria-label={LABELS[category]} className="space-y-1 rounded-lg border border-slate-200 bg-white p-3">
                <h4 className="font-semibold text-slate-900">{LABELS[category]}</h4>
                <dl className="space-y-1 text-xs">
                  <div><dt>Network transfer (browser reported)</dt><dd className="font-semibold">{totals.transferBytes > 0 ? formatBytes(totals.transferBytes) : totals.unknownTransfer || totals.unknownSource ? "Unavailable" : "0 B"}</dd></div>
                  {totals.estimatedNetworkBody > 0 && <div><dt>Network response body sizes (estimate)</dt><dd>{formatBytes(totals.estimatedNetworkBody)}</dd></div>}
                  <div><dt>Served from cache (known body sizes)</dt><dd className="font-semibold">{cacheSizeUnavailable ? "Size unavailable" : formatBytes(totals.cacheBody)}</dd></div>
                  <div><dt>Stored in app caches (estimate)</dt><dd>{!stored ? "Checking…" : !stored.available || (stored.bytes === 0 && stored.unknown > 0) ? "Size unavailable" : formatBytes(stored.bytes)}{stored && stored.unknown > 0 ? ` · ${stored.unknown} of ${stored.entries} sizes unavailable` : ""}</dd></div>
                  <div><dt>Cache hit rates</dt><dd>{percentage(totals.hits, knownRequests)} of known requests · {percentage(totals.cacheBody, totals.cacheBody + totals.networkBody)} of known body bytes</dd></div>
                </dl>
                {totals.unknownSource > 0 && (
                  <p className="text-xs text-slate-500">
                    Source and transfer size unavailable for {totals.unknownSource} of {totals.requests} {totals.requests === 1 ? "observation" : "observations"}.
                    {category === "audio" && " Audio streams directly from file storage. The browser may hide whether a stream came from the network or its own cache."}
                  </p>
                )}
                {totals.unknownTransfer > 0 && (
                  <p className="text-xs text-slate-500">Transfer size unavailable for {totals.unknownTransfer} network {totals.unknownTransfer === 1 ? "request" : "requests"}.</p>
                )}
                {totals.unknownBody > 0 && (
                  <p className="text-xs text-slate-500">Body size unavailable for {totals.unknownBody} {totals.unknownBody === 1 ? "response" : "responses"} with a known source.</p>
                )}
                {category === "audio" && <p className="text-xs text-slate-500">Stored audio includes files saved by Cantare. The browser manages its own playback buffer separately.</p>}
              </section>
            );
          })}
        </div>
      ) : <p>Loading usage…</p>}
      {metrics && (
        <details className="rounded-lg border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer font-semibold text-slate-900">API responses by feature</summary>
          {apiGroups.length > 0 ? (
            <table className="mt-2 w-full text-left text-xs">
              <thead><tr><th scope="col">Feature</th><th scope="col" className="text-right">Requests</th><th scope="col" className="text-right">Known body sizes</th></tr></thead>
              <tbody>{apiGroups.map(([key, group]) => (
                <tr key={key} className="border-t border-slate-100">
                  <th scope="row" className="py-1 font-medium">{API_TRAFFIC_LABELS[key as ApiTrafficGroup]}</th>
                  <td className="text-right">{group.requests.toLocaleString()}</td>
                  <td className="text-right">
                    {group.unknownBody === group.requests ? "Unavailable" : formatBytes(group.bodyBytes)}
                    {group.unknownBody > 0 && <span className="block text-slate-500">{group.unknownBody} unknown</span>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          ) : <p className="mt-2 text-xs text-slate-500">Feature totals appear after this browser observes API responses from the network.</p>}
          {earlierRequests > 0 && <p className="mt-2 text-xs text-slate-500">{earlierRequests.toLocaleString()} network {earlierRequests === 1 ? "request has" : "requests have"} no feature breakdown.</p>}
        </details>
      )}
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
