import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { buildUserScopedCacheKey, writeCachedJson } from "../lib/localJsonCache";
import { readDataUsage, recordDataSample, recordWorkerDataSample, resetDataUsage } from "../lib/dataUsage";
import { StorageDataView } from "./StorageDataView";

beforeEach(() => {
  localStorage.clear();
});

it("shows measured downloads and resets counters without deleting cached data", async () => {
  const key = buildUserScopedCacheKey("songs", "alice");
  writeCachedJson(key, ["cached song"]);
  recordDataSample({ category: "api", source: "network", bodyBytes: 2048, transferBytes: 1024, at: Date.now() });
  recordDataSample({ category: "api", source: "cache", bodyBytes: 2048, at: Date.now() });
  const savedCache = localStorage.getItem(key);
  const result = render(<StorageDataView userId="alice" />);

  expect(await screen.findByText("1.0 KB")).toBeInTheDocument();
  expect(screen.getByText("50% of known requests · 50% of known body bytes")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reset metrics" }));
  await waitFor(() => expect(screen.getByText(/^Last reset /)).toBeInTheDocument());
  expect(screen.queryByText("1.0 KB")).not.toBeInTheDocument();
  expect(localStorage.getItem(key)).toBe(savedCache);
  expect((await readDataUsage()).usage.totals.api.requests).toBe(0);
  result.unmount();
});

it("shows cache storage for only the active account's local snapshots", async () => {
  const aliceKey = buildUserScopedCacheKey("songs", "alice");
  writeCachedJson(aliceKey, ["é"]);
  writeCachedJson(buildUserScopedCacheKey("songs", "bob"), ["another account's data"]);
  const bytes = new TextEncoder().encode(localStorage.getItem(aliceKey) ?? "").byteLength;
  const result = render(<StorageDataView userId="alice" />);

  expect(await screen.findByText(`${bytes} B`)).toBeInTheDocument();
  result.unmount();
});

it("shows unmeasurable audio separately from estimated API response sizes", async () => {
  await resetDataUsage();
  recordDataSample({ category: "audio", source: "unknown", bodyBytes: null, at: Date.now() });
  recordWorkerDataSample({
    type: "CANTARE_DATA_METRIC", category: "api", source: "network", bodyBytes: 3072,
    apiPath: "/api/songs/song-8/midi", at: Date.now(),
  });
  render(<StorageDataView userId="alice" />);

  const audio = within(await screen.findByRole("region", { name: "Audio" }));
  expect(await audio.findByText(/^Source and transfer size unavailable for 1 of 1 observation\./)).toBeInTheDocument();
  expect(audio.getByText("Served from cache (known body sizes)").nextElementSibling).toHaveTextContent("Size unavailable");
  expect(audio.queryByText("Network response body sizes (estimate)")).not.toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "API data" })).getByText("3.0 KB")).toBeInTheDocument();
  fireEvent.click(screen.getByText("API responses by feature"));
  expect(screen.getByRole("rowheader", { name: "MIDI and contours" })).toBeInTheDocument();
});
