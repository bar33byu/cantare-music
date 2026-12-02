import { describe, expect, it } from "vitest";
import { buildRecallQueue, midiAnswerKeyContourNotes, revealLyricsAtLevel, scheduleRecall, type RecallHistory, type RecallPlaylist } from "./recallReview";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function song(id: string, count: number): RecallPlaylist["songs"][number] {
  return {
    id,
    title: id,
    audioUrl: "",
    segments: Array.from({ length: count }, (_, order) => ({
      id: `${id}-${order}`,
      order,
      label: String(order + 1),
      lyricText: "Recall this entire line",
      startMs: order * 1000,
      endMs: (order + 1) * 1000,
    })),
  };
}

describe("recall review queue", () => {
  it("mixes overdue songs across active playlists, deduplicates sections and caps a session at five", () => {
    const alpha = song("Alpha", 4);
    const beta = song("Beta", 4);
    const history: RecallHistory = new Map([
      ["Beta-1:lyrics", { dueAt: NOW - DAY, cleanStreak: 2 }],
      ["Beta-0:lyrics", { dueAt: NOW + DAY, cleanStreak: 2 }],
    ]);
    const queue = buildRecallQueue([
      { id: "one", name: "First concert", isRetired: false, songs: [alpha] },
      { id: "two", name: "Second concert", isRetired: false, songs: [alpha, beta] },
      { id: "old", name: "Old concert", isRetired: true, songs: [alpha, song("Archived only", 2)] },
    ], history, "lyrics", NOW);

    expect(queue.items.map(({ segment }) => segment.id)).toEqual(["Beta-1", "Alpha-0", "Beta-2", "Alpha-1", "Beta-3"]);
    expect(queue.items[1].playlists.map(({ name }) => name)).toEqual(["First concert", "Second concert"]);
    expect(queue.nextDueAt).toBe(NOW + DAY);
  });

  it("uses the existing schedule when a section returns to active playlists", () => {
    const playlist = { id: "one", name: "Concert", isRetired: false, songs: [song("Alpha", 1)] };
    const dueAt = NOW + DAY;
    const history: RecallHistory = new Map([["Alpha-0:lyrics", { dueAt, cleanStreak: 1 }]]);
    expect(buildRecallQueue([{ ...playlist, isRetired: true }], history, "lyrics", NOW)).toEqual({ items: [], nextDueAt: null });
    expect(buildRecallQueue([playlist], history, "lyrics", NOW)).toEqual({ items: [], nextDueAt: dueAt });
    expect(buildRecallQueue([playlist], history, "lyrics", dueAt).items.map(({ segment }) => segment.id)).toEqual(["Alpha-0"]);
  });

  it("offers an audio answer only for a playable section and handles older empty lyrics", () => {
    const audioSong = {
      ...song("Audio", 2),
      audioUrl: "https://example.com/part.mp3",
    };
    const [first, second] = audioSong.segments;
    // Playlist responses can contain null lyrics from older rows.
    audioSong.segments = [
      { ...first, lyricText: null },
      { ...second, lyricText: "", endMs: second.startMs },
    ];
    const queue = buildRecallQueue([
      { id: "one", name: "Concert", isRetired: false, songs: [audioSong] },
    ], new Map(), "melody", NOW);

    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({
      partUrl: audioSong.audioUrl,
      blendUrl: "",
      segment: { id: first.id, lyricText: "" },
    });
  });

  it("keeps the blend separate from the part when MIDI contours are unavailable", () => {
    const audioSong = { ...song("Audio", 1), audioUrl: "https://example.com/part.mp3", alternateAudioUrl: "https://example.com/blend.mp3" };
    const queue = buildRecallQueue([
      { id: "active", name: "Current", isRetired: false, songs: [audioSong] },
    ], new Map(), "melody", NOW);
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ partUrl: audioSong.audioUrl, blendUrl: audioSong.alternateAudioUrl });
  });

  it("converts MIDI answer keys into section contour notes", () => {
    const notes = midiAnswerKeyContourNotes({
      segmentId: "section",
      midiSourceId: "midi",
      alignmentId: "alignment",
      taps: [],
      notes: [
        { segmentId: "section", sourceWholeSongNoteIndex: 2, segmentLocalStartTimeSeconds: 0.25, midiPitch: 60, pitchName: "C4", movementFromPrevious: "start", midiDurationSeconds: 0.1, effectiveDurationSeconds: 0.1 },
        { segmentId: "section", sourceWholeSongNoteIndex: 3, segmentLocalStartTimeSeconds: 0.75, midiPitch: 64, pitchName: "E4", movementFromPrevious: "up", midiDurationSeconds: 0.2, effectiveDurationSeconds: 0.2 },
      ],
    });
    expect(notes.section).toEqual([
      { id: "review-midi-section-2", timeOffsetMs: 250, durationMs: 100, lane: 0 },
      { id: "review-midi-section-3", timeOffsetMs: 750, durationMs: 200, lane: 1 },
    ]);
  });

  it("preserves existing contour schedules and leaves lyric due dates independent", () => {
    const contourSong = {
      ...song("Choir", 2),
      segments: song("Choir", 2).segments.map((segment) => ({
        ...segment,
        pitchContourNotes: [{ id: `note-${segment.id}`, timeOffsetMs: 0, lane: 0.5, durationMs: 500 }],
      })),
    };
    const playlists = [
      { id: "active", name: "Current", isRetired: false, songs: [contourSong] },
    ];
    const history: RecallHistory = new Map([["Choir-0:contour", { dueAt: NOW + DAY, cleanStreak: 2 }]]);
    const melody = buildRecallQueue(playlists, history, "melody", NOW);
    expect(melody.items.map(({ segment }) => segment.id)).toEqual(["Choir-1"]);
    expect(melody.nextDueAt).toBe(NOW + DAY);
    expect(buildRecallQueue(playlists, history, "lyrics", NOW).items.map(({ segment }) => segment.id)).toEqual(["Choir-0", "Choir-1"]);
  });

  it("uses the surrounding non-overlapping lyric text as cues", () => {
    const choir = song("Choir", 3);
    choir.segments = [
      { ...choir.segments[0], lyricText: "A helpful lead-in. Recall these", endMs: 1300 },
      { ...choir.segments[1], lyricText: "Recall these three words." },
      { ...choir.segments[2], lyricText: "Three words, followed by another line.", startMs: 1600 },
    ];
    const { items } = buildRecallQueue([{ id: "one", name: "Current", isRetired: false, songs: [choir] }], new Map(), "lyrics", NOW);
    expect(items[1].context).toEqual({ before: "A helpful lead-in.", after: "followed by another line." });
  });

  it("prioritizes lower mastery when melody due dates tie and projects whole-song contour notes", () => {
    const songs = [
      { ...song("Alpha", 1), audioUrl: "https://example.com/alpha.mp3", masteryPercent: 80 },
      { ...song("Beta", 1), pitchContourNotes: [{ id: "note", absoluteMs: 500, durationMs: 700, lane: 0.5 }], masteryPercent: 40 },
    ];
    const { items } = buildRecallQueue([{ id: "one", name: "Current", isRetired: false, songs }], new Map(), "melody", NOW);
    expect(items.map((item) => item.song.id)).toEqual(["Beta", "Alpha"]);
    expect(items[0].segment.pitchContourNotes).toEqual([{ id: "note", timeOffsetMs: 500, durationMs: 500, lane: 0.5 }]);
  });
});

