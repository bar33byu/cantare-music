"use client";

import { useEffect, useRef, useState } from "react";
import { useAudioPlayer } from "../hooks/useAudioPlayer";
import { isScopedResponse } from "../lib/clientCacheScope";
import { PitchContourThumbnail } from "./PitchContourThumbnail";
import type { PitchContourNote } from "../types";
import {
  buildRecallQueue,
  midiAnswerKeyContourNotes,
  revealLyricsAtLevel,
  recallScheduleKey,
  readRecallHistory,
  recordRecall,
  type RecallItem,
  type RecallPlaylist,
  type RecallResult,
} from "../lib/recallReview";

type ReviewRequest = (url: string, init?: RequestInit) => Promise<Response>;
type Queue = ReturnType<typeof buildRecallQueue>;
type ReviewState =
  | { phase: "closed" | "loading" | "error" }
  | { phase: "review"; queue: Queue; index: number; saved: number };

const primaryButton = "rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700";
const secondaryButton = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50";
const choices: Array<{ result: RecallResult; label: string }> = [
  { result: "missed", label: "Missed" },
  { result: "shaky", label: "Shaky" },
  { result: "clean", label: "From memory" },
];

async function loadActivePlaylists(request: ReviewRequest, userId: string, signal: AbortSignal) {
  const get = (url: string) => request(url, { signal, cache: "no-store" });
  const response = await get("/api/playlists");
  if (!response.ok || !isScopedResponse(response, userId)) throw new Error("Unable to load playlists");

  const { playlists }: { playlists: Array<Pick<RecallPlaylist, "id" | "isRetired">> } = await response.json();
  const ids = new Set(playlists.filter((playlist) => !playlist.isRetired).map((playlist) => playlist.id));
  const details = await Promise.all(Array.from(ids, async (id) => {
    const detail = await get(`/api/playlists/${encodeURIComponent(id)}`);
    if (detail.status === 404) return null;
    if (!detail.ok || !isScopedResponse(detail, userId)) throw new Error("Unable to load playlist sections");
    const playlist: RecallPlaylist = await detail.json();
    await Promise.all(playlist.songs.filter((song) => song.hasMidiContour).map(async (song) => {
      try {
        const midiResponse = await get(`/api/songs/${encodeURIComponent(song.id)}/midi`);
        if (!midiResponse.ok || !isScopedResponse(midiResponse, userId)) return;
        const midi = await midiResponse.json() as {
          segmentAnswerKeys?: Record<string, import("../lib/midiGuidedTapPractice").MidiSegmentAnswerKey>;
        };
        const notesBySegment: Record<string, PitchContourNote[]> = {};
        for (const answerKey of Object.values(midi.segmentAnswerKeys ?? {})) {
          Object.assign(notesBySegment, midiAnswerKeyContourNotes(answerKey));
        }
        for (const segment of song.segments) {
          if (!segment.pitchContourNotes?.length && notesBySegment[segment.id]?.length) {
            segment.pitchContourNotes = notesBySegment[segment.id];
          }
        }
      } catch {
        // Keep an audio melody activity available if MIDI data cannot be loaded.
      }
    }));
    return playlist;
  }));

  return details.filter((playlist) => playlist !== null);
}

function ReviewAudio({ url, startMs, endMs }: { url: string; startMs: number; endMs: number }) {
  const { play, pause, isPlaying, isBuffering, playbackError } = useAudioPlayer(url);
  const active = isPlaying || isBuffering;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        className={secondaryButton}
        type="button"
        onClick={() => active ? pause() : play(startMs, endMs)}
      >
        {active ? "Pause audio" : "Hear section"}
      </button>
      {playbackError && <p role="status" className="text-sm text-red-700">{playbackError}</p>}
    </div>
  );
}

