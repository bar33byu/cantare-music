import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { buildUserScopedCacheKey, writeCachedJson } from "../lib/localJsonCache";
import { readDataUsage, recordDataSample } from "../lib/dataUsage";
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
