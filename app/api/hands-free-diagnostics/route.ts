import {
  MAX_HANDS_FREE_REPORT_BYTES,
  MAX_HANDS_FREE_REPORTS,
  playbackEvents,
  playbackGlitchReasons,
  type HandsFreeReport,
} from "../../lib/handsFreeDiagnostics";

const reasons = new Set<unknown>(playbackGlitchReasons);
const events = new Set<unknown>(playbackEvents);
const numberLimits = {
  at: Number.MAX_SAFE_INTEGER,
  pass: 1_000_000,
  song: 1_000_000,
  segment: 1_000_000,
  timeMs: 86_400_000,
  endMs: 86_400_000,
  durationMs: 86_400_000,
  readyState: 4,
  networkState: 3,
  mediaErrorCode: 4,
};
const booleanFields = ["retry", "tesla", "online", "hidden", "seeking"];

function isReport(value: unknown): value is HandsFreeReport {
  if (value === null || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return Object.keys(report).length === Object.keys(numberLimits).length + booleanFields.length + 3 &&
    Object.entries(numberLimits).every(([field, max]) => {
      const number = report[field];
      return typeof number === "number" && Number.isInteger(number) && number >= 0 && number <= max;
    }) &&
    booleanFields.every((field) => typeof report[field] === "boolean") &&
    typeof report.build === "string" && /^(unknown|\d{1,4}\.\d{1,4}\.\d{1,4}:(local|[a-f0-9]{7,12}))$/.test(report.build) &&
    reasons.has(report.reason) && Array.isArray(report.events) &&
    report.events.length <= 12 && report.events.every((event: unknown) => events.has(event));
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      !request.headers.get("content-type")?.startsWith("application/json")) {
    return new Response(null, { status: 403 });
  }

  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });

  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_HANDS_FREE_REPORT_BYTES) {
        void reader.cancel().catch(() => {});
        return new Response(null, { status: 413 });
      }
      body += decoder.decode(value, { stream: true });
    }
    const batch: unknown = JSON.parse(body + decoder.decode());
    if (!Array.isArray(batch) || batch.length === 0 || batch.length > MAX_HANDS_FREE_REPORTS ||
        !batch.every(isReport)) {
      return new Response(null, { status: 400 });
    }
    console.warn("hands-free-diagnostics", JSON.stringify(batch));
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 400 });
  }
}
