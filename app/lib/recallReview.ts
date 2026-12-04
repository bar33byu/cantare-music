import type { Playlist, Segment, Song } from "../types";
import type { MidiSegmentAnswerKey } from "./midiGuidedTapPractice";

export type RecallResult = "missed" | "shaky" | "clean";
export type RecallActivity = "melody" | "lyrics";

interface RecallSchedule {
  dueAt: number;
  cleanStreak: number;
}

export type RecallHistory = Map<string, RecallSchedule>;
export function recallScheduleKey(segmentId: string, activity: RecallActivity): string {
  return `${segmentId}:${activity}`;
}
function recallSchedule(history: RecallHistory, key: string) {
  return history.get(key) ?? (key.endsWith(":melody") ? history.get(key.replace(/:melody$/, ":contour")) : undefined);
}

type RecallSegment = Pick<Segment, "id" | "order" | "label" | "lyricText" | "startMs" | "endMs" | "pitchContourNotes">;
type RecallSong = Pick<Song, "id" | "title" | "audioUrl" | "alternateAudioUrl" | "pitchContourNotes"> & {
  hasMidiContour?: boolean;
  masteryPercent?: number;
  segments: Array<Omit<RecallSegment, "lyricText"> & { lyricText: string | null }>;
};
export type RecallPlaylist = Pick<Playlist, "id" | "name" | "isRetired"> & { songs: RecallSong[] };

export interface RecallItem {
  song: Pick<RecallSong, "id" | "title" | "hasMidiContour" | "masteryPercent">;
  segment: RecallSegment;
  partUrl: string;
  blendUrl: string;
  context: { before: string; after: string };
  playlists: Array<Pick<Playlist, "id" | "name">>;
}

export interface MelodicReference {
  notes: NonNullable<Segment["pitchContourNotes"]>;
  midiNotes?: MidiSegmentAnswerKey["notes"];
}

const SESSION_SIZE = 5;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CLEAN_INTERVALS = [1, 3, 7, 14, 30];

function historyKey(userId: string) {
  return `cantare:recall-review:v1:${encodeURIComponent(userId)}`;
}

export function readRecallHistory(userId: string): RecallHistory {
  const history: RecallHistory = new Map();
  try {
    const raw = window.localStorage.getItem(historyKey(userId));
    const entries: unknown = raw ? JSON.parse(raw) : {};
    if (entries && typeof entries === "object" && !Array.isArray(entries)) {
      for (const [id, entry] of Object.entries(entries)) {
        if (entry && Number.isFinite(entry.dueAt) && Number.isInteger(entry.cleanStreak) && entry.cleanStreak >= 0) {
          history.set(id, entry);
        }
      }
    }
  } catch {
    // Reviews can still run when storage is unavailable or the old data cannot be read.
  }
  return history;
}

export function recordRecall(
  userId: string,
  segmentId: string,
  result: RecallResult,
  now = Date.now()
): boolean {
  const history = readRecallHistory(userId);
  history.set(segmentId, scheduleRecall(result, recallSchedule(history, segmentId), now));
  try {
    window.localStorage.setItem(historyKey(userId), JSON.stringify(Object.fromEntries(history)));
    return true;
  } catch {
    return false;
  }
}

export function scheduleRecall(result: RecallResult, previous: RecallSchedule | undefined, now: number): RecallSchedule {
  if (result === "missed") return { dueAt: now + 10 * MINUTE, cleanStreak: 0 };
  if (result === "shaky") return { dueAt: now + 6 * 60 * MINUTE, cleanStreak: 0 };

  const cleanStreak = Math.min((previous?.cleanStreak ?? 0) + 1, CLEAN_INTERVALS.length);
  return { dueAt: now + CLEAN_INTERVALS[cleanStreak - 1] * DAY, cleanStreak };
}

function surroundingLyrics(segments: RecallSong["segments"], index: number): RecallItem["context"] {
  const target = segments[index];
  const words = (text: string | null) => text?.trim().split(/\s+/).filter(Boolean) ?? [];
  const normalize = (word: string) => word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const targetWords = words(target.lyricText).map(normalize);

  const excerpt = (direction: -1 | 1) => {
    for (let neighborIndex = index + direction; neighborIndex >= 0 && neighborIndex < segments.length; neighborIndex += direction) {
      const neighbor = segments[neighborIndex];
      const lines = words(neighbor.lyricText);
      if (!lines.length) continue;
      const normalized = lines.map(normalize);
      let overlap = Math.min(targetWords.length, lines.length);
      while (overlap > 0) {
        const left = direction < 0 ? normalized.slice(-overlap) : targetWords.slice(-overlap);
        const right = direction < 0 ? targetWords.slice(0, overlap) : normalized.slice(0, overlap);
        if (left.every((word, wordIndex) => word === right[wordIndex])) break;
        overlap--;
      }
      const overlapsInTime = neighbor.startMs < target.endMs && neighbor.endMs > target.startMs;
      if (overlapsInTime && overlap === 0) continue;
      const outside = direction < 0 ? lines.slice(0, lines.length - overlap) : lines.slice(overlap);
      if (outside.length) return (direction < 0 ? outside.slice(-16) : outside.slice(0, 16)).join(" ");
    }
    return "";
  };

  return { before: excerpt(-1), after: excerpt(1) };
}

