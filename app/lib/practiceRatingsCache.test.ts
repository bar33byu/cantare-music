import { beforeEach, describe, expect, it, vi } from "vitest";
import { privateDataHeaders } from "./clientCacheScope";
import { invalidatePracticeRatings, loadPracticeRatings } from "./practiceRatingsCache";

function ratingsResponse(user?: string) {
  return new Response(JSON.stringify({ ratings: [] }), { headers: user ? privateDataHeaders(user) : undefined });
}

describe("practice ratings cache", () => {
  beforeEach(() => {
    invalidatePracticeRatings();
    document.cookie = "cantare-user-id=alice; path=/";
  });

  it("coalesces overlapping requests and reuses a confirmed response briefly", async () => {
    const request = vi.fn(async () => ratingsResponse("alice"));
    await Promise.all([loadPracticeRatings("alice", "song", request), loadPracticeRatings("alice", "song", request)]);
    await loadPracticeRatings("alice", "song", request);
    expect(request).toHaveBeenCalledTimes(1);

    invalidatePracticeRatings();
    await loadPracticeRatings("alice", "song", request);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not reuse old account data or store an unverified response", async () => {
    const alice = vi.fn(async () => ratingsResponse("alice"));
    await loadPracticeRatings("alice", "song", alice);
    document.cookie = "cantare-user-id=bob; path=/";
    const bob = vi.fn(async () => ratingsResponse("bob"));
    await expect(loadPracticeRatings("alice", "song", bob)).rejects.toThrow();
    await loadPracticeRatings("bob", "song", bob);
    expect(bob).toHaveBeenCalledTimes(2);

    const unverified = vi.fn(async () => ratingsResponse());
    await loadPracticeRatings("bob", "different", unverified);
    await loadPracticeRatings("bob", "different", unverified);
    expect(unverified).toHaveBeenCalledTimes(2);
  });
});
