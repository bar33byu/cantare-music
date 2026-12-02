import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { privateDataHeaders } from "../lib/clientCacheScope";
import { readRecallHistory, recordRecall } from "../lib/recallReview";
import { RecallReview } from "./RecallReview";

const players = vi.hoisted(() => new Map<string, {
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  onPlaybackStarted?: (timeMs: number) => void;
  onRangeEnd?: () => void;
}>());

vi.mock("../hooks/useAudioPlayer", () => ({
  useAudioPlayer: (url: string, _factory: undefined, options: object) => {
    const previous = players.get(url);
    const controls = { play: previous?.play ?? vi.fn(), pause: previous?.pause ?? vi.fn(), ...options };
    players.set(url, controls);
    return { ...controls, isPlaying: false, currentMs: 0 };
  },
}));

function playlist(id: string, name: string) {
  return {
    id,
    name,
    isRetired: false,
    songs: [{
      id,
      title: name + " song",
      audioUrl: "",
      alternateAudioUrl: "",
      hasMidiContour: false,
      segments: [{ id: id + "-section", order: 0, label: "1", lyricText: "Try to remember this whole line", startMs: 5000, endMs: 8000 }],
    }],
  };
}

function scoped(data: unknown, user = "alice") {
  return Response.json(data, { headers: privateDataHeaders(user) });
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(() => {
  localStorage.clear();
  players.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows neighboring lyrics, reveals only the target and saves grades for the current account", async () => {
  const first = playlist("first", "First");
  const second = playlist("second", "Second");
  first.songs[0].segments.push(
    { id: "before", order: -1, label: "Before", lyricText: "This is the lead-in", startMs: 0, endMs: 5000 },
    { id: "after", order: 1, label: "After", lyricText: "Here is what follows", startMs: 8000, endMs: 9000 },
  );
  recordRecall("alice", "before:lyrics", "clean");
  recordRecall("alice", "after:lyrics", "clean");
  const archived = { id: "old", isRetired: true };
  const request = vi.fn(async (url: string) => scoped(
    url === "/api/playlists" ? { playlists: [first, second, archived] } : url.endsWith("first") ? first : second
  ));
  render(<RecallReview userId="alice" request={request} />);

  expect(request).not.toHaveBeenCalled();
  click("Start lyric review");
  await screen.findByRole("heading", { name: "First song" });
  expect(request).not.toHaveBeenCalledWith("/api/playlists/old", expect.anything());
  expect(screen.getByText("This is the lead-in")).toBeInTheDocument();
  expect(screen.getByText("Here is what follows")).toBeInTheDocument();
  expect(screen.getByText("••• •• •••••••• •••• ••••• ••••")).toBeInTheDocument();
  expect(screen.queryByText("Try to remember this whole line")).not.toBeInTheDocument();

  const slider = screen.getByRole("slider", { name: "Reveal lyrics" });
  fireEvent.change(slider, { target: { value: "1" } });
  expect(screen.getByText("T•• t• r••••••• t••• w•••• l•••")).toBeInTheDocument();
  fireEvent.change(slider, { target: { value: "100" } });
  expect(screen.getByText("Try to remember this whole line")).toBeInTheDocument();
  click("From memory");

  expect(screen.getByRole("heading", { name: "Second song" })).toBeInTheDocument();
  expect(screen.getByRole("slider")).toHaveValue("0");
  click("Skip section");
  expect(screen.getByText("Session complete. 1 review saved.")).toBeInTheDocument();
  expect(readRecallHistory("alice").has("first-section:lyrics")).toBe(true);
  expect(readRecallHistory("bob").size).toBe(0);

  click("Review more");
  expect(await screen.findByRole("heading", { name: "Second song" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "First song" })).not.toBeInTheDocument();
});

it("uses the blend for a melody attempt and the part and aligned MIDI contour only for the answer", async () => {
  const current = playlist("current", "Current");
  Object.assign(current.songs[0], {
    audioUrl: "https://audio.example/part.mp3",
    alternateAudioUrl: "https://audio.example/blend.mp3",
    hasMidiContour: true,
  });
  const keys = { "current-section": {
    segmentId: "current-section",
    notes: [{ segmentId: "current-section", sourceWholeSongNoteIndex: 1, segmentLocalStartTimeSeconds: 0.5, midiPitch: 61, effectiveDurationSeconds: 0.2 }],
  } };
  const request = vi.fn(async (url: string) => scoped(url === "/api/playlists" ? { playlists: [current] }
    : url.endsWith("/midi") ? { segmentAnswerKeys: keys } : current));
  render(<RecallReview userId="alice" request={request} />);
  click("Start melody review");
  await screen.findByRole("heading", { name: "Current song" });
  expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Hear my part" })).not.toBeInTheDocument();
  click("Sing with blend");
  expect(players.get("https://audio.example/blend.mp3")?.play).toHaveBeenCalledWith(2000, 8000);
  expect(request).not.toHaveBeenCalledWith("/api/songs/current/midi", expect.anything());

  click("Reveal answer");
  expect(await screen.findByRole("img", { name: "Reference melodic contour" })).toBeInTheDocument();
  click("Hear my part");
  expect(players.get("https://audio.example/part.mp3")?.play).toHaveBeenCalledWith(2000, 8000);
  click("Shaky");
  expect(readRecallHistory("alice").has("current-section:melody")).toBe(true);
  expect(readRecallHistory("alice").has("current-section:lyrics")).toBe(false);
});

function mockRecording() {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia } }));
  const recordStart = vi.fn();
  class Recorder {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = "recording";
      recordStart();
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["take"]) });
      this.onstop?.();
    }
  }
  const createUrl = vi.fn(() => "blob:review-take");
  const revokeUrl = vi.fn();
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createUrl;
    static revokeObjectURL = revokeUrl;
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const playVoice = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  return { track, getUserMedia, recordStart, revokeUrl, playVoice };
}