function RecallCard({ item, onAdvance }: { item: RecallItem; onAdvance: (result?: RecallResult) => void }) {
  const [revealed, setRevealed] = useState(false);
  const [lyricReveal, setLyricReveal] = useState(0);
  const { segment, song, playlists, audioUrl, activity } = item;
  const contourNotes = segment.pitchContourNotes ?? [];
  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-lg font-semibold text-slate-900">{song.title}</h3>
        <p className="text-sm text-slate-600">
          Section {segment.label || segment.order + 1} · {activity === "lyrics" ? "Lyrics" : activity === "contour" ? "Melodic contour" : "Sing along"} · {playlists.map(({ name }) => name).join(" · ")}
        </p>
      </div>
      <div className="space-y-3 rounded-lg bg-slate-50 p-3 text-slate-800">
        {activity === "lyrics" ? (
          <>
            <p className="whitespace-pre-wrap font-medium" aria-live="polite">
              {revealLyricsAtLevel(segment.lyricText, lyricReveal)}
            </p>
            <label className="block text-sm font-medium text-slate-700" htmlFor="review-lyric-reveal">
              Reveal lyrics
            </label>
            <input
              id="review-lyric-reveal"
              aria-label="Reveal lyrics"
              type="range"
              min="0"
              max="100"
              step="1"
              value={lyricReveal}
              onChange={(event) => setLyricReveal(Number(event.target.value))}
              className="w-full accent-indigo-600"
            />
            <div className="flex justify-between text-xs text-slate-500">
              <span>Hidden</span>
              <span>{lyricReveal === 0 ? "Hidden" : lyricReveal === 100 ? "Full lyrics" : "Hints"}</span>
              <span>Full lyrics</span>
            </div>
          </>
        ) : activity === "melody" ? (
          <>
            <p>Sing along with the section audio, then rate how well you remembered the melody.</p>
            {audioUrl && <ReviewAudio url={audioUrl} startMs={segment.startMs} endMs={segment.endMs} />}
          </>
        ) : revealed ? (
          <>
            <PitchContourThumbnail notes={contourNotes} segmentDurationMs={Math.max(1, segment.endMs - segment.startMs)} className="h-20" />
            {audioUrl && <ReviewAudio url={audioUrl} startMs={segment.startMs} endMs={segment.endMs} />}
          </>
        ) : (
          <>
            <p>Recall the melodic contour. Hum or trace its shape, then reveal it.</p>
            {activity === "contour" && audioUrl && <ReviewAudio url={audioUrl} startMs={segment.startMs} endMs={segment.endMs} />}
          </>
        )}
      </div>
      {revealed || activity !== "contour" ? (
        <div>
          <p className="mb-2 text-sm text-slate-600">How well did you remember it?</p>
          <div className="flex flex-wrap gap-2">
            {choices.map(({ result, label }) => (
              <button key={result} className={secondaryButton} type="button" onClick={() => onAdvance(result)}>
                {label}
              </button>
            ))}
            <button className={secondaryButton} type="button" onClick={() => onAdvance()}>Skip</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button className={primaryButton} type="button" onClick={() => setRevealed(true)}>Reveal answer</button>
          <button className={secondaryButton} type="button" onClick={() => onAdvance()}>Skip</button>
        </div>
      )}
    </div>
  );
}

export function PlaylistRecallReview({ request, userId }: { request: ReviewRequest; userId: string }) {
  const [state, setState] = useState<ReviewState>({ phase: "closed" });
  const [storageError, setStorageError] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const start = async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ phase: "loading" });
    setStorageError(false);

    try {
      const playlists = await loadActivePlaylists(request, userId, controller.signal);
      if (controller.signal.aborted) return;
      const queue = buildRecallQueue(playlists, readRecallHistory(userId));
      setState({ phase: "review", queue, index: 0, saved: 0 });
    } catch {
      if (!controller.signal.aborted) setState({ phase: "error" });
    }
  };

  const close = () => {
    controllerRef.current?.abort();
    setState({ phase: "closed" });
  };

  const item = state.phase === "review" ? state.queue.items[state.index] : undefined;
  const advance = (result?: RecallResult) => {
    if (state.phase !== "review" || !item) return;
    const saved = result ? recordRecall(userId, recallScheduleKey(item.segment.id, item.activity), result) : false;
    if (result && !saved) setStorageError(true);
    setState({ ...state, index: state.index + 1, saved: state.saved + Number(saved) });
  };

  return (
    <section aria-label="Recall review" className="mb-4 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {state.phase === "closed" ? (
          <>
            <p className="text-sm text-slate-600">Recall up to five sections across your active playlists.</p>
            <button className={primaryButton} type="button" onClick={start}>Review Due</button>
          </>
        ) : (
          <>
            <h2 className="font-semibold text-slate-900">Review Due</h2>
            <button className={secondaryButton} type="button" onClick={close}>{state.phase === "loading" ? "Cancel" : "Close review"}</button>
          </>
        )}
      </div>
      {state.phase === "loading" && <p role="status" className="mt-3 text-sm text-slate-600">Finding due sections…</p>}
      {state.phase === "error" && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-red-700">Couldn’t load the sections in your active playlists.</p>
          <button className={primaryButton} type="button" onClick={start}>Try again</button>
        </div>
      )}
      {state.phase === "review" && (
        <div className="mt-3 space-y-3">
          {storageError && <p role="alert" className="text-sm text-red-700">Some review progress couldn’t be saved in this browser.</p>}
          {item ? (
            <>
              <p role="status" className="text-sm text-slate-600">{state.index + 1} of {state.queue.items.length}</p>
              <RecallCard key={item.segment.id} item={item} onAdvance={advance} />
            </>
          ) : state.queue.items.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="status" className="text-sm text-slate-700">
                Session complete. {state.saved} {state.saved === 1 ? "review" : "reviews"} saved.
              </p>
              <button className={primaryButton} type="button" onClick={start}>Review more</button>
            </div>
          ) : (
            <p role="status" className="text-sm text-slate-700">
              {state.queue.nextDueAt !== null
                ? `You’re caught up. Next review ${new Date(state.queue.nextDueAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
                : "No sections with lyrics or audio in your active playlists yet."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
