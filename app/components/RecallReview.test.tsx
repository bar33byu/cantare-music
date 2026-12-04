import { Blob as NodeBlob } from "node:buffer";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { privateDataHeaders } from "../lib/clientCacheScope";
import { readRecallHistory, recordRecall } from "../lib/recallReview";
import { RecallReview } from "./RecallReview";

const players = vi.hoisted(() => new Map<string, {
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  seek: ReturnType<typeof vi.fn>;
  isPlaying: boolean;
  currentMs: number;
  onPlaybackStarted?: (timeMs: number) => void;
  onPlaybackInterrupted?: (reason: "pause" | "buffering" | "blocked" | "error") => void;
  onRangeEnd?: () => void;
}>());

vi.mock("../hooks/useAudioPlayer", () => ({
  useAudioPlayer: (url: string, _factory: undefined, options: object) => {
    const previous = players.get(url);
    const controls = {
      play: previous?.play ?? vi.fn(),
      pause: previous?.pause ?? vi.fn(),
      seek: previous?.seek ?? vi.fn(),
      isPlaying: previous?.isPlaying ?? false,
      currentMs: previous?.currentMs ?? 0,
      ...options,
    };
    players.set(url, controls);
    return Object.assign(controls, { getCurrentMs: () => controls.currentMs });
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

it("applies the timing offset to the MIDI trace, solo playhead, and mixed replay", async () => {
  mockRecording();
  vi.stubGlobal("Blob", NodeBlob);
  const sampleRate = 12_000;
  const samples = Float32Array.from({ length: sampleRate * 6 }, (_, index) =>
    index < sampleRate * 3 ? 0 : 0.1 * Math.sin(2 * Math.PI * 440 * index / sampleRate)
  );
  vi.stubGlobal("OfflineAudioContext", class {
    async decodeAudioData() {
      return { sampleRate, numberOfChannels: 1, length: samples.length, getChannelData: () => samples };
    }
  });
  const current = playlist("current", "Current");
  const partUrl = "https://audio.example/part.mp3";
  Object.assign(current.songs[0], { audioUrl: partUrl, hasMidiContour: true });
  const keys = { "current-section": {
    segmentId: "current-section",
    notes: [{
      segmentId: "current-section", sourceWholeSongNoteIndex: 1, segmentLocalStartTimeSeconds: 0,
      midiPitch: 68, pitchName: "G♯4", effectiveDurationSeconds: 2,
    }],
  } };
  const request = vi.fn(async (url: string) => scoped(url === "/api/playlists" ? { playlists: [current] }
    : url.endsWith("/midi") ? { segmentAnswerKeys: keys } : current));
  const { container } = render(<RecallReview userId="alice" request={request} />);
  click("Start melody review");
  await screen.findByRole("heading", { name: "Current song" });
  await act(async () => click("Record with part"));
  const attempt = players.get(partUrl);
  act(() => attempt?.onPlaybackStarted?.(2000));
  await act(async () => attempt?.onRangeEnd?.());

  const trace = await screen.findByTestId("review-take-pitch-trace");
  click("Hear my take");
  const voice = container.querySelector("audio")!;
  voice.currentTime = 4;
  fireEvent.timeUpdate(voice);
  expect(Number(screen.getByTestId("review-take-pitch-playhead").getAttribute("x1"))).toBeCloseTo(200);
  const offset = screen.getByRole("slider", { name: "Timing offset" });
  fireEvent.change(offset, { target: { value: "-150" } });
  expect(offset).toHaveAttribute("aria-valuetext", "150 ms earlier");
  expect(trace.parentElement).toHaveAttribute("transform", "translate(-30 0)");
  expect(Number(screen.getByTestId("review-take-pitch-playhead").getAttribute("x1"))).toBeCloseTo(170);
  expect(localStorage.getItem("cantare:review-take-offset-ms")).toBe("-150");
  click("Compare take with part");
  const part = players.get(partUrl)!;
  expect(part.play).toHaveBeenLastCalledWith(1850, 8000);
  act(() => part.onPlaybackStarted?.(1950));
  expect(voice.currentTime).toBeCloseTo(0.1);
  part.isPlaying = true;
  part.currentMs = 2100;
  fireEvent.change(offset, { target: { value: "-200" } });
  expect(voice.currentTime).toBeCloseTo(0.3);
  click("Reset timing");
  expect(offset).toHaveValue("0");
  expect(trace.parentElement).toHaveAttribute("transform", "translate(0 0)");
  expect(screen.getByRole("button", { name: "From memory" })).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(3);
});

it.each(["blend", "part"])("sings and records with the %s, then compares from the same position", async (accompaniment) => {
  const { track, getUserMedia, recordStart, revokeUrl, playVoice } = mockRecording();
  const current = playlist("current", "Current");
  current.songs[0].audioUrl = "https://audio.example/part.mp3";
  if (accompaniment === "blend") current.songs[0].alternateAudioUrl = "https://audio.example/blend.mp3";
  const accompanimentUrl = current.songs[0].alternateAudioUrl || current.songs[0].audioUrl;
  const request = vi.fn(async (url: string) => scoped(url === "/api/playlists" ? { playlists: [current] } : current));
  const { container } = render(<RecallReview userId="alice" request={request} />);
  click("Start melody review");
  await screen.findByRole("heading", { name: "Current song" });
  click("Sing with " + accompaniment);
  expect(players.get(accompanimentUrl)?.play).toHaveBeenCalledWith(2000, 8000);
  click("Stop attempt");
  expect(getUserMedia).not.toHaveBeenCalled();
  await act(async () => click("Record with " + accompaniment));
  expect(getUserMedia).toHaveBeenCalledWith({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  expect(recordStart).not.toHaveBeenCalled();

  const attempt = players.get(accompanimentUrl);
  expect(attempt?.play).toHaveBeenCalledTimes(2);
  act(() => attempt?.onPlaybackStarted?.(2050));
  expect(recordStart).toHaveBeenCalledOnce();
  await act(async () => attempt?.onRangeEnd?.());
  expect(track.stop).toHaveBeenCalledOnce();
  await screen.findByRole("button", { name: "Hear my take" });
  await screen.findByText("No contour available for this section.");
  click("Hear my take");
  expect(playVoice).toHaveBeenCalledOnce();
  click("Compare take with part");
  const part = players.get(current.songs[0].audioUrl);
  expect(part?.play).toHaveBeenCalledWith(2050, 8000);
  expect(playVoice).toHaveBeenCalledTimes(2);
  const voice = container.querySelector("audio");
  expect(voice?.muted).toBe(true);
  act(() => part?.onPlaybackStarted?.(2150));
  expect(voice?.muted).toBe(false);
  expect(voice?.currentTime).toBeCloseTo(0.1);

  click("Back to Review");
  expect(revokeUrl).toHaveBeenCalledWith("blob:review-take");
  expect(request).toHaveBeenCalledTimes(2);
});

it("reuses microphone permission if the browser needs a second gesture to start playback", async () => {
  const { track, getUserMedia, recordStart } = mockRecording();
  const current = playlist("current", "Current");
  const blendUrl = "https://audio.example/blend.mp3";
  current.songs[0].alternateAudioUrl = blendUrl;
  const request = vi.fn(async (url: string) => scoped(url === "/api/playlists" ? { playlists: [current] } : current));
  render(<RecallReview userId="alice" request={request} />);
  click("Start melody review");
  await screen.findByRole("heading", { name: "Current song" });

  await act(async () => click("Record with blend"));
  act(() => players.get(blendUrl)?.onPlaybackInterrupted?.("blocked"));
  expect(track.stop).not.toHaveBeenCalled();
  click("Start recording");
  act(() => players.get(blendUrl)?.onPlaybackStarted?.(2000));
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(players.get(blendUrl)?.play).toHaveBeenCalledTimes(2);
  expect(recordStart).toHaveBeenCalledOnce();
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
  click("Record with blend");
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
