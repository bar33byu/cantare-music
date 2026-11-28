import type { Playlist, Segment, Song } from "../types";
import { resolvePreferredAudioUrl } from "./audioUrls";

export type RecallResult = "missed" | "shaky" | "clean";

interface RecallSchedule {
  dueAt: number;
  cleanStreak: number;
}

export type RecallHistory = Map<string, RecallSchedule>;
type RecallSegment = Pick<Segment, "id" | "order" | "label" | "lyricText" | "startMs" | "endMs">;
type RecallSong = Pick<Song, "id" | "title" | "audioUrl" | "alternateAudioUrl"> & {
  segments: Array<Omit<RecallSegment, "lyricText"> & { lyricText: string | null }>;
};
export type RecallPlaylist = Pick<Playlist, "id" | "name" | "isRetired"> & { songs: RecallSong[] };

export interface RecallItem {
  song: Pick<Song, "id" | "title">;
  segment: RecallSegment;
  audioUrl: string;
  playlists: Array<Pick<Playlist, "id" | "name">>;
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
  history.set(segmentId, scheduleRecall(result, history.get(segmentId), now));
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

export function buildRecallQueue(playlists: RecallPlaylist[], history: RecallHistory, now = Date.now()) {
  const bySegment = new Map<string, RecallItem>();
  for (const { id, name, songs, isRetired } of playlists) {
    if (isRetired) continue;
    for (const song of songs) {
      const songAudio = resolvePreferredAudioUrl(song);
      for (const { id: segmentId, order, label, lyricText: lyrics, startMs, endMs } of song.segments) {
        const audioUrl = startMs >= 0 && endMs > startMs ? songAudio : "";
        const lyricText = lyrics ?? "";
        if (!lyricText.trim() && !audioUrl) continue;
        const existing = bySegment.get(segmentId);
        if (!existing) {
          bySegment.set(segmentId, {
            song: { id: song.id, title: song.title },
            segment: { id: segmentId, order, label, lyricText, startMs, endMs },
            audioUrl,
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
  const dueAt = (item: RecallItem) => history.get(item.segment.id)?.dueAt ?? now;
  for (const item of bySegment.values()) {
    const due = dueAt(item);
    if (due > now) {
      nextDueAt = nextDueAt === null ? due : Math.min(nextDueAt, due);
      continue;
    }
    const sections = bySong.get(item.song.id) ?? [];
    sections.push(item);
    bySong.set(item.song.id, sections);
  }

  const groups = Array.from(bySong.values());
  for (const group of groups) {
    group.sort((a, b) => dueAt(a) - dueAt(b) || a.segment.order - b.segment.order || a.segment.id.localeCompare(b.segment.id));
  }

  const items: RecallItem[] = [];
  for (let round = 0; round < SESSION_SIZE && items.length < SESSION_SIZE; round++) {
    const roundItems = groups.filter((group) => round < group.length).map((group) => group[round]);
    if (roundItems.length === 0) break;
    roundItems.sort((a, b) => dueAt(a) - dueAt(b) || a.song.title.localeCompare(b.song.title) || a.song.id.localeCompare(b.song.id));
    if (roundItems.length > 1 && roundItems[0].song.id === items.at(-1)?.song.id) {
      [roundItems[0], roundItems[1]] = [roundItems[1], roundItems[0]];
    }
    items.push(...roundItems.slice(0, SESSION_SIZE - items.length));
  }
  return { items, nextDueAt };
}

export function openingLyricCue(lyrics: string): string {
  const opening = lyrics.split(/\r?\n/).map((line) => line.trim())
    .find((line) => line && !/^[SATB](?:\s*[-–/]\s*[SATB])*$/.test(line));
  if (!opening) return "";

  const words = opening.split(/\s+/);
  const cue = words.length === 1
    ? Array.from(words[0])[0]
    : words.slice(0, Math.min(3, words.length - 1)).join(" ");
  return `${cue}…`;
}
