"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAudioPlayer } from "../hooks/useAudioPlayer";
import type { RecallItem } from "../lib/recallReview";
import type { PitchContourNote } from "../types";
import { PitchContourThumbnail } from "./PitchContourThumbnail";

const cueLengthMs = 3000;
const primaryButton = "rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700";
const secondaryButton = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50";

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
}

export function MelodicRecall({ item, loadContour, ratingControls }: {
  item: RecallItem;
  loadContour: () => Promise<PitchContourNote[]>;
  ratingControls: ReactNode;
}) {
  const { segment, blendUrl, partUrl } = item;
  const cueStartMs = Math.max(0, segment.startMs - cueLengthMs);
  const [revealed, setRevealed] = useState(false);
  const [notes, setNotes] = useState<PitchContourNote[] | null>(null);
  const [attempting, setAttempting] = useState(false);
  const [mic, setMic] = useState<"off" | "permission" | "ready" | "starting" | "recording" | "finishing">("off");
  const [take, setTake] = useState<Take | null>(null);
  const [message, setMessage] = useState("");
  const [playback, setPlayback] = useState<"reference" | "compare" | "voice" | null>(null);
  const captureRef = useRef<Capture | null>(null);
  const takeRef = useRef<Take | null>(null);
  const voiceRef = useRef<HTMLAudioElement>(null);
  const comparingRef = useRef(false);
  const answerRevision = useRef(0);
  const mountedRef = useRef(false);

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

  const stopVoice = () => {
    comparingRef.current = false;
    voiceRef.current?.pause();
  };

  const blend = useAudioPlayer(revealed ? "" : blendUrl, undefined, {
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
      if (!capture || capture.finished || (capture.startMs === undefined && reason === "buffering")) return;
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
      voice.currentTime = Math.max(0, (timeMs - take.startMs) / 1000);
      voice.muted = false;
    },
    onPlaybackInterrupted: (reason) => {
      if (reason === "error") {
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

  const enableMic = async () => {
    setMessage("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setMessage("This browser can’t record a take. You can still sing along.");
      return;
    }
    const capture: Capture = {};
    captureRef.current = capture;
    setMic("permission");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
      recorder.onstop = () => {
        if (captureRef.current !== capture) return;
        releaseMic();
        setMic("off");
        if (capture.finished && capture.startMs !== undefined && chunks.length) {
          const url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType || chunks[0].type }));
          if (takeRef.current) URL.revokeObjectURL(takeRef.current.url);
          const nextTake = { url, startMs: capture.startMs };
          takeRef.current = nextTake;
          setTake(nextTake);
        } else {
          setMessage("No take was captured. You can try recording again.");
        }
      };
      recorder.onerror = () => {
        if (captureRef.current !== capture) return;
        releaseMic();
        setMic("off");
        setMessage("Recording stopped. You can still sing along.");
      };
      setMic("ready");
      capture.timeout = window.setTimeout(() => {
        if (captureRef.current !== capture) return;
        releaseMic();
        setMic("off");
      }, 30_000);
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
        setMessage("The blend took too long to start recording. You can still sing along.");
      }, 10_000);
    } else {
      releaseMic();
      setMic("off");
    }
    setAttempting(true);
    blend.play(cueStartMs, segment.endMs);
  };

  const stopAttempt = () => {
    releaseMic();
    blend.pause();
    setAttempting(false);
    setMic("off");
  };

  const reveal = async () => {
    stopAttempt();
    setMessage("");
    setRevealed(true);
    const contour = await loadContour();
    if (mountedRef.current) setNotes(contour);
  };

  const playAnswer = (mode: "reference" | "compare" | "voice") => {
    const revision = ++answerRevision.current;
    stopVoice();
    reference.pause();
    setMessage("");
    setPlayback(mode);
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
    if (mode !== "voice") reference.play(mode === "compare" && take ? take.startMs : cueStartMs, segment.endMs);
  };

  const stopAnswer = () => {
    answerRevision.current++;
    stopVoice();
    reference.pause();
    setPlayback(null);
  };

  const activeTime = playback && playback !== "voice" && reference.isPlaying
    ? reference.currentMs - segment.startMs
    : undefined;
  const attemptCue = !blend.isPlaying || blend.isBuffering ? "Loading blend…"
    : blend.currentMs < segment.startMs ? "Lead-in" : "Sing now";
  const attemptText = blendUrl
    ? "Sing your part with the choir blend."
    : "This song has no choir blend. Hum or sing your part from memory, then reveal the answer.";

  return (
    <div className="space-y-4">
      {segment.lyricText && <p className="whitespace-pre-wrap text-base leading-relaxed text-slate-800">{segment.lyricText}</p>}
      {!revealed ? (
        <div className="space-y-3 rounded-xl bg-indigo-50/60 p-4">
          <p className="text-sm font-medium text-slate-800">{attemptText}</p>
          {blendUrl && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {attempting ? (
                  <button type="button" className={primaryButton} onClick={stopAttempt}>Stop attempt</button>
                ) : (
                  <>
                    <button type="button" className={primaryButton} disabled={mic === "finishing"} onClick={() => startAttempt(false)}>Sing with blend</button>
                    {mic === "off" && <button type="button" className={secondaryButton} onClick={() => void enableMic()}>Enable microphone</button>}
                    {mic === "ready" && <button type="button" className={secondaryButton} onClick={() => startAttempt(true)}>Record with blend</button>}
                    {(mic === "ready" || mic === "permission") && (
                      <button type="button" className={secondaryButton} onClick={stopAttempt}>Cancel microphone</button>
                    )}
                  </>
                )}
              </div>
              {attempting && <p className="text-sm font-medium text-indigo-800" role="status">{attemptCue}</p>}
              <div className="text-sm text-slate-600" role="status">
                {mic === "permission" ? "Waiting for microphone permission…"
                  : mic === "ready" ? "Microphone ready. Select Record with blend to start."
                    : mic === "recording" ? "Recording your take…"
                      : mic === "finishing" ? "Preparing your take…"
                        : take ? "Your take is ready to compare after you reveal the answer."
                          : "Optional voice takes stay in this tab."}
              </div>
            </div>
          )}
          <button type="button" className={secondaryButton} disabled={mic === "finishing"} onClick={() => void reveal()}>Reveal answer</button>
          {blend.playbackError && <p role="alert" className="text-sm text-red-700">{blend.playbackError}</p>}
        </div>
      ) : (
        <>
          <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
            <p className="text-sm font-semibold text-indigo-800">Check your melody</p>
            {notes === null ? <p role="status" className="text-sm text-slate-600">Loading contour…</p>
              : notes.length ? (
                <div role="img" aria-label="Reference melodic contour">
                  <PitchContourThumbnail notes={notes} segmentDurationMs={segment.endMs - segment.startMs} activeTimeMs={activeTime} className="h-24" />
                </div>
              ) : <p className="text-sm text-slate-600">No contour available for this section.</p>}
            <div className="flex flex-wrap items-center gap-2">
              {referenceUrl && (
                <button type="button" className={primaryButton} onClick={() => playAnswer("reference")}>{partUrl ? "Hear my part" : "Hear the choir blend"}</button>
              )}
              {take && <button type="button" className={secondaryButton} onClick={() => playAnswer("voice")}>Hear my take</button>}
              {take && referenceUrl && (
                <button type="button" className={secondaryButton} onClick={() => playAnswer("compare")}>{partUrl ? "Compare take with part" : "Compare take with blend"}</button>
              )}
              {playback && <button type="button" className={secondaryButton} onClick={stopAnswer}>Stop playback</button>}
            </div>
            {take && <audio ref={voiceRef} src={take.url} preload="auto" onEnded={() => {
              if (!comparingRef.current) setPlayback((mode) => mode === "voice" ? null : mode);
            }} />}
            {reference.playbackError && <p role="alert" className="text-sm text-red-700">{reference.playbackError}</p>}
          </div>
          {ratingControls}
        </>
      )}
      {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    </div>
  );
}