export function buildRecallQueue(
  playlists: RecallPlaylist[],
  history: RecallHistory,
  activity: RecallActivity,
  now = Date.now()
) {
  const bySegment = new Map<string, RecallItem>();
  for (const { id, name, songs, isRetired } of playlists) {
    if (isRetired) continue;
    for (const song of songs) {
      const segments = [...song.segments].sort((a, b) => a.order - b.order || a.startMs - b.startMs);
      for (const [index, segment] of segments.entries()) {
        const { id: segmentId, order, label, lyricText: lyrics, startMs, endMs } = segment;
        const lyricText = lyrics ?? "";
        const playable = startMs >= 0 && endMs > startMs;
        const partUrl = playable ? song.audioUrl?.trim() || "" : "";
        const blendUrl = playable ? song.alternateAudioUrl?.trim() || "" : "";
        const pitchContourNotes = activity === "lyrics" ? undefined : segment.pitchContourNotes?.length ? segment.pitchContourNotes :
          (song.pitchContourNotes ?? []).flatMap((note) => {
            const start = Math.max(startMs, note.absoluteMs);
            const end = Math.min(endMs, note.absoluteMs + note.durationMs);
            return end > start ? [{ id: note.id, timeOffsetMs: start - startMs, durationMs: end - start, lane: note.lane }] : [];
          });
        if (activity === "lyrics" ? !lyricText.trim() : !playable || !(partUrl || blendUrl || pitchContourNotes?.length || song.hasMidiContour)) continue;
        const existing = bySegment.get(segmentId);
        if (!existing) {
          bySegment.set(segmentId, {
            song: { id: song.id, title: song.title, hasMidiContour: song.hasMidiContour, masteryPercent: song.masteryPercent },
            segment: { id: segmentId, order, label, lyricText, startMs, endMs, pitchContourNotes },
            partUrl,
            blendUrl,
            context: activity === "lyrics" ? surroundingLyrics(segments, index) : { before: "", after: "" },
            playlists: [{ id, name }],
          });
        } else if (!existing.playlists.some((playlist) => playlist.id === id)) {
          existing.playlists.push({ id, name });
        }
      }
    }
  }

  const bySong = new Map<string, RecallItem[]>();
  let nextDueAt: number | null = null;
  const dueAt = (item: RecallItem) => recallSchedule(history, recallScheduleKey(item.segment.id, activity))?.dueAt ?? now;
  for (const item of bySegment.values()) {
    const due = dueAt(item);
    if (due > now) {
      nextDueAt = nextDueAt === null ? due : Math.min(nextDueAt, due);
      continue;
    }
    const items = bySong.get(item.song.id) ?? [];
    items.push(item);
    bySong.set(item.song.id, items);
  }

  const priority = (a: RecallItem, b: RecallItem) => dueAt(a) - dueAt(b) || (
    activity === "melody" ? (a.song.masteryPercent ?? 0) - (b.song.masteryPercent ?? 0) : 0
  );
  const groups = Array.from(bySong.values());
  for (const group of groups) {
    group.sort((a, b) => priority(a, b) || a.segment.order - b.segment.order || a.segment.id.localeCompare(b.segment.id));
  }

  const items: RecallItem[] = [];
  for (let round = 0; round < SESSION_SIZE && items.length < SESSION_SIZE; round++) {
    const roundItems = groups.filter((group) => round < group.length).map((group) => group[round]);
    if (roundItems.length === 0) break;
    roundItems.sort((a, b) => priority(a, b) || a.song.title.localeCompare(b.song.title) || a.song.id.localeCompare(b.song.id));
    if (roundItems.length > 1 && roundItems[0].song.id === items.at(-1)?.song.id) {
      [roundItems[0], roundItems[1]] = [roundItems[1], roundItems[0]];
    }
    items.push(...roundItems.slice(0, SESSION_SIZE - items.length));
  }
  return { items, nextDueAt };
}

export function revealLyricsAtLevel(lyrics: string, level: number): string {
  const progress = Math.max(0, Math.min(100, level)) / 100;
  return lyrics.replace(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu, (word) => {
    const characters = Array.from(word);
    const letterCount = characters.filter((character) => /[\p{L}\p{N}]/u.test(character)).length;
    const revealCount = progress === 1 ? letterCount : Math.floor((letterCount - 1) * progress) + (progress > 0 ? 1 : 0);
    let revealed = 0;
    return characters.map((character) => {
      if (!/[\p{L}\p{N}]/u.test(character)) return character;
      const visible = revealed < revealCount;
      revealed++;
      return visible ? character : "•";
    }).join("");
  });
}

export function midiAnswerKeyContourNotes(answerKey: MidiSegmentAnswerKey): Record<string, Segment["pitchContourNotes"]> {
  const notesBySegment: Record<string, NonNullable<Segment["pitchContourNotes"]>> = {};
  for (const note of answerKey.notes) {
    const notes = notesBySegment[note.segmentId] ?? [];
    notes.push({
      id: `review-midi-${answerKey.segmentId}-${note.sourceWholeSongNoteIndex}`,
      timeOffsetMs: Math.max(0, Math.round(note.segmentLocalStartTimeSeconds * 1000)),
      durationMs: Math.max(80, Math.round(note.effectiveDurationSeconds * 1000)),
      lane: note.midiPitch,
    });
    notesBySegment[note.segmentId] = notes;
  }
  for (const notes of Object.values(notesBySegment)) {
    const pitches = notes.map((note) => note.lane);
    const minPitch = Math.min(...pitches);
    const pitchRange = Math.max(1, Math.max(...pitches) - minPitch);
    for (const note of notes) note.lane = (note.lane - minPitch) / pitchRange;
  }
  return notesBySegment;
}
