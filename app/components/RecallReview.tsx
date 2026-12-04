"use client";

import { useEffect, useRef, useState } from "react";
import { isScopedResponse } from "../lib/clientCacheScope";
import type { MidiSegmentAnswerKey } from "../lib/midiGuidedTapPractice";
import {
  buildRecallQueue,
  midiAnswerKeyContourNotes,
  revealLyricsAtLevel,
  recallScheduleKey,
  readRecallHistory,
  recordRecall,
  type MelodicReference,
  type RecallActivity,
  type RecallItem,
  type RecallPlaylist,
  type RecallResult,
} from "../lib/recallReview";
import { MelodicRecall } from "./MelodicRecall";

type ReviewRequest = (url: string, init?: RequestInit) => Promise<Response>;
type ReviewState =
  | { phase: "choose" }
  | { phase: "loading" | "error"; activity: RecallActivity }
  | { phase: "review"; activity: RecallActivity; queue: ReturnType<typeof buildRecallQueue>; index: number; saved: number };

const primaryButton = "rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700";
const secondaryButton = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50";
const activities = {
  lyrics: { title: "Lyric memorization", button: "Start lyric review", description: "Use the lines before and after a passage to recall the words. Reveal as much as you need." },
  melody: { title: "Melodic memory", button: "Start melody review", description: "Sing along with the choir blend or part recording, then check your melody." },
} satisfies Record<RecallActivity, { title: string; button: string; description: string }>;

async function loadActivePlaylists(request: ReviewRequest, userId: string, signal: AbortSignal) {
  const get = (url: string) => request(url, { signal, cache: "no-store" });
  const response = await get("/api/playlists");
  if (!response.ok || !isScopedResponse(response, userId)) throw new Error("Unable to load playlists");

  const { playlists }: { playlists: Array<Pick<RecallPlaylist, "id" | "isRetired">> } = await response.json();
  const ids = new Set(playlists.filter((playlist) => !playlist.isRetired).map((playlist) => playlist.id));
  const details = await Promise.all(Array.from(ids, async (id) => {
    const detail = await get("/api/playlists/" + encodeURIComponent(id));
    if (detail.status === 404) return null;
    if (!detail.ok || !isScopedResponse(detail, userId)) throw new Error("Unable to load playlist sections");
    return (await detail.json()) as RecallPlaylist;
  }));
  return details.filter((playlist) => playlist !== null);
}

function LyricRecall({ item }: { item: RecallItem }) {
  const [reveal, setReveal] = useState(0);
  const { before, after } = item.context;
  return (
    <div className="space-y-3">
      {before && <div className="border-l-2 border-slate-200 pl-3 text-sm text-slate-600"><span className="block font-semibold">Before</span>{before}</div>}
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
        <p className="text-sm font-semibold text-indigo-800">Recall this passage</p>
        <p className="mt-2 whitespace-pre-wrap break-words text-lg font-medium text-slate-900" aria-live="polite">
          {revealLyricsAtLevel(item.segment.lyricText, reveal)}
        </p>
      </div>
      {after && <div className="border-l-2 border-slate-200 pl-3 text-sm text-slate-600"><span className="block font-semibold">After</span>{after}</div>}
      <label className="block text-sm font-medium text-slate-700" htmlFor="review-lyric-reveal">Reveal lyrics</label>
      <input
        id="review-lyric-reveal"
        type="range"
        min="0"
        max="100"
        value={reveal}
        aria-valuetext={reveal === 0 ? "Hidden" : reveal === 100 ? "Full lyrics" : reveal === 1 ? "First letters" : "Hint level " + reveal + " of 100"}
        onChange={(event) => setReveal(Number(event.target.value))}
        className="w-full accent-indigo-600"
      />
      <div className="flex justify-between text-xs text-slate-600">
        <span>Hidden</span>
        <span>Full lyrics</span>
      </div>
    </div>
  );
}

