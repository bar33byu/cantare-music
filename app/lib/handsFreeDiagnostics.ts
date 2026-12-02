export const HANDS_FREE_DIAGNOSTICS_PATH = "/api/hands-free-diagnostics";
export const MAX_HANDS_FREE_REPORTS = 8;
export const MAX_HANDS_FREE_REPORT_BYTES = 8192;

export const playbackEvents = [
  "play-attempt", "play-resolved", "play-aborted", "play-rejected", "play-throw",
  "playing", "pause", "waiting", "stalled", "seek-before-play", "seek-before-play-deferred",
  "seeked", "loadedmetadata", "loadstart", "canplay", "error",
] as const;
export type PlaybackEvent = typeof playbackEvents[number];

export const playbackGlitchReasons = [
  "boundary-event-missing", "unexpected-pause", "no-progress", "play-blocked", "play-error", "media-error",
  "handoff-timeout",
] as const;

export interface HandsFreeGlitch {
  reason: typeof playbackGlitchReasons[number];
  retry: boolean;
  timeMs: number;
  endMs: number;
  durationMs: number;
  readyState: number;
  networkState: number;
  seeking: boolean;
  mediaErrorCode: number;
  events: PlaybackEvent[];
}

export interface HandsFreeReport extends HandsFreeGlitch {
  at: number;
  build: string;
  tesla: boolean;
  online: boolean;
  hidden: boolean;
  pass: number;
  song: number;
  segment: number;
}

const storageKey = "cantare:hands-free-diagnostics:v1";
const uploadIntervalMs = 30_000;
let reports: HandsFreeReport[] | undefined;
let uploading = false;
let lastUploadAt = -Infinity;

function queue(): HandsFreeReport[] {
  if (reports) return reports;
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(stored)) return (reports = stored.slice(-MAX_HANDS_FREE_REPORTS));
  } catch {
    // Use the in-memory queue if browser storage is disabled.
  }
  return (reports = []);
}

function save(next: HandsFreeReport[]) {
  reports = next;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // The in-memory queue is still available in this tab.
  }
}

export function recordHandsFreeGlitch(
  glitch: HandsFreeGlitch,
  context: Pick<HandsFreeReport, "build" | "pass" | "song" | "segment">
) {
  save([...queue(), {
    ...glitch,
    ...context,
    at: Date.now(),
    tesla: /tesla/i.test(navigator.userAgent),
    online: navigator.onLine,
    hidden: document.hidden,
  }].slice(-MAX_HANDS_FREE_REPORTS));
  void flushHandsFreeDiagnostics();
}

export async function flushHandsFreeDiagnostics() {
  if (uploading || !navigator.onLine || Date.now() - lastUploadAt < uploadIntervalMs) return;
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const stored = queue();
  const batch = stored.filter((report) => report?.at >= cutoff);
  if (batch.length !== stored.length) save(batch);
  if (batch.length === 0) return;

  uploading = true;
  lastUploadAt = Date.now();
  try {
    const response = await fetch(HANDS_FREE_DIAGNOSTICS_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch),
      keepalive: true,
    });
    if (response.ok || response.status === 400 || response.status === 413) {
      const sent = new Set(batch);
      save(queue().filter((report) => !sent.has(report)));
    }
  } catch {
    // Keep the batch for a later retry.
  } finally {
    uploading = false;
  }
}
