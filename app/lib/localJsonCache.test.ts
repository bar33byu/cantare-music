import { expect, it } from "vitest";
import { buildUserScopedCacheKey, readCachedJson, writeCachedJson } from "./localJsonCache";

it("serves local snapshots only while the browser account matches", () => {
  const key = buildUserScopedCacheKey("songs", "alice");
  writeCachedJson(key, ["Alice's song"]);

  document.cookie = "cantare-user-id=alice; path=/";
  expect(readCachedJson(key)?.value).toEqual(["Alice's song"]);
  document.cookie = "cantare-user-id=bob; path=/";
  expect(readCachedJson(key)).toBeNull();
  document.cookie = "cantare-user-id=; max-age=0; path=/";
  expect(readCachedJson(key)).toBeNull();
});