it("spaces successful recalls farther apart and resets the streak after a miss or shaky recall", () => {
  const first = scheduleRecall("clean", undefined, NOW);
  expect(first).toEqual({ dueAt: NOW + DAY, cleanStreak: 1 });
  const second = scheduleRecall("clean", first, first.dueAt);
  expect(second).toEqual({ dueAt: NOW + 4 * DAY, cleanStreak: 2 });
  expect(scheduleRecall("missed", second, NOW)).toEqual({ dueAt: NOW + 10 * MINUTE, cleanStreak: 0 });
  expect(scheduleRecall("shaky", second, NOW)).toEqual({ dueAt: NOW + 360 * MINUTE, cleanStreak: 0 });
});

it("progressively reveals lyric letters while preserving punctuation and lines", () => {
  const lyrics = "Come and behold Him,\njoy to the world!";
  expect(revealLyricsAtLevel(lyrics, 0)).toBe("•••• ••• •••••• •••,\n••• •• ••• •••••!");
  expect(revealLyricsAtLevel(lyrics, 1)).toBe("C••• a•• b••••• H••,\nj•• t• t•• w••••!");
  expect(revealLyricsAtLevel(lyrics, 50)).toBe("Co•• an• beh••• Hi•,\njo• t• th• wor••!");
  expect(revealLyricsAtLevel(lyrics, 100)).toBe(lyrics);
  expect(revealLyricsAtLevel("S-A-T-B", 1)).toBe("S-A-T-B");
});
