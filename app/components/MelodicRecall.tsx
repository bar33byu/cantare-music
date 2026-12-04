"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useAudioPlayer } from "../hooks/useAudioPlayer";
import type { MelodicReference, RecallItem } from "../lib/recallReview";
import { prepareReviewTake } from "../lib/reviewTakeAudio";
import { analyzeReviewTakePitch, MAX_REVIEW_TAKE_OFFSET_MS, REVIEW_TAKE_OFFSET_STEP_MS, type ReviewPitchPoint } from "../lib/reviewTakePitch";
import { MelodicPitchComparison } from "./MelodicPitchComparison";
import { PitchContourThumbnail } from "./PitchContourThumbnail";

const cueLengthMs = 3000;
const primaryButton = "rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700";
const secondaryButton = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50";
const takeOffsetStorageKey = "cantare:review-take-offset-ms";

function readTakeOffsetMs(): number {
  try {
    const saved = Number(window.localStorage.getItem(takeOffsetStorageKey));
    if (Number.isFinite(saved)) {
      const stepped = Math.round(saved / REVIEW_TAKE_OFFSET_STEP_MS) * REVIEW_TAKE_OFFSET_STEP_MS;
      return Math.max(-MAX_REVIEW_TAKE_OFFSET_MS, Math.min(MAX_REVIEW_TAKE_OFFSET_MS, stepped));
    }
  } catch { /* The adjustment is still available when storage is disabled. */ }
  return 0;
}

interface Capture {
  stream?: MediaStream;
  recorder?: MediaRecorder;
  timeout?: number;
  armed?: boolean;
  startMs?: number;
  finished?: boolean;
}

interface Take {
  url: string;
  startMs: number;
  quiet: boolean;
  audio?: AudioBuffer;
}