export function RecallReview({ request, userId }: { request: ReviewRequest; userId: string }) {
  const [state, setState] = useState<ReviewState>({ phase: "choose" });
  const [storageError, setStorageError] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const midiBySong = useRef(new Map<string, Promise<Record<string, MidiSegmentAnswerKey>>>());

  useEffect(() => () => controllerRef.current?.abort(), []);

  const start = async (activity: RecallActivity) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    midiBySong.current.clear();
    setState({ phase: "loading", activity });
    setStorageError(false);

    try {
      const playlists = await loadActivePlaylists(request, userId, controller.signal);
      if (controller.signal.aborted) return;
      const queue = buildRecallQueue(playlists, readRecallHistory(userId), activity);
      setState({ phase: "review", activity, queue, index: 0, saved: 0 });
    } catch {
      if (!controller.signal.aborted) setState({ phase: "error", activity });
    }
  };

  const loadContour = async (item: RecallItem): Promise<MelodicReference> => {
    const { song, segment } = item;
    if (song.hasMidiContour) {
      let pending = midiBySong.current.get(song.id);
      if (!pending) {
        pending = (async () => {
          const response = await request("/api/songs/" + encodeURIComponent(song.id) + "/midi", {
            signal: controllerRef.current?.signal,
            cache: "no-store",
          });
          if (!response.ok || !isScopedResponse(response, userId)) throw new Error("Unable to load contour");
          const midi = await response.json() as { segmentAnswerKeys?: Record<string, MidiSegmentAnswerKey> };
          return midi.segmentAnswerKeys ?? {};
        })();
        midiBySong.current.set(song.id, pending);
      }
      try {
        const answerKey = (await pending)[segment.id];
        if (answerKey?.notes.length) {
          const notes = midiAnswerKeyContourNotes(answerKey)[segment.id];
          if (notes?.length) return { notes, midiNotes: answerKey.notes };
        }
      } catch {
        if (midiBySong.current.get(song.id) === pending) midiBySong.current.delete(song.id);
      }
    }
    return { notes: segment.pitchContourNotes ?? [] };
  };

  const close = () => {
    controllerRef.current?.abort();
    midiBySong.current.clear();
    setState({ phase: "choose" });
  };

  const item = state.phase === "review" ? state.queue.items[state.index] : undefined;
  const advance = (result?: RecallResult) => {
    if (state.phase !== "review" || !item) return;
    const saved = result ? recordRecall(userId, recallScheduleKey(item.segment.id, state.activity), result) : false;
    if (result && !saved) setStorageError(true);
    setState({ ...state, index: state.index + 1, saved: state.saved + Number(saved) });
  };

  const choices = (
    <div>
      <p className="mb-2 text-sm text-slate-700">How well did you remember it?</p>
      <div className="flex flex-wrap gap-2">
        <button className={primaryButton} type="button" onClick={() => advance("clean")}>From memory</button>
        <button className={secondaryButton} type="button" onClick={() => advance("shaky")}>Shaky</button>
        <button className={secondaryButton} type="button" onClick={() => advance("missed")}>Missed</button>
      </div>
    </div>
  );

  return (
    <section aria-labelledby="recall-review-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="recall-review-heading" className="text-2xl font-semibold text-slate-900">
            {state.phase === "choose" ? "Review" : activities[state.activity].title}
          </h2>
          {state.phase === "choose" && <p className="mt-1 text-sm text-slate-600">Review up to five due sections from your active playlists.</p>}
        </div>
        {state.phase !== "choose" && <button className={secondaryButton} type="button" onClick={close}>Back to Review</button>}
      </div>

      {state.phase === "choose" && (
        <div className="grid gap-3 sm:grid-cols-2">
          {(Object.keys(activities) as RecallActivity[]).map((activity) => (
            <div key={activity} className="flex flex-col items-start rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-lg font-semibold text-slate-900">{activities[activity].title}</h3>
              <p className="mb-4 mt-2 flex-1 text-sm leading-relaxed text-slate-600">{activities[activity].description}</p>
              <button className={primaryButton} type="button" onClick={() => void start(activity)}>{activities[activity].button}</button>
            </div>
          ))}
        </div>
      )}

      {state.phase === "loading" && <p role="status" className="text-sm text-slate-600">Finding due sections…</p>}
      {state.phase === "error" && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-red-700">Couldn’t load the sections in your active playlists.</p>
          <button className={primaryButton} type="button" onClick={() => void start(state.activity)}>Try again</button>
        </div>
      )}
      {state.phase === "review" && (
        <div className="space-y-4">
          {storageError && <p role="alert" className="text-sm text-red-700">Some review progress couldn’t be saved in this browser.</p>}
          {item ? (
            <article className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-xl font-semibold text-slate-900">{item.song.title}</h3>
                  <p className="mt-1 text-sm text-slate-600">Section {item.segment.label || item.segment.order + 1} · {item.playlists.map(({ name }) => name).join(" · ")}</p>
                </div>
                <p role="status" className="text-sm text-slate-600">{state.index + 1} of {state.queue.items.length}</p>
              </div>
              {state.activity === "lyrics" ? <LyricRecall key={item.segment.id} item={item} /> : (
                <MelodicRecall key={item.segment.id} item={item} loadContour={() => loadContour(item)} ratingControls={choices} />
              )}
              {state.activity === "lyrics" && choices}
              <button className="text-sm font-medium text-slate-700 underline underline-offset-4" type="button" onClick={() => advance()}>Skip section</button>
            </article>
          ) : state.queue.items.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="status" className="text-sm text-slate-700">
                Session complete. {state.saved} {state.saved === 1 ? "review" : "reviews"} saved.
              </p>
              <button className={primaryButton} type="button" onClick={() => void start(state.activity)}>Review more</button>
            </div>
          ) : (
            <p role="status" className="text-sm text-slate-700">
              {state.queue.nextDueAt !== null
                ? "You’re caught up. Next review " + new Date(state.queue.nextDueAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) + "."
                : state.activity === "lyrics"
                  ? "No sections with lyrics in your active playlists yet."
                  : "No sections with playable audio or contours in your active playlists yet."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
