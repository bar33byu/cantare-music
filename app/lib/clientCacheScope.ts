import { DEFAULT_USER_ID, isAnonymousUserId, USER_COOKIE_NAME } from "./userContext";

export function apiCacheName(userId: string): string {
  return `cantare-api-v4:${encodeURIComponent(userId)}`;
}
export const APP_CACHE_NAME = "cantare-app-v4";
export const AUDIO_CACHE_NAME = "cantare-audio-v4";

export function matchesBrowserAccount(userId: string): boolean {
  return typeof document !== "undefined" && document.cookie.split(";").some(
    (part) => part.trim() === `${USER_COOKIE_NAME}=${encodeURIComponent(userId)}`
  );
}

export function canReadPrivateSnapshot(userId: string): boolean {
  return userId === DEFAULT_USER_ID || isAnonymousUserId(userId) || matchesBrowserAccount(userId);
}
export const API_CACHE_USER_HEADER = "X-Cantare-Data-User";

export function matchesProgressUser(request: Request, userId: string): boolean {
  const expected = request.headers.get("X-Cantare-Progress-User");
  return expected === null || expected === userId;
}

export function privateDataHeaders(userId: string): HeadersInit {
  return {
    "Cache-Control": "private, no-store",
    Vary: "Cookie, X-User-ID",
    [API_CACHE_USER_HEADER]: userId,
  };
}

export function isScopedResponse(response: Response, userId?: string): boolean {
  return Boolean(userId && response.headers?.get(API_CACHE_USER_HEADER) === userId);
}

export function isResponseForAnotherUser(response: Response, userId?: string): boolean {
  const owner = response.headers?.get(API_CACHE_USER_HEADER);
  return Boolean(owner && userId && owner !== userId);
}
