import type { SegmentRating } from "../types";
import { isResponseForAnotherUser, isScopedResponse, matchesBrowserAccount } from "./clientCacheScope";
import { recordLocalCacheHit } from "./dataUsage";
import { isAnonymousUserId } from "./userContext";

const TTL_MS = 15_000;
const MAX_ENTRIES = 50;
const entries = new Map<string, {
  songId: string;
  userId?: string;
  promise: Promise<SegmentRating[]>;
  metadata: { expiresAt: number; bytes: number | null };
}>();

export function invalidatePracticeRatings(songId?: string, userId?: string) {
  if (!songId && !userId) {
    entries.clear();
    return;
  }
  for (const [key, entry] of entries) {
    if ((!songId || entry.songId === songId) && (!userId || entry.userId === userId)) entries.delete(key);
  }
}

export async function loadPracticeRatings(userId: string | undefined, songId: string, request: () => Promise<Response>): Promise<SegmentRating[]> {
  const key = JSON.stringify([userId, songId]);
  // This is a short-lived reuse optimization for account views. Use the
  // shared cookie only as a veto, never as proof of the account on a response.
  const reusable = Boolean(userId && userId !== "default" && !isAnonymousUserId(userId) && matchesBrowserAccount(userId));
  const entry = reusable ? entries.get(key) : undefined;
  if (entry && entry.metadata.expiresAt > Date.now()) {
    const ratings = await entry.promise;
    recordLocalCacheHit(entry.metadata.bytes);
    return ratings;
  }

  const metadata = {
    expiresAt: Infinity,
    bytes: null as number | null,
  };
  const next = {
    songId,
    userId,
    metadata,
    promise: (async (): Promise<SegmentRating[]> => {
      const response = await request();
      if (!response.ok || isResponseForAnotherUser(response, userId)) throw new Error(`Could not load ratings (${response.status})`);
      const payload = await response.json() as { ratings?: SegmentRating[] };
      if (reusable && isScopedResponse(response, userId) && !response.headers.get("X-Cantare-Offline")) {
        metadata.expiresAt = Date.now() + TTL_MS;
        metadata.bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
      }
      return Array.isArray(payload.ratings) ? payload.ratings : [];
    })(),
  };
  // Verify the original response before saving the resolved ratings. Unverified
  // responses can still be read, but cannot become a later cache hit.
  if (!reusable) return next.promise;
  entries.set(key, next);
  const oldest = entries.keys().next().value;
  if (entries.size > MAX_ENTRIES && oldest !== undefined) entries.delete(oldest);
  try {
    return await next.promise;
  } finally {
    if (entries.get(key) === next && metadata.expiresAt === Infinity) entries.delete(key);
  }
}