export function MelodicRecall({ item, loadContour, ratingControls }: {
  item: RecallItem;
  loadContour: () => Promise<MelodicReference>;
  ratingControls: ReactNode;
}) {
  const { segment, blendUrl, partUrl } = item;
  const cueStartMs = Math.max(0, segment.startMs - cueLengthMs);
  const accompanimentUrl = blendUrl || partUrl;
  const accompanimentLabel = blendUrl ? "blend" : "part";
  const recordLabel = "Record with " + accompanimentLabel;
  const [revealed, setRevealed] = useState(false);
  const [contour, setContour] = useState<MelodicReference | null>(null);
  const [attempting, setAttempting] = useState(false);
  const [mic, setMic] = useState<"off" | "permission" | "ready" | "starting" | "recording" | "finishing">("off");
  const [take, setTake] = useState<Take | null>(null);
  const [takePitch, setTakePitch] = useState<{ url: string; runs: ReviewPitchPoint[][] } | null>(null);
  const [takeOffsetMs, setTakeOffsetMs] = useState(readTakeOffsetMs);
  const [voiceTimeMs, setVoiceTimeMs] = useState(0);
  const [message, setMessage] = useState("");
  const [playback, setPlayback] = useState<"reference" | "compare" | "voice" | null>(null);
  const captureRef = useRef<Capture | null>(null);
  const takeRef = useRef<Take | null>(null);
  const voiceRef = useRef<HTMLAudioElement>(null);
  const comparingRef = useRef(false);
  const answerRevision = useRef(0);
  const mountedRef = useRef(false);
  const timingSliderId = useId();
  const timingLabel = takeOffsetMs === 0 ? "0 ms"
    : Math.abs(takeOffsetMs) + " ms " + (takeOffsetMs < 0 ? "earlier" : "later");

  const releaseMic = useCallback(() => {
    const capture = captureRef.current;
    if (!capture) return;
    captureRef.current = null;
    window.clearTimeout(capture.timeout);
    if (capture.recorder && capture.recorder.state !== "inactive") capture.recorder.stop();
    capture.stream?.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      releaseMic();
      if (takeRef.current) URL.revokeObjectURL(takeRef.current.url);
    };
  }, [releaseMic]);

  const midiNotes = contour?.midiNotes;
  const sectionDurationMs = segment.endMs - segment.startMs;
  useEffect(() => {
    if (!revealed || !take?.audio || !midiNotes?.length) return;
    const controller = new AbortController();
    void analyzeReviewTakePitch(take.audio, {
      takeStartMs: take.startMs,
      sectionStartMs: segment.startMs,
      sectionDurationMs,
    }, controller.signal).then((runs) => {
      if (!controller.signal.aborted) setTakePitch({ url: take.url, runs });
    }).catch(() => {
      if (!controller.signal.aborted) setTakePitch({ url: take.url, runs: [] });
    });
    return () => controller.abort();
  }, [revealed, take, midiNotes, segment.startMs, sectionDurationMs]);

  const stopVoice = () => {
    comparingRef.current = false;
    voiceRef.current?.pause();
  };

  const accompaniment = useAudioPlayer(accompanimentUrl, undefined, {
    onPlaybackStarted: (timeMs) => {
      const capture = captureRef.current;
      if (!capture?.armed || !capture.recorder || capture.startMs !== undefined) return;
      try {
        capture.recorder.start();
        capture.startMs = timeMs;
        window.clearTimeout(capture.timeout);
        setMic("recording");
      } catch {
        releaseMic();
        setMic("off");
        setMessage("Couldn’t start recording. You can still sing along.");
      }
    },
    onPlaybackInterrupted: (reason) => {
      if (reason !== "buffering") setAttempting(false);
      const capture = captureRef.current;
      if (!capture?.armed || capture.finished || (capture.startMs === undefined && reason === "buffering")) return;
      if (reason === "blocked" && capture.startMs === undefined) {
        capture.armed = false;
        window.clearTimeout(capture.timeout);
        capture.timeout = window.setTimeout(() => {
          if (captureRef.current !== capture) return;
          releaseMic();
          setMic("off");
        }, 30_000);
        setMic("ready");
        return;
      }
      releaseMic();
      setMic("off");
      setMessage("Playback was interrupted. Start a fresh take to compare it with the part.");
    },
    onRangeEnd: () => {
      setAttempting(false);
      const capture = captureRef.current;
      if (capture?.recorder?.state === "recording") {
        capture.finished = true;
        setMic("finishing");
        capture.recorder.stop();
      } else {
        releaseMic();
        setMic("off");
      }
    },
  });

  const referenceUrl = partUrl || blendUrl;
  const reference = useAudioPlayer(revealed ? referenceUrl : "", undefined, {
    onPlaybackStarted: (timeMs) => {
      const voice = voiceRef.current;
      if (!comparingRef.current || !voice || !take) return;
      // Use the reference clock so a delayed seek or buffer does not shift the take.
      voice.currentTime = Math.max(0, (timeMs - take.startMs - takeOffsetMs) / 1000);
      voice.muted = false;
    },
    onPlaybackInterrupted: (reason) => {
      if (reason === "error" || reason === "blocked") {
        answerRevision.current++;
        stopVoice();
        setPlayback(null);
        return;
      }
      if (comparingRef.current && voiceRef.current) voiceRef.current.muted = true;
    },
    onRangeEnd: () => {
      answerRevision.current++;
      stopVoice();
      setPlayback(null);
    },
  });

  const recordAttempt = async () => {
    if (captureRef.current?.recorder) {
      startAttempt(true);
      return;
    }
    if (captureRef.current) return;
    setMessage("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setMessage("This browser can’t record a take. You can still sing along.");
      return;
    }
    const capture: Capture = {};
    captureRef.current = capture;
    setMic("permission");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // Keep the singer and the choir coming through the speakers.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (captureRef.current !== capture) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      capture.stream = stream;
      const recorder = new MediaRecorder(stream);
      capture.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = async () => {
        if (captureRef.current !== capture) return;
        releaseMic();
        if (capture.finished && capture.startMs !== undefined && chunks.length) {
          const original = new Blob(chunks, { type: recorder.mimeType || chunks[0].type });
          const { blob, quiet, audio } = await prepareReviewTake(original);
          if (!mountedRef.current) return;
          const url = URL.createObjectURL(blob);
          if (takeRef.current) URL.revokeObjectURL(takeRef.current.url);
          const nextTake = { url, startMs: capture.startMs, quiet, audio: item.song.hasMidiContour ? audio : undefined };
          takeRef.current = nextTake;
          setTake(nextTake);
          void reveal();
        } else {
          setMessage("No take was captured. You can try recording again.");
        }
        setMic("off");
      };
      recorder.onerror = () => {
        if (captureRef.current !== capture) return;
        releaseMic();
        setMic("off");
        setMessage("Recording stopped. You can still sing along.");
      };
      startAttempt(true);
    } catch {
      if (captureRef.current !== capture) return;
      releaseMic();
      setMic("off");
      setMessage("Couldn’t access the microphone. You can still sing along.");
    }
  };

  const startAttempt = (record: boolean) => {
    setMessage("");
    const capture = captureRef.current;
    if (record && capture?.recorder) {
      capture.armed = true;
      setMic("starting");
      window.clearTimeout(capture.timeout);
      capture.timeout = window.setTimeout(() => {
        if (captureRef.current !== capture) return;
        releaseMic();
        setMic("off");
        setMessage("The accompaniment took too long to start. You can still sing along.");
      }, 10_000);
    } else {
      releaseMic();
      setMic("off");
    }
    setAttempting(true);
    accompaniment.play(cueStartMs, segment.endMs);
  };

  const stopAttempt = () => {
    releaseMic();
    accompaniment.pause();
    setAttempting(false);
    setMic("off");
  };

  const reveal = async () => {
    stopAttempt();
    setMessage("");
    setRevealed(true);
    if (contour !== null) return;
    const answer = await loadContour();
    if (mountedRef.current) setContour(answer);
  };

  const playAnswer = (mode: "reference" | "compare" | "voice") => {
    const revision = ++answerRevision.current;
    stopVoice();
    reference.pause();
    setMessage("");
    setPlayback(mode);
    setVoiceTimeMs(0);
    const voice = voiceRef.current;
    if (mode !== "reference" && voice && take) {
      comparingRef.current = mode === "compare";
      voice.currentTime = 0;
      voice.muted = mode === "compare";
      void voice.play().catch(() => {
        if (!mountedRef.current || revision !== answerRevision.current) return;
        stopVoice();
        setPlayback(mode === "compare" ? "reference" : null);
        setMessage("Couldn’t play your take.");
      });
    }
    if (mode !== "voice") {
      const startMs = mode === "compare" && take ? Math.max(0, take.startMs + takeOffsetMs) : cueStartMs;
      reference.play(startMs, segment.endMs);
    }
  };

  const stopAnswer = () => {
    answerRevision.current++;
    stopVoice();
    reference.pause();
    setPlayback(null);
  };

  const changeTakeOffset = (offsetMs: number) => {
    setTakeOffsetMs(offsetMs);
    try {
      window.localStorage.setItem(takeOffsetStorageKey, String(offsetMs));
    } catch { /* The in-memory value still applies to this take. */ }

    const voice = voiceRef.current;
    if (!comparingRef.current || !take || !voice) return;
    const startMs = take.startMs + offsetMs;
    if (startMs >= segment.endMs) {
      stopAnswer();
      return;
    }
    if (!reference.isPlaying || reference.isBuffering) return;
    const referenceMs = reference.getCurrentMs?.() ?? reference.currentMs;
    if (referenceMs < startMs) reference.seek(startMs);
    voice.currentTime = Math.max(0, (referenceMs - startMs) / 1000);
    if (voice.paused && voice.currentTime < voice.duration) void voice.play().catch(() => undefined);
  };

  const recordAgain = () => {
    stopAnswer();
    setRevealed(false);
    void recordAttempt();
  };

  const activeTime = playback === "voice" && take ? voiceTimeMs + take.startMs + takeOffsetMs - segment.startMs
    : playback && reference.isPlaying ? reference.currentMs - segment.startMs : undefined;
  const runs = takePitch && takePitch.url === take?.url ? takePitch.runs : undefined;
  const anyVisiblePitch = runs?.some((run) =>
    run[0].timeMs + takeOffsetMs <= sectionDurationMs && run[run.length - 1].timeMs + takeOffsetMs >= 0);
  const attemptCue = !accompaniment.isPlaying || accompaniment.isBuffering ? "Loading audio…"
    : accompaniment.currentMs < segment.startMs ? "Lead-in" : "Sing now";
  const attemptText = blendUrl
    ? "Sing your part with the choir blend."
    : partUrl
      ? "Sing along with the part recording."
      : "This section has no recording. Hum or sing your part from memory, then reveal the answer.";

  return (
    <div className="space-y-4">
      {segment.lyricText && <p className="whitespace-pre-wrap text-base leading-relaxed text-slate-800">{segment.lyricText}</p>}
      {!revealed ? (
        <div className="space-y-3 rounded-xl bg-indigo-50/60 p-4">
          <p className="text-sm font-medium text-slate-800">{attemptText}</p>
          {accompanimentUrl && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {mic === "permission" ? (
                  <button type="button" className={secondaryButton} onClick={stopAttempt}>Cancel recording</button>
                ) : attempting ? (
                  <button type="button" className={primaryButton} onClick={stopAttempt}>Stop attempt</button>
                ) : mic !== "finishing" && (
                  <>
                    <button type="button" className={primaryButton} onClick={() => void recordAttempt()}>{mic === "ready" ? "Start recording" : recordLabel}</button>
                    <button type="button" className={secondaryButton} onClick={() => startAttempt(false)}>Sing with {accompanimentLabel}</button>
                  </>
                )}
              </div>
              {attempting && <p className="text-sm font-medium text-indigo-800" role="status">{attemptCue}</p>}
              <div className="text-sm text-slate-600" role="status">
                {mic === "permission" ? "Waiting for microphone permission…"
                  : mic === "ready" ? "Microphone ready. Select Start recording to begin playback."
                    : mic === "recording" ? "Recording your take…"
                      : mic === "finishing" ? "Preparing your take…"
                        : "Optional voice takes stay in this tab."}
              </div>
            </div>
          )}
          {mic === "off" && <button type="button" className={secondaryButton} onClick={() => void reveal()}>Reveal answer</button>}
          {mic !== "ready" && accompaniment.playbackError && <p role="alert" className="text-sm text-red-700">{accompaniment.playbackError}</p>}
        </div>
      ) : (
        <>
          <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
            <p className="text-sm font-semibold text-indigo-800">Check your melody</p>
            {contour === null ? <p role="status" className="text-sm text-slate-600">Loading contour…</p>
              : take && midiNotes?.length ? (
                <>
                  <MelodicPitchComparison notes={midiNotes} runs={runs ?? []} durationMs={sectionDurationMs} offsetMs={takeOffsetMs} activeTimeMs={activeTime} />
                  {take.audio && !runs && <p role="status" className="text-sm text-slate-600">Analyzing the take…</p>}
                  {anyVisiblePitch === false && <p role="status" className="text-sm text-slate-600">No clear pitch detected within the section.</p>}
                  {!take.audio && !take.quiet && <p className="text-sm text-slate-600">Pitch analysis is unavailable for this recording.</p>}
                </>
              ) : contour.notes.length ? (
                <div role="img" aria-label="Reference melodic contour">
                  <PitchContourThumbnail notes={contour.notes} segmentDurationMs={sectionDurationMs} activeTimeMs={activeTime} className="h-24" />
                </div>
              ) : <p className="text-sm text-slate-600">No contour available for this section.</p>}
            {take && contour && !midiNotes?.length && (
              <p className="text-sm text-slate-600">Pitch comparison needs aligned MIDI for this section.</p>
            )}
            {take && (
              <div className="max-w-md space-y-1">
                <div className="flex items-center gap-3 text-sm">
                  <label className="font-medium text-slate-800" htmlFor={timingSliderId}>Timing offset</label>
                  <output className="tabular-nums text-slate-600" htmlFor={timingSliderId}>{timingLabel}</output>
                  <button
                    type="button"
                    className="ml-auto text-xs font-medium text-indigo-700 underline underline-offset-4 disabled:text-slate-500 disabled:no-underline"
                    disabled={takeOffsetMs === 0}
                    onClick={() => changeTakeOffset(0)}
                  >
                    Reset timing
                  </button>
                </div>
                <input
                  id={timingSliderId}
                  type="range"
                  min={-MAX_REVIEW_TAKE_OFFSET_MS}
                  max={MAX_REVIEW_TAKE_OFFSET_MS}
                  step={REVIEW_TAKE_OFFSET_STEP_MS}
                  value={takeOffsetMs}
                  aria-valuetext={timingLabel}
                  onChange={(event) => changeTakeOffset(Number(event.target.value))}
                  className="block w-full accent-indigo-600"
                />
                <div className="flex justify-between text-xs text-slate-600" aria-hidden="true"><span>Earlier</span><span>Later</span></div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {take && <button type="button" className={primaryButton} onClick={() => playAnswer("voice")}>Hear my take</button>}
              {referenceUrl && (
                <button type="button" className={take ? secondaryButton : primaryButton} onClick={() => playAnswer("reference")}>{partUrl ? "Hear my part" : "Hear the choir blend"}</button>
              )}
              {take && referenceUrl && (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={take.startMs + takeOffsetMs >= segment.endMs}
                  onClick={() => playAnswer("compare")}
                >
                  {partUrl ? "Compare take with part" : "Compare take with blend"}
                </button>
              )}
              {playback && <button type="button" className={secondaryButton} onClick={stopAnswer}>Stop playback</button>}
              {take && <button type="button" className={secondaryButton} onClick={recordAgain}>Record again</button>}
            </div>
            {take?.quiet && <p role="status" className="text-sm text-slate-700">The microphone captured very little sound.</p>}
            {take && <audio
              ref={voiceRef}
              src={take.url}
              preload="auto"
              onTimeUpdate={(event) => {
                if (playback === "voice") setVoiceTimeMs(event.currentTarget.currentTime * 1000);
              }}
              onEnded={() => {
                if (!comparingRef.current) setPlayback((mode) => mode === "voice" ? null : mode);
              }}
            />}
            {reference.playbackError && <p role="alert" className="text-sm text-red-700">{reference.playbackError}</p>}
          </div>
          {ratingControls}
        </>
      )}
      {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    </div>
  );
}
