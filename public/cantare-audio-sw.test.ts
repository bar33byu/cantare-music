import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

type FetchEventLike = {
  request: Request;
  respondWith: (response: Promise<Response>) => void;
};

function loadFetchHandler() {
  const listeners = new Map<string, (event: FetchEventLike) => void>();
  const workerSource = readFileSync(resolve(process.cwd(), "public/cantare-audio-sw.js"), "utf8");
  const cache = {
    match: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    add: vi.fn().mockResolvedValue(undefined),
    keys: vi.fn().mockResolvedValue([]),
    delete: vi.fn().mockResolvedValue(true),
  };
  const fetchMock = vi.fn().mockResolvedValue(new Response("audio"));

  runInNewContext(workerSource, {
    URL,
    Headers,
    Request,
    Response,
    fetch: fetchMock,
    indexedDB: {},
    caches: {
      open: vi.fn().mockResolvedValue(cache),
      keys: vi.fn().mockResolvedValue(["cantare-api-v4:alice"]),
      delete: vi.fn().mockResolvedValue(true),
    },
    self: {
      location: { origin: "https://cantare.example" },
      addEventListener: (type: string, handler: (event: FetchEventLike) => void) => {
        listeners.set(type, handler);
      },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn().mockResolvedValue([]) },
      registration: {},
    },
  });

  const handler = listeners.get("fetch");
  if (!handler) throw new Error("Service worker did not register a fetch handler");
  const respond = (request: Request) => {
    const respondWith = vi.fn();
    handler({ request, respondWith });
    return respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined;
  };
  return { handleFetch: handler, fetchMock, cache, respond };
}

describe("audio service worker", () => {
  it("leaves audio range requests to native browser networking", () => {
    const { handleFetch } = loadFetchHandler();
    const respondWith = vi.fn();

    handleFetch({
      request: new Request("https://cdn.example.com/song.mp3", {
        headers: { Range: "bytes=0-" },
      }),
      respondWith,
    });

    expect(respondWith).not.toHaveBeenCalled();
  });

  it("continues caching non-range audio downloads", () => {
    const { handleFetch } = loadFetchHandler();
    const respondWith = vi.fn();

    handleFetch({
      request: new Request("https://cdn.example.com/song.mp3"),
      respondWith,
    });

    expect(respondWith).toHaveBeenCalledTimes(1);
  });

  it("returns public audio hits and tolerates Cache Storage failure after downloading", async () => {
    const { respond, cache, fetchMock } = loadFetchHandler();
    const audio = new Request("https://cdn.example.com/song.mp3");
    cache.match.mockResolvedValueOnce(new Response("cached audio"));
    expect(await (await respond(audio))?.text()).toBe("cached audio");
    expect(fetchMock).not.toHaveBeenCalled();

    cache.put.mockRejectedValueOnce(new Error("storage is full"));
    expect(await (await respond(audio))?.text()).toBe("audio");
  });
});

describe("private API service worker", () => {
  const url = "https://cantare.example/api/songs/song-1";
  const request = (userId: string) => new Request(url, { headers: { "X-User-ID": userId } });
  const snapshot = (userId: string) => new Response(userId, { headers: { "X-Cantare-Data-User": userId } });

  it("stores only server-confirmed responses, and never accepts the old cookie-user bucket", async () => {
    const { respond, cache, fetchMock } = loadFetchHandler();
    expect(respond(new Request(url))).toBeUndefined();
    fetchMock.mockResolvedValueOnce(snapshot("bob")).mockResolvedValueOnce(snapshot("alice"));

    expect((await respond(request("alice")))?.status).toBe(409);
    expect(cache.put).not.toHaveBeenCalled();
    expect(await (await respond(request("alice")))?.text()).toBe("alice");
    const storedKey = cache.put.mock.calls[0][0] as Request;
    expect(new URL(storedKey.url).searchParams.get("__cantare_user")).toBe("alice");
  });

  it("leaves account-specific pages out of the shared app shell cache", () => {
    const { respond } = loadFetchHandler();
    const stats = new Request("https://cantare.example/stats");
    Object.defineProperty(stats, "mode", { value: "navigate" });
    expect(respond(stats)).toBeUndefined();
  });

  it("uses the matching account's snapshot only when the network fails", async () => {
    const { respond, cache, fetchMock } = loadFetchHandler();
    fetchMock.mockRejectedValue(new Error("offline"));
    cache.match.mockResolvedValueOnce(snapshot("alice")).mockResolvedValueOnce(snapshot("alice"));

    const cached = await respond(request("alice"));
    expect(await cached?.text()).toBe("alice");
    expect(cached?.headers.get("X-Cantare-Offline")).toBe("cached");
    await expect(respond(request("bob"))).rejects.toThrow("offline");

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await respond(request("alice")))?.status).toBe(403);
    expect(cache.delete).toHaveBeenCalled();
  });

  it("invalidates affected song and playlist snapshots after an edit", async () => {
    const { respond, cache } = loadFetchHandler();
    const changed = new Request(url + "?__cantare_user=alice");
    const unrelated = new Request("https://cantare.example/api/songs/song-2?__cantare_user=alice");
    const playlist = new Request("https://cantare.example/api/playlists/list-1?__cantare_user=alice");
    cache.keys.mockResolvedValueOnce([changed, unrelated, playlist]);
    await respond(new Request(url, { method: "PATCH" }));

    expect(cache.delete.mock.calls.map(([key]) => key.url)).toEqual([changed.url, playlist.url]);
  });
});