it("records only when the blend starts, compares from the same position, and discards the take on exit", async () => {
  const { track, getUserMedia, recordStart, revokeUrl, playVoice } = mockRecording();
  const current = playlist("current", "Current");
  current.songs[0].audioUrl = "https://audio.example/part.mp3";
  current.songs[0].alternateAudioUrl = "https://audio.example/blend.mp3";
  const request = vi.fn(async (url: string) => scoped(url === "/api/playlists" ? { playlists: [current] } : current));
  const { container } = render(<RecallReview userId="alice" request={request} />);
  click("Start melody review");
  await screen.findByRole("heading", { name: "Current song" });
  expect(getUserMedia).not.toHaveBeenCalled();
  click("Enable microphone");
  await screen.findByRole("button", { name: "Record with blend" });
  click("Record with blend");
  expect(recordStart).not.toHaveBeenCalled();

  const blend = players.get(current.songs[0].alternateAudioUrl);
  act(() => blend?.onPlaybackStarted?.(2050));
  expect(recordStart).toHaveBeenCalledOnce();
  act(() => blend?.onRangeEnd?.());
  expect(track.stop).toHaveBeenCalledOnce();
  click("Reveal answer");
  await screen.findByText("No contour available for this section.");
  click("Compare take with part");
  const part = players.get(current.songs[0].audioUrl);
  expect(part?.play).toHaveBeenCalledWith(2050, 8000);
  expect(playVoice).toHaveBeenCalledOnce();
  const voice = container.querySelector("audio");
  expect(voice?.muted).toBe(true);
  act(() => part?.onPlaybackStarted?.(2150));
  expect(voice?.muted).toBe(false);
  expect(voice?.currentTime).toBeCloseTo(0.1);

  click("Back to Review");
  expect(revokeUrl).toHaveBeenCalledWith("blob:review-take");
  expect(request).toHaveBeenCalledTimes(2);
});

it("releases the mic if the user leaves before the permission request resolves", async () => {
  const { track, getUserMedia, recordStart } = mockRecording();
  let grant!: () => void;
  getUserMedia.mockImplementationOnce(() => new Promise((resolve) => {
    grant = () => resolve({ getTracks: () => [track] });
  }));
  const current = playlist("current", "Current");
  current.songs[0].alternateAudioUrl = "https://audio.example/blend.mp3";
  const request = vi.fn(async (url: string) => scoped(url === "/api/playlists" ? { playlists: [current] } : current));
  render(<RecallReview userId="alice" request={request} />);
  click("Start melody review");
  await screen.findByRole("heading", { name: "Current song" });
  click("Enable microphone");
  click("Back to Review");
  await act(async () => grant());
  expect(track.stop).toHaveBeenCalledOnce();
  expect(recordStart).not.toHaveBeenCalled();
});

it("rejects a playlist response scoped to a different account", async () => {
  const request = vi.fn(async () => scoped({ playlists: [playlist("private", "Private")] }, "bob"));
  render(<RecallReview userId="alice" request={request} />);
  click("Start lyric review");
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load");
  expect(request).toHaveBeenCalledTimes(1);
});
