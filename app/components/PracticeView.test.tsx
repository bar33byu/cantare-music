import React from "react";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, vi } from "vitest";
import PracticeView from "./PracticeView";
import { Song, MemoryRating } from "../types/index";
import { SessionState } from "../lib/sessionReducer";
import { getGuestSongRatings } from "../lib/guestProgress";

const mockPlay = vi.fn();
const mockPause = vi.fn();
const mockSeek = vi.fn();
const mockSetPlaybackEndMs = vi.fn();
const mockUseAudioPlayer = vi.fn();
const mockFetch = vi.fn();

function makeFetchResponse(payload: unknown, ok = true, status = ok ? 200 : 500) {
  return {
    ok,
    status,
    json: async () => payload,
  };
}

function expectTapSessionStarted(songId: string) {
  const call = mockFetch.mock.calls.find(([url, init]) => {
    if (url !== `/api/songs/${songId}/tap-sessions` || init?.method !== "POST") {
      return false;
    }
    const body = JSON.parse(String(init.body ?? "{}"));
    return body.audioVersion === "straight" && body.mode === "practice";
  });
  expect(call).toBeTruthy();
}

global.fetch = mockFetch;

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: undefined,
  });
});

vi.mock("./SegmentCard", () => ({
  default: ({
    segment,
    onRate,
    currentRating,
    lyricVisibilityMode,
    lyricSize,
    showContourMap,
    contourHeatMap,
    showRatingControls,
  }: {
    segment: { id: string; label: string };
    onRate: (r: MemoryRating) => void;
    currentRating?: MemoryRating;
    lyricVisibilityMode?: "full" | "hint" | "hidden";
    lyricSize?: "default" | "large";
    showContourMap?: boolean;
    contourHeatMap?: Record<string, unknown>;
    showRatingControls?: boolean;
  }) => (
    <div
      data-testid="mock-segment-card"
      data-segment-id={segment.id}
      data-lyric-mode={lyricVisibilityMode}
      data-lyric-size={lyricSize}
      data-show-contour-map={showContourMap ? "true" : "false"}
      data-contour-heat-count={Object.keys(contourHeatMap ?? {}).length}
      data-show-rating-controls={showRatingControls ? "true" : "false"}
      data-contour-heat-miss-total={Object.values(contourHeatMap ?? {}).reduce<number>((total, value) => {
        const missCount = typeof value === "object" && value && "missCount" in value
          ? Number((value as { missCount?: number }).missCount ?? 0)
          : 0;
        return total + missCount;
      }, 0)}
    >
      <span>{segment.label}</span>
      <span data-testid="mock-current-rating">{currentRating ?? "none"}</span>
      <button data-testid="rate-btn" onClick={() => onRate(4 as MemoryRating)}>Rate 4</button>
      <button data-testid="rate-1-btn" onClick={() => onRate(1 as MemoryRating)}>Rate 1</button>
    </div>
  ),
}));

vi.mock("./KnowledgeBar", () => ({
  default: ({ percent, label }: { percent: number; label?: string }) => (
    <div data-testid="mock-knowledge-bar" data-percent={percent}>{label}</div>
  ),
}));

vi.mock("../hooks/useAudioPlayer", () => ({
  useAudioPlayer: (...args: unknown[]) => mockUseAudioPlayer(...args),
}));

vi.mock("./AudioPlayer", () => ({
  AudioPlayer: ({ audioUrl, currentMs, durationMs, segmentStartMs, segmentEndMs, onPlayPause, onSkipBack, onSkipForward, onSeekSong, isLooping, onToggleLoop, lyricModeLabel, onToggleLyricMode }: { audioUrl: string; currentMs: number; durationMs: number; segmentStartMs: number; segmentEndMs: number; onPlayPause: () => void; onSkipBack: () => void; onSkipForward: () => void; onSeekSong: (ms: number) => void; isLooping?: boolean; onToggleLoop?: () => void; lyricModeLabel?: string; onToggleLyricMode?: () => void; }) => (
    <div
      data-testid="mock-audio-player"
      data-audio-url={audioUrl}
      data-current-ms={currentMs}
      data-duration-ms={durationMs}
      data-start-ms={segmentStartMs}
      data-end-ms={segmentEndMs}
    >
      <button data-testid="mock-play-toggle" onClick={onPlayPause}>toggle</button>
      <button data-testid="mock-skip-back" onClick={onSkipBack}>skip back</button>
      <button data-testid="mock-skip-forward" onClick={onSkipForward}>skip forward</button>
      <button data-testid="mock-loop-toggle" data-looping={isLooping} onClick={onToggleLoop}>loop</button>
      <button data-testid="lyric-visibility-toggle" onClick={onToggleLyricMode}>Lyrics: {lyricModeLabel}</button>
      <button data-testid="mock-seek-song" onClick={() => onSeekSong(6000)}>seek song</button>
    </div>
  ),
}));

const makeSong = (numSegments = 3): Song => ({
  id: "song-1",
  title: "Amazing Grace",
  artist: "John Newton",
  audioUrl: "https://cdn.example.com/audio/song-1/audio.mp3",
  pitchContourNotes: [
    { id: "key-1", absoluteMs: 0, durationMs: 100, lane: 0.25 },
    { id: "key-2", absoluteMs: 100, durationMs: 100, lane: 0.75 },
  ],
  segments: Array.from({ length: numSegments }, (_, i) => ({
    id: `seg-${i}`,
    songId: "song-1",
    order: i,
    label: `Verse ${i + 1}`,
    lyricText: `Lyrics for verse ${i + 1}`,
    startMs: i * 4000,
    endMs: (i + 1) * 4000,
  })),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

const makeSession = (song: Song): SessionState => ({
  id: "session-1",
  songId: song.id,
  currentSegmentIndex: 0,
  isLocked: false,
  ratings: [],
  startedAt: new Date().toISOString(),
  completedAt: undefined,
  currentSongId: song.id,
});

const makeMidiSegmentAnswerKeysResponse = () => ({
  segmentAnswerKeys: {
    "seg-0": {
      segmentId: "seg-0",
      midiSourceId: "midi-source-1",
      alignmentId: "alignment-1",
      taps: [
        { id: "midi-seg-0-1", timeOffsetMs: 0, direction: "same" },
        { id: "midi-seg-0-2", timeOffsetMs: 100, direction: "up" },
      ],
      notes: [
        {
          sourceWholeSongNoteIndex: 1,
          segmentId: "seg-0",
          segmentLocalStartTimeSeconds: 0,
          midiPitch: 60,
          pitchName: "C4",
          movementFromPrevious: "start",
          midiDurationSeconds: 0.1,
          effectiveDurationSeconds: 0.1,
        },
        {
          sourceWholeSongNoteIndex: 2,
          segmentId: "seg-0",
          segmentLocalStartTimeSeconds: 0.1,
          midiPitch: 64,
          pitchName: "E4",
          movementFromPrevious: "up",
          midiDurationSeconds: 0.1,
          effectiveDurationSeconds: 0.1,
        },
      ],
    },
  },
});

const mockPracticeFetchWithMidiAnswerKey = () => {
  mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/ratings") && (!init || init.method === undefined)) {
      return makeFetchResponse({ ratings: [] });
    }
    if (url.endsWith("/midi") && (!init || init.method === undefined)) {
      return makeFetchResponse(makeMidiSegmentAnswerKeysResponse());
    }
    if (url.endsWith("/tap-heatmap") && (!init || init.method === undefined)) {
      return makeFetchResponse({ heatMapBySegment: {} });
    }
    if (url.endsWith("/tap-sessions") && init?.method === "POST") {
      return makeFetchResponse({ session: { id: "tap-session-1" } });
    }
    if (url.includes("/tap-sessions/") && init?.method === "POST") {
      return makeFetchResponse({});
    }
    if (url.endsWith("/practice") && init?.method === "POST") {
      return makeFetchResponse({});
    }
    if (url.endsWith("/ratings") && init?.method === "POST") {
      return makeFetchResponse({});
    }
    return makeFetchResponse({});
  });
};

describe("PracticeView", () => {
  const renderAndWaitForRatings = async (
    song: Song,
    session: SessionState = makeSession(song),
    segmentPrerollMs = 500
  ) => {
    const view = render(<PracticeView song={song} initialSession={session} segmentPrerollMs={segmentPrerollMs} />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });
    mockPlay.mockClear();
    mockPause.mockClear();
    mockSeek.mockClear();
    mockSetPlaybackEndMs.mockClear();
    return view;
  };

  const runTapPracticeCountIn = async (start: () => void) => {
    vi.useFakeTimers();
    start();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    vi.useRealTimers();
  };

  const beginTapPracticeAttempt = async () => runTapPracticeCountIn(
    () => fireEvent.click(screen.getByTestId("mock-play-toggle"))
  );

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem("practice-control-explainer:part", "seen");
    window.localStorage.setItem("practice-control-explainer:blend", "seen");
    window.localStorage.setItem("practice-control-explainer:contour", "seen");
    window.localStorage.setItem("practice-control-explainer:tap", "seen");
    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/ratings") && (!init || init.method === undefined)) {
        return makeFetchResponse({ ratings: [] });
      }
      if (url.endsWith("/midi") && (!init || init.method === undefined)) {
        return makeFetchResponse({ segmentAnswerKeys: {} });
      }
      if (url.endsWith("/tap-sessions") && init?.method === "POST") {
        return makeFetchResponse({ session: { id: "tap-session-1" } });
      }
      if (url.includes("/tap-sessions/") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      if (url.endsWith("/practice") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      if (url.endsWith("/ratings") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      return makeFetchResponse({});
    });
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });
  });

  it("keeps one song practice session across segment changes and pauses", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 1000,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);
    const song = makeSong(2);
    const view = render(
      <PracticeView
        song={song}
        initialSession={makeSession(song)}
        practiceTimeTrackingEnabled
        practiceTimeSource="playlist-auto"
      />
    );

    await waitFor(() => {
      const starts = mockFetch.mock.calls.filter(([url, init]) => url === "/api/song-practice-sessions" && init?.method === "POST");
      expect(starts).toHaveLength(1);
    });

    fireEvent.click(screen.getByTestId("practice-next-segment"));
    await waitFor(() => {
      expect(mockFetch.mock.calls.some(([url, init]) => String(url).startsWith("/api/song-practice-sessions/") && init?.method === "PATCH")).toBe(true);
    });

    playbackState.isPlaying = false;
    view.rerender(
      <PracticeView song={song} initialSession={makeSession(song)} practiceTimeTrackingEnabled practiceTimeSource="playlist-auto" />
    );
    playbackState.isPlaying = true;
    view.rerender(
      <PracticeView song={song} initialSession={makeSession(song)} practiceTimeTrackingEnabled practiceTimeSource="playlist-auto" />
    );

    await waitFor(() => {
      const starts = mockFetch.mock.calls.filter(([url, init]) => url === "/api/song-practice-sessions" && init?.method === "POST");
      expect(starts).toHaveLength(1);
    });
  });

  it("replaces the active session when the song prop changes without remounting", async () => {
    const firstSong = makeSong(2);
    const secondSong: Song = {
      ...makeSong(2),
      id: "song-2",
      title: "Be Thou My Vision",
      artist: "Traditional",
      audioUrl: "https://cdn.example.com/audio/song-2/audio.mp3",
      segments: [
        {
          id: "song-2-seg-1",
          songId: "song-2",
          order: 0,
          label: "Bridge 1",
          lyricText: "Bridge line 1",
          startMs: 0,
          endMs: 4000,
        },
        {
          id: "song-2-seg-2",
          songId: "song-2",
          order: 1,
          label: "Bridge 2",
          lyricText: "Bridge line 2",
          startMs: 4000,
          endMs: 8000,
        },
      ],
    };
    const firstSession = makeSession(firstSong);
    const secondSession = {
      ...makeSession(secondSong),
      id: "session-2",
      currentSegmentIndex: 1,
    };

    const view = render(<PracticeView song={firstSong} initialSession={firstSession} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith("/api/songs/song-1/ratings");
    });

    fireEvent.click(screen.getByTestId("rate-btn"));
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("4");

    view.rerender(<PracticeView song={secondSong} initialSession={secondSession} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith("/api/songs/song-2/ratings");
      expect(screen.getByText("Bridge 2")).toBeInTheDocument();
      expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("none");
    });
  });

  it("renders full-screen layout regions", async () => {
    const song = makeSong();
    await renderAndWaitForRatings(song);
    expect(screen.getByTestId("practice-layout")).toBeInTheDocument();
    expect(screen.getByTestId("practice-top-bar")).toBeInTheDocument();
    expect(screen.getByTestId("practice-main")).toBeInTheDocument();
    expect(screen.getByTestId("practice-transport")).toBeInTheDocument();
    expect(screen.getByTestId("practice-scroll-region").className).toContain("overflow-y-auto");
    expect(screen.getByTestId("practice-main").className).toContain("min-h-0");
    expect(screen.getByTestId("practice-shell").className).toContain("flex-1");
    expect(screen.getByTestId("practice-transport").className).not.toContain("fixed");
    expect(screen.getByTestId("practice-transport").className).toContain("shrink-0");
    expect(screen.getByTestId("practice-main")).toHaveStyle({ paddingBottom: "0.5rem" });
  });

  it("keeps embedded practice transports fixed while standalone practice stays in flow", async () => {
    const song = makeSong();
    render(<PracticeView song={song} initialSession={makeSession(song)} embedded reducedControls />);

    await waitFor(() => {
      expect(screen.getByTestId("practice-transport").className).toContain("fixed");
    });

    expect(screen.getByTestId("practice-main")).toHaveStyle({
      paddingBottom: "calc(3.75rem + env(safe-area-inset-bottom))",
    });
  });

  it("shows audio download progress while Hands Free is buffering", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: false,
      isBuffering: true,
      loadProgress: 42,
      currentMs: 0,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });
    const song = makeSong();

    render(
      <PracticeView
        song={song}
        initialSession={makeSession(song)}
        handsFreeViewport
        autoPlayToken={1}
      />
    );

    const loadingStatus = await screen.findByTestId("hands-free-audio-loading");
    expect(loadingStatus).toHaveTextContent("Preparing audio");
    expect(loadingStatus).toHaveTextContent("42%");
    expect(screen.getByTestId("hands-free-audio-loading-progress")).toHaveAttribute("aria-valuenow", "42");
  });

  it("routes native Hands Free play and pause through the active segment controls", async () => {
    const handlers = new Map<string, MediaSessionActionHandler | null>();
    const original = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: {
        setActionHandler(action: string, handler: MediaSessionActionHandler | null) {
          handlers.set(action, handler);
        },
      },
    });
    try {
      const playbackState = {
        isPlaying: true,
        isReady: true,
        currentMs: 1700,
        durationMs: 12000,
        playbackError: null,
        debugInfo: {},
        play: mockPlay,
        pause: mockPause,
        seek: mockSeek,
        setPlaybackEndMs: mockSetPlaybackEndMs,
      };
      mockUseAudioPlayer.mockImplementation(() => playbackState);
      const song = makeSong();
      const session = makeSession(song);
      const view = render(
        <PracticeView song={song} initialSession={session} handsFreeViewport playScope="segment" />
      );
      await waitFor(() => expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument());
      act(() => handlers.get("pause")?.({ action: "pause" }));
      expect(mockPause).toHaveBeenCalledTimes(1);

      playbackState.isPlaying = false;
      view.rerender(<PracticeView song={song} initialSession={session} handsFreeViewport playScope="segment" />);
      act(() => handlers.get("play")?.({ action: "play" }));
      expect(mockPlay).toHaveBeenCalledWith(1700, song.segments[0].endMs);
      view.unmount();
      expect(handlers.get("play")).toBeNull();
      expect(handlers.get("pause")).toBeNull();
    } finally {
      if (original) Object.defineProperty(navigator, "mediaSession", original);
      else Reflect.deleteProperty(navigator, "mediaSession");
    }
  });

  it("switches to the compact two-column practice shell on short landscape screens", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 844 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 390 });

    const song = makeSong();
    await renderAndWaitForRatings(song);

    await waitFor(() => {
      expect(screen.getByTestId("practice-shell")).toHaveAttribute("data-compact-layout", "true");
    });

    expect(screen.getByTestId("practice-transport").className).not.toContain("fixed");
    expect(screen.getByTestId("practice-transport").className).toContain("rounded-2xl");
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-rating-controls", "false");

    const landscapeRatings = screen.getByTestId("practice-landscape-rating-controls");
    expect(screen.getByTestId("practice-transport")).toContainElement(landscapeRatings);
    fireEvent.click(within(landscapeRatings).getByTestId("rating-button-4"));
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("4");
  });

  it("uses the compact landscape shell with reduced controls", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 844 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 390 });

    const song = makeSong();
    render(<PracticeView song={song} initialSession={makeSession(song)} reducedControls />);

    await waitFor(() => {
      expect(screen.getByTestId("practice-shell")).toHaveAttribute("data-compact-layout", "true");
    });

    expect(screen.queryByTestId("practice-top-bar")).not.toBeInTheDocument();
    expect(screen.getByTestId("practice-transport").className).not.toContain("fixed");
    expect(screen.getByTestId("practice-transport").className).toContain("rounded-2xl");
  });

  it("allows the contour map to be toggled with reduced controls", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const song = { ...makeSong(1), pitchContourNotes: [] };
    render(<PracticeView song={song} initialSession={makeSession(song)} reducedControls />);

    await waitFor(() => {
      expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("practice-top-bar")).not.toBeInTheDocument();
    expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("practice-card-contour-toggle").closest("header")).toBe(screen.getByTestId("practice-header"));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "false");

    fireEvent.click(screen.getByTestId("practice-card-contour-toggle"));

    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "true");
  });

  it("supports contour, playlist, and next-song keyboard shortcuts", async () => {
    mockPracticeFetchWithMidiAnswerKey();
    const onBreadcrumbRootClick = vi.fn();
    const onNextSong = vi.fn();
    const song = { ...makeSong(1), pitchContourNotes: [] };
    render(
      <PracticeView
        song={song}
        initialSession={makeSession(song)}
        onBreadcrumbRootClick={onBreadcrumbRootClick}
        onNextSong={onNextSong}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => {
      expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "true");
    });

    fireEvent.keyDown(window, { key: "y" });
    fireEvent.keyDown(window, { key: "p" });
    expect(onBreadcrumbRootClick).toHaveBeenCalledTimes(1);
    expect(onNextSong).toHaveBeenCalledTimes(1);
  });

  it("forwards the requested lyric size to the segment card", async () => {
    const song = makeSong();
    render(<PracticeView song={song} initialSession={makeSession(song)} lyricSize="large" />);

    await waitFor(() => {
      expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-lyric-size", "large");
    });
  });

  it("uses the large lyric size for regular song practice by default", async () => {
    const song = makeSong();
    render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-lyric-size", "large");
    });
  });

  it("keeps the regular practice card stretchable and the side navigation compact on narrow screens", async () => {
    const song = makeSong();
    await renderAndWaitForRatings(song);

    expect(screen.getByTestId("practice-focus").className).toContain("items-stretch");
    expect(screen.getByTestId("practice-shell").className).toContain("flex-1");
    expect(screen.getByTestId("practice-prev-segment").className).toContain("w-8");
    expect(screen.getByTestId("practice-next-segment").className).toContain("w-8");
    expect(screen.getByTestId("mock-segment-card").parentElement?.className).toContain("flex-1");
  });

  it("loads MIDI contour controls for read-only shared playlist songs using the owner data user", async () => {
    mockPracticeFetchWithMidiAnswerKey();
    const sharedSong = { ...makeSong(), hasMidiContour: true };

    render(
      <PracticeView
        song={sharedSong}
        userId="viewer-user"
        readOnlyDataUserId="owner-user"
        persistProgress={false}
        initialSession={makeSession(sharedSong)}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
      expect(screen.getByTestId("practice-tap-mode-toggle")).toBeInTheDocument();
    });

    const midiCall = mockFetch.mock.calls.find(([url]) => String(url).endsWith("/midi"));
    expect(midiCall).toBeTruthy();
    expect(new Headers(midiCall?.[1]?.headers).get("X-User-ID")).toBe("owner-user");
    expect(mockFetch.mock.calls.some(([url]) => String(url).endsWith("/tap-sessions"))).toBe(false);
  });

  it("loads guest MIDI contour controls through the shared playlist token route", async () => {
    mockPracticeFetchWithMidiAnswerKey();
    const sharedSong = { ...makeSong(), hasMidiContour: true };

    render(
      <PracticeView
        song={sharedSong}
        sharedPlaylistToken="share-token"
        persistProgress={false}
        progressStorage="local"
        initialSession={makeSession(sharedSong)}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
    });

    const midiCall = mockFetch.mock.calls.find(([url]) => String(url).includes("/api/share/playlists/"));
    expect(midiCall?.[0]).toBe("/api/share/playlists/share-token/songs/song-1/midi");
    expect(new Headers(midiCall?.[1]?.headers).get("X-User-ID")).toBeNull();
  });

  it("does not show draft recording tools on the practice screen", async () => {
    const song: Song = {
      ...makeSong(),
      draftRecordings: [
        {
          id: "draft-1",
          songId: "song-1",
          title: null,
          audioKey: "audio/drafts/draft-1.webm",
          audioUrl: "https://cdn.example.com/audio/drafts/draft-1.webm",
          status: "draft",
          createdAt: "2026-05-25T14:30:00.000Z",
        },
      ],
      archivedDraftRecordings: [
        {
          id: "draft-archived",
          songId: "song-1",
          title: "Archived take",
          audioKey: "audio/drafts/draft-archived.webm",
          audioUrl: "https://cdn.example.com/audio/drafts/draft-archived.webm",
          status: "archived",
          createdAt: "2026-05-24T14:30:00.000Z",
          archivedAt: "2026-05-25T15:00:00.000Z",
        },
      ],
    };

    await renderAndWaitForRatings(song);

    expect(screen.queryByTestId("draft-recording-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("draft-recordings")).not.toBeInTheDocument();
    expect(screen.queryByTestId("archived-drafts")).not.toBeInTheDocument();
    expect(screen.queryByTestId("draft-review-screen")).not.toBeInTheDocument();
  });

  it("loads practice data for the selected user", async () => {
    const song = makeSong();
    render(<PracticeView song={song} userId="test-user" initialSession={makeSession(song)} />);

    await waitFor(() => {
      const ratingsCall = mockFetch.mock.calls.find(([url]) => url === `/api/songs/${song.id}/ratings`);
      expect(ratingsCall).toBeTruthy();
      expect(new Headers(ratingsCall?.[1]?.headers).get("X-User-ID")).toBe("test-user");
    });
  });

  it("stores guest ratings locally without calling account rating APIs", async () => {
    const song = makeSong();
    render(
      <PracticeView
        song={song}
        persistProgress={false}
        progressStorage="local"
        initialSession={makeSession(song)}
      />
    );

    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("rate-btn"));

    await waitFor(() => {
      expect(getGuestSongRatings(song.id)).toEqual([
        expect.objectContaining({ segmentId: "seg-0", rating: 4 }),
      ]);
    });
    expect(mockFetch).not.toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    expect(mockFetch).not.toHaveBeenCalledWith(
      `/api/songs/${song.id}/ratings`,
      expect.objectContaining({ method: "POST" })
    );
  });

  it("can default play to the current segment with preroll", async () => {
    const song = makeSong();
    const session = { ...makeSession(song), currentSegmentIndex: 1 };

    render(
      <PracticeView
        song={song}
        initialSession={session}
        segmentPrerollMs={5000}
        defaultLooping
        playScope="segment"
      />
    );

    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    expect(screen.getByTestId("mock-loop-toggle")).toHaveAttribute("data-looping", "true");

    fireEvent.click(screen.getByTestId("mock-play-toggle"));

    expect(mockPlay).toHaveBeenCalledWith(0, 8000);
  });

  it("honors an auto-play token even when mounted with that token already set", async () => {
    const song = makeSong();
    const session = { ...makeSession(song), currentSegmentIndex: 0 };

    render(
      <PracticeView
        song={song}
        initialSession={session}
        playScope="segment"
        autoPlayToken={3}
      />
    );

    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    expect(mockPlay).toHaveBeenCalledWith(0, 4000);
  });

  it("reports the latest playback error when auto-play fails", async () => {
    const song = makeSong();
    const session = { ...makeSession(song), currentSegmentIndex: 0 };
    const onAutoPlayBlocked = vi.fn();
    let playbackError: string | null = null;

    mockUseAudioPlayer.mockImplementation(() => ({
      isPlaying: false,
      isReady: playbackError === null,
      currentMs: 0,
      durationMs: 12000,
      playbackError,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    }));

    const view = render(
      <PracticeView
        song={song}
        initialSession={session}
        playScope="segment"
        autoPlayToken={1}
        onAutoPlayBlocked={onAutoPlayBlocked}
      />
    );

    playbackError = "Unable to load audio (code 4)";
    view.rerender(
      <PracticeView
        song={song}
        initialSession={session}
        playScope="segment"
        autoPlayToken={1}
        onAutoPlayBlocked={onAutoPlayBlocked}
      />
    );

    await waitFor(() => {
      expect(onAutoPlayBlocked).toHaveBeenCalledWith("Unable to load audio (code 4)");
    }, { timeout: 2500 });
  });

  it("starts the next Hands Free segment with a single seek to its pre-roll", async () => {
    const song = makeSong();
    const session = { ...makeSession(song), currentSegmentIndex: 0 };
    const { rerender } = render(
      <PracticeView
        song={song}
        initialSession={session}
        playScope="segment"
        handsFreeViewport
        segmentPrerollMs={3000}
        autoPlayToken={1}
      />
    );

    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });
    expect(mockPlay).toHaveBeenCalledWith(0, 4000);
    mockSeek.mockClear();

    rerender(
      <PracticeView
        song={song}
        initialSession={{ ...session, currentSegmentIndex: 1 }}
        playScope="segment"
        handsFreeViewport
        segmentPrerollMs={3000}
        autoPlayToken={2}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");
      expect(mockPlay).toHaveBeenLastCalledWith(1000, 8000);
    });
    expect(mockSeek).not.toHaveBeenCalled();
  });

  it("does not report segment completion from stale end-position time during token replays", async () => {
    const song = makeSong();
    const session = { ...makeSession(song), currentSegmentIndex: 0 };
    const onSegmentPlaybackComplete = vi.fn();
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 4000,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const { rerender } = render(
      <PracticeView
        song={song}
        initialSession={session}
        playScope="segment"
        autoPlayToken={1}
        onSegmentPlaybackComplete={onSegmentPlaybackComplete}
      />
    );

    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    expect(mockPlay).toHaveBeenCalledWith(0, 4000);
    expect(onSegmentPlaybackComplete).not.toHaveBeenCalled();

    rerender(
      <PracticeView
        song={song}
        initialSession={session}
        playScope="segment"
        autoPlayToken={2}
        onSegmentPlaybackComplete={onSegmentPlaybackComplete}
      />
    );

    await waitFor(() => {
      expect(mockPlay).toHaveBeenCalledTimes(2);
    });
    expect(onSegmentPlaybackComplete).not.toHaveBeenCalled();
  });

  it("renders knowledge bar in the top section", async () => {
    const song = makeSong();
    await renderAndWaitForRatings(song);
    await waitFor(() => {
      const topBar = screen.getByTestId("practice-top-bar");
      expect(within(topBar).getByTestId("mock-knowledge-bar")).toBeInTheDocument();
    });
  });

  it("hides the audio version toggle when no blend audio exists", async () => {
    const song = makeSong();
    await renderAndWaitForRatings(song);

    expect(screen.queryByTestId("practice-audio-version-toggle")).not.toBeInTheDocument();
  });

  it("plays blend audio without showing the switcher when only blend exists", async () => {
    const song: Song = {
      ...makeSong(),
      audioUrl: "",
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };

    await renderAndWaitForRatings(song);

    expect(screen.queryByTestId("practice-audio-version-toggle")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
  });

  it("defaults to blend audio when the preference asks for it", async () => {
    const song: Song = {
      ...makeSong(),
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };

    render(<PracticeView song={song} initialSession={makeSession(song)} preferredAudioVersion="blend" />);

    await waitFor(() => {
      expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
    });
  });

  it("uses blend for recall without changing the saved audio preference", async () => {
    mockPracticeFetchWithMidiAnswerKey();
    const song: Song = {
      ...makeSong(1),
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };
    const onPreferredAudioVersionChange = vi.fn();
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} onPreferredAudioVersionChange={onPreferredAudioVersionChange} />);
    await waitFor(() => expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
    expect(onPreferredAudioVersionChange).not.toHaveBeenCalled();
    view.unmount();
  });

  it("falls back to part audio when blend is preferred but missing", async () => {
    const song = makeSong();

    render(<PracticeView song={song} initialSession={makeSession(song)} preferredAudioVersion="blend" />);

    await waitFor(() => {
      expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.audioUrl);
    });
  });

  it("switches to blend audio and resumes the current playback range", async () => {
    const song: Song = {
      ...makeSong(),
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 5000,
      durationMs: 16000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    await renderAndWaitForRatings(song);

    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.audioUrl);
    fireEvent.click(screen.getByTestId("practice-audio-version-blend"));

    await waitFor(() => {
      expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
    });
    expect(mockSeek).toHaveBeenCalledWith(5000);
    expect(mockPlay).toHaveBeenCalledWith(5000, 16000);
  });

  it("shows first-click Part and Blend introductions before changing audio", async () => {
    window.localStorage.removeItem("practice-control-explainer:part");
    window.localStorage.removeItem("practice-control-explainer:blend");
    const song: Song = {
      ...makeSong(),
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };

    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-audio-version-straight"));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Practice control")).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Practice with your part" })).toBeInTheDocument();
    expect(within(dialog).getByText("Hear your vocal part clearly so you can learn the notes, rhythm, and entrances.")).toBeInTheDocument();
    expect(dialog.firstElementChild).toHaveClass("max-w-md", "rounded-xl", "border-indigo-100", "shadow-xl");

    fireEvent.click(screen.getByTestId("practice-control-explainer-continue"));
    expect(window.localStorage.getItem("practice-control-explainer:part")).toBe("seen");

    fireEvent.click(screen.getByTestId("practice-audio-version-blend"));
    expect(screen.getByRole("heading", { name: "Practice with the full blend" })).toBeInTheDocument();
    expect(screen.getByText("Hear your part within the complete ensemble and practice fitting your voice into the group.")).toBeInTheDocument();
    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.audioUrl);

    fireEvent.click(screen.getByTestId("practice-control-explainer-continue"));

    await waitFor(() => {
      expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
    });
    expect(window.localStorage.getItem("practice-control-explainer:blend")).toBe("seen");
  });

  it("cycles lyric visibility mode between full, hints, and hidden", async () => {
    const song = makeSong();
    await renderAndWaitForRatings(song);

    const toggle = screen.getByTestId("lyric-visibility-toggle");
    expect(toggle).toHaveTextContent("Lyrics: Full");
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-lyric-mode", "full");

    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent("Lyrics: Hints");
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-lyric-mode", "hint");

    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent("Lyrics: Hidden");
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-lyric-mode", "hidden");

    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent("Lyrics: Full");
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-lyric-mode", "full");
  });

  it("cycles lyrics with I and ignores repeats, modifiers, and text fields", async () => {
    await renderAndWaitForRatings(makeSong());
    const card = screen.getByTestId("mock-segment-card");
    fireEvent.keyDown(window, { key: "i", repeat: true });
    fireEvent.keyDown(window, { key: "i", ctrlKey: true });
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "i" });
    input.remove();
    expect(card).toHaveAttribute("data-lyric-mode", "full");
    fireEvent.keyDown(window, { key: "i" });
    expect(card).toHaveAttribute("data-lyric-mode", "hint");
    fireEvent.keyDown(window, { key: "I" });
    expect(card).toHaveAttribute("data-lyric-mode", "hidden");
    fireEvent.keyDown(window, { key: "i" });
    expect(card).toHaveAttribute("data-lyric-mode", "full");
  });

  it("renders breadcrumb in the title position when provided", async () => {
    const song = makeSong();
    const onBreadcrumbRootClick = vi.fn();
    render(
      <PracticeView
        song={song}
        initialSession={makeSession(song)}
        breadcrumbRootLabel="Songs"
        onBreadcrumbRootClick={onBreadcrumbRootClick}
      />
    );

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });
    expect(screen.getByTestId("practice-breadcrumb")).toBeInTheDocument();
    expect(screen.getByTestId("song-title")).toHaveTextContent("Amazing Grace");

    fireEvent.click(screen.getByRole("button", { name: "Songs" }));
    expect(onBreadcrumbRootClick).toHaveBeenCalledTimes(1);
  });

  it("does not autoplay on initial render in React Strict Mode", async () => {
    const song = makeSong();
    render(
      <React.StrictMode>
        <PracticeView song={song} initialSession={makeSession(song)} />
      </React.StrictMode>
    );

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });

    expect(mockPlay).not.toHaveBeenCalled();
  });

  it("does not seek or play on initial render", async () => {
    const song = makeSong();
    render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });

    expect(mockSeek).not.toHaveBeenCalled();
    expect(mockPlay).not.toHaveBeenCalled();
  });

  it("disables previous segment transport action near the start of the first segment", async () => {
    const song = makeSong(3);
    await renderAndWaitForRatings(song);
    expect(screen.getByTestId("practice-prev-segment")).toBeDisabled();
    fireEvent.click(screen.getByTestId("practice-prev-segment"));
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");
  });

  it("enables previous segment transport to restart the first segment after the threshold", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 4200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    expect(screen.getByTestId("practice-prev-segment")).not.toBeDisabled();
    fireEvent.click(screen.getByTestId("practice-prev-segment"));

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");
    expect(mockSeek).toHaveBeenCalledWith(0);
  });

  it("does not advance past last segment via transport next", async () => {
    const song = makeSong(2);
    const session = makeSession(song);
    await renderAndWaitForRatings(song, session);
    fireEvent.click(screen.getByTestId("practice-next-segment"));
    fireEvent.click(screen.getByTestId("practice-next-segment"));
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 2");
  });

  it("clicking transport next advances segment", async () => {
    const song = makeSong(3);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-next-segment"));
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");
  });

  it("clicking transport next before section 1 starts jumps to section 1 start", async () => {
    const song = makeSong(3);
    song.segments = song.segments.map((segment, index) => ({
      ...segment,
      startMs: 1000 + index * 4000,
      endMs: 1000 + (index + 1) * 4000,
    }));

    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");
    expect(mockSeek).toHaveBeenCalledWith(1000);
  });

  it("clicking transport previous goes to prior segment", async () => {
    const song = makeSong(3);
    const session = makeSession(song);
    session.currentSegmentIndex = 1;
    await renderAndWaitForRatings(song, session);
    fireEvent.click(screen.getByTestId("practice-prev-segment"));
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");
  });

  it("clicking transport previous after 3 seconds restarts current segment", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 8200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    const session = makeSession(song);
    session.currentSegmentIndex = 1;
    await renderAndWaitForRatings(song, session);

    fireEvent.click(screen.getByTestId("practice-prev-segment"));

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");
    expect(mockSeek).toHaveBeenCalledWith(4000);
  });

  it("renders audio player in bottom transport section", async () => {
    const song = makeSong(3);
    await renderAndWaitForRatings(song);
    const transport = screen.getByTestId("practice-transport");
    expect(within(transport).getByTestId("mock-audio-player")).toBeInTheDocument();
  });

  it("shows segment navigation arrows and the tap bar in tap practice mode", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    expect(screen.getByTestId("practice-prev-segment")).toBeInTheDocument();
    expect(screen.getByTestId("practice-next-segment")).toBeInTheDocument();
    const tapBar = screen.getByTestId("practice-tap-bar");
    expect(tapBar).toHaveClass("tap-input-surface");
    expect(tapBar).toHaveClass("w-28");
    expect(fireEvent.contextMenu(tapBar)).toBe(false);
    expect(fireEvent.doubleClick(tapBar)).toBe(false);
    expect(fireEvent.mouseDown(tapBar)).toBe(false);
    expect(screen.queryByTestId("practice-tap-graduation")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-overlay-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-self-score")).not.toBeInTheDocument();
    expect(screen.queryByText("Record Key")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-finish-tap-session")).not.toBeInTheDocument();
  });

  it("creates a tap session when tap practice is enabled", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    expect(screen.queryByTestId("practice-open-tap-debug")).not.toBeInTheDocument();
  });

  it("stores the selected audio version on tap practice attempts", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const song: Song = {
      ...makeSong(1),
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-audio-version-blend"));
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    await waitFor(() => {
      const startCall = mockFetch.mock.calls.find(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions` && init?.method === "POST"
      );
      expect(startCall).toBeTruthy();
      const payload = JSON.parse(String((startCall?.[1] as RequestInit | undefined)?.body ?? "{}"));
      expect(payload).toEqual(expect.objectContaining({
        audioVersion: "blend",
        mode: "practice",
        segmentId: "seg-0",
      }));
    });
  });

  it("does not show the contour map toggle for legacy song answer-key notes", async () => {
    const song = makeSong(2);
    await renderAndWaitForRatings(song);

    const segmentCard = screen.getByTestId("mock-segment-card");
    expect(screen.queryByTestId("practice-card-contour-toggle")).not.toBeInTheDocument();
    expect(segmentCard).toHaveAttribute("data-show-contour-map", "false");
  });

  it("shows the contour map toggle for a MIDI song before segment alignment is available", async () => {
    const song = { ...makeSong(1), hasMidiContour: true };
    await renderAndWaitForRatings(song);

    expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
  });

  it("shows the contour map toggle when only a MIDI answer key exists", async () => {
    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/ratings") && (!init || init.method === undefined)) {
        return makeFetchResponse({ ratings: [] });
      }
      if (url.endsWith("/midi") && (!init || init.method === undefined)) {
        return makeFetchResponse({
          segmentAnswerKeys: {
            "seg-0": {
              segmentId: "seg-0",
              midiSourceId: "midi-source-1",
              alignmentId: "alignment-1",
              taps: [
                { id: "midi-seg-0-1", timeOffsetMs: 0, direction: "same" },
                { id: "midi-seg-0-2", timeOffsetMs: 500, direction: "up" },
              ],
              notes: [
                {
                  sourceWholeSongNoteIndex: 1,
                  segmentId: "seg-0",
                  segmentLocalStartTimeSeconds: 0,
                  midiPitch: 60,
                  pitchName: "C4",
                  movementFromPrevious: "start",
                  midiDurationSeconds: 0.4,
                  effectiveDurationSeconds: 0.4,
                },
                {
                  sourceWholeSongNoteIndex: 2,
                  segmentId: "seg-0",
                  segmentLocalStartTimeSeconds: 0.5,
                  midiPitch: 64,
                  pitchName: "E4",
                  movementFromPrevious: "up",
                  midiDurationSeconds: 0.4,
                  effectiveDurationSeconds: 0.4,
                },
              ],
            },
          },
        });
      }
      if (url.endsWith("/tap-sessions") && init?.method === "POST") {
        return makeFetchResponse({ session: { id: "tap-session-1" } });
      }
      if (url.includes("/tap-sessions/") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      if (url.endsWith("/practice") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      if (url.endsWith("/ratings") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      return makeFetchResponse({});
    });

    const song = { ...makeSong(1), pitchContourNotes: [] };
    await renderAndWaitForRatings(song);

    await waitFor(() => {
      expect(screen.getByTestId("practice-card-contour-toggle")).toBeInTheDocument();
    });

    const segmentCard = screen.getByTestId("mock-segment-card");
    expect(segmentCard).toHaveAttribute("data-show-contour-map", "false");

    fireEvent.click(screen.getByTestId("practice-card-contour-toggle"));
    expect(segmentCard).toHaveAttribute("data-show-contour-map", "true");
  });

  it("shows first-click Contour and Tap introductions with MIDI setup guidance", async () => {
    window.localStorage.removeItem("practice-control-explainer:contour");
    window.localStorage.removeItem("practice-control-explainer:tap");
    mockPracticeFetchWithMidiAnswerKey();
    const song = makeSong(1);

    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-card-contour-toggle"));

    expect(screen.getByRole("heading", { name: "See the melodic contour" })).toBeInTheDocument();
    expect(screen.getByText("Contour is available when you add a simple, single-track MIDI file while setting up the song.")).toBeInTheDocument();
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "false");

    fireEvent.click(screen.getByTestId("practice-control-explainer-continue"));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "true");

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    expect(screen.getByRole("heading", { name: "Practice the melody by tapping" })).toBeInTheDocument();
    expect(screen.getByText(/Primary Chorister Mode/)).toBeInTheDocument();
    expect(screen.getByText("Tap practice is available when you add a simple, single-track MIDI file while setting up the song.")).toBeInTheDocument();
    expect(screen.queryByTestId("practice-tap-bar")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("practice-control-explainer-continue"));
    expect(screen.getByTestId("practice-tap-bar")).toBeInTheDocument();
  });

  it("hides the card contour toggle when the song has no tap data", async () => {
    const song = makeSong(2);
    song.pitchContourNotes = [];
    await renderAndWaitForRatings(song);

    expect(screen.queryByTestId("practice-card-contour-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-tap-mode-toggle")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "false");
  });

  it("updates contour feedback as user taps in tap practice mode", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      endedCount: 0,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockReturnValue(playbackState);

    mockPracticeFetchWithMidiAnswerKey();

    const song: Song = {
      ...makeSong(1),
      alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3",
    };

    const view = await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();
    playbackState.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 1, clientY: 180 });
    fireEvent.pointerUp(tapBar, { pointerId: 1, clientY: 180 });

    expect(screen.getByTestId("practice-tap-same-zone")).toBeInTheDocument();
    expect(screen.getByTestId("practice-tap-previous-lane")).toBeInTheDocument();

    fireEvent.pointerDown(tapBar, { pointerId: 2, clientY: 20 });
    fireEvent.pointerUp(tapBar, { pointerId: 2, clientY: 20 });
    fireEvent.pointerDown(tapBar, { pointerId: 3, clientY: 20 });
    fireEvent.pointerUp(tapBar, { pointerId: 3, clientY: 20 });

    expect(screen.queryByTestId("practice-auto-score")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-tap-feedback")).not.toBeInTheDocument();
    expect(screen.getByTestId("practice-piano-roll-overlay")).toBeInTheDocument();
    expect(screen.getAllByTestId("practice-attempt-dot")[0]).toHaveAttribute("fill", "rgb(100 116 139)");

    playbackState.isPlaying = false;
    playbackState.currentMs = song.segments[0].endMs - 100;
    playbackState.endedCount = 1;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => expect(screen.getByTestId("practice-auto-score")).toBeInTheDocument());
    expect(screen.getByTestId("practice-auto-score")).toHaveTextContent("Contour accuracy: 50%");
    expect(screen.getByTestId("practice-auto-score")).toHaveTextContent("1 extra tap");
    expect(screen.getByTestId("practice-tap-feedback")).toBeInTheDocument();
    expect(screen.getByTestId("practice-tap-contour-comparison")).toBeInTheDocument();
    const reviewDots = screen.getAllByTestId("practice-review-attempt-dot");
    expect(reviewDots).toHaveLength(3);
    expect(reviewDots[2]).toHaveAttribute("fill", "rgb(220 38 38)");
    expect(reviewDots[2].getAttribute("cx")).not.toBe(reviewDots[1].getAttribute("cx"));
    expect(screen.queryAllByTestId("practice-attempt-dot")).toHaveLength(0);
    expect(screen.getByTestId("practice-hear-part")).toBeInTheDocument();
    expect(screen.getByTestId("practice-try-again")).toBeInTheDocument();

    await runTapPracticeCountIn(() => fireEvent.keyDown(window, { key: " ", shiftKey: true }));
    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.audioUrl);
    expect(mockPlay).toHaveBeenLastCalledWith(0, song.segments[0].endMs);
    playbackState.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    playbackState.isPlaying = false;
    playbackState.currentMs = song.segments[0].endMs;
    playbackState.endedCount = 2;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    await waitFor(() => expect(screen.getByTestId("practice-auto-score")).toBeInTheDocument());

    await runTapPracticeCountIn(() => fireEvent.keyDown(window, { key: " " }));
    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
    expect(screen.queryByTestId("practice-auto-score")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("practice-attempt-dot")).toHaveLength(0);
    expect(screen.getByTestId("practice-attempt-status")).toBeInTheDocument();

    playbackState.currentMs = 100;
    playbackState.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    fireEvent.keyDown(window, { key: "z" });
    playbackState.isPlaying = false;
    playbackState.endedCount = 3;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    expect(screen.getByTestId("practice-auto-score")).toHaveTextContent("1 missed");
    expect(screen.getByTestId("practice-review-missed-movement")).toBeInTheDocument();
  });

  it("starts tap capture on the first segment when Tap mode is entered before it begins", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 1000,
      durationMs: 12000,
      endedCount: 0,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockReturnValue(playbackState);
    mockPracticeFetchWithMidiAnswerKey();
    const song = { ...makeSong(2), alternateAudioUrl: "https://cdn.example.com/audio/song-1/blend.mp3" };
    song.segments[0] = { ...song.segments[0], startMs: 2000, endMs: 5000 };
    song.segments[1] = { ...song.segments[1], startMs: 6000, endMs: 9000 };
    const session = { ...makeSession(song), currentSegmentIndex: 1 };

    await renderAndWaitForRatings(song, session);
    await runTapPracticeCountIn(() => fireEvent.click(screen.getByTestId("practice-tap-mode-toggle")));

    expect(mockPause).toHaveBeenCalled();
    expect(mockSeek).toHaveBeenCalledWith(song.segments[0].startMs);
    expect(screen.getByTestId("mock-audio-player")).toHaveAttribute("data-audio-url", song.alternateAudioUrl);
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-0");
    expect(mockPlay).toHaveBeenLastCalledWith(song.segments[0].startMs, song.segments[0].endMs);
    expect(screen.getByTestId("practice-attempt-status")).toBeInTheDocument();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, width: 64, height: 200, top: 0, left: 0, right: 64, bottom: 200, toJSON: () => ({}),
    });
    fireEvent.pointerDown(tapBar, { pointerId: 81, clientY: 150 });
    fireEvent.pointerUp(tapBar, { pointerId: 81, clientY: 150 });
    expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(1);
  });

  it("shows previous and next segment navigation while Tap mode is ready", async () => {
    mockPracticeFetchWithMidiAnswerKey();
    const song = makeSong(3);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    expect(screen.getByTestId("practice-prev-segment")).toBeDisabled();
    fireEvent.click(screen.getByTestId("practice-next-segment"));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-1");
    expect(mockSeek).toHaveBeenCalledWith(song.segments[1].startMs);

    fireEvent.click(screen.getByTestId("practice-prev-segment"));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-0");
  });

  it("scores both keyboard attempts when the first segment overlaps the second", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      endedCount: 0,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockReturnValue(playbackState);
    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/midi") && (!init || init.method === undefined)) {
        const firstKey = makeMidiSegmentAnswerKeysResponse().segmentAnswerKeys["seg-0"];
        return makeFetchResponse({
          segmentAnswerKeys: {
            "seg-0": firstKey,
            "seg-1": {
              ...firstKey,
              segmentId: "seg-1",
              taps: firstKey.taps.map((tap) => ({ ...tap, id: tap.id.replace("seg-0", "seg-1") })),
              notes: firstKey.notes.map((note) => ({ ...note, segmentId: "seg-1" })),
            },
          },
        });
      }
      if (url.endsWith("/ratings") && (!init || init.method === undefined)) return makeFetchResponse({ ratings: [] });
      if (url.endsWith("/tap-sessions") && init?.method === "POST") return makeFetchResponse({ session: { id: "tap-session-1" } });
      if (url.endsWith("/tap-sessions")) return { ok: false, status: 503 } as Response;
      return makeFetchResponse({});
    });

    const song = makeSong(2);
    song.segments[1] = { ...song.segments[1], startMs: song.segments[0].endMs - 500 };
    const view = await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    const pressSpace = () => fireEvent.keyDown(window, { key: " " });
    const shortcuts = screen.getByTestId("practice-keyboard-shortcuts").textContent;

    await runTapPracticeCountIn(pressSpace);
    playbackState.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    fireEvent.keyDown(window, { key: "z" });
    pressSpace();
    expect(mockPause).toHaveBeenCalled();
    playbackState.isPlaying = false;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    expect(screen.queryByTestId("practice-auto-score")).not.toBeInTheDocument();
    pressSpace();
    expect(mockPlay).toHaveBeenLastCalledWith(100, song.segments[0].endMs);
    expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(1);

    playbackState.isPlaying = true;
    playbackState.currentMs = song.segments[1].startMs + 100;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-0");
    fireEvent.keyDown(window, { key: "p" });
    playbackState.isPlaying = false;
    playbackState.currentMs = song.segments[0].endMs;
    playbackState.endedCount = 1;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    await waitFor(() => expect(screen.getByTestId("practice-auto-score")).toBeInTheDocument());
    expect(screen.getAllByTestId("practice-review-attempt-dot")).toHaveLength(2);
    expect(screen.getByTestId("practice-keyboard-shortcuts").textContent).toBe(shortcuts);

    fireEvent.keyDown(window, { key: "0" });
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-1");
    await runTapPracticeCountIn(pressSpace);
    expect(screen.getByTestId("practice-attempt-status")).toBeInTheDocument();

    playbackState.isPlaying = true;
    playbackState.currentMs = song.segments[1].startMs + 100;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    fireEvent.keyDown(window, { key: "z" });
    fireEvent.keyDown(window, { key: "p" });
    playbackState.isPlaying = false;
    playbackState.currentMs = song.segments[1].endMs;
    playbackState.endedCount = 2;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => expect(screen.getByTestId("practice-auto-score")).toBeInTheDocument());
    expect(screen.getAllByTestId("practice-review-attempt-dot")).toHaveLength(2);
  });

  it("shows review controls when playback ends without a MIDI contour for the segment", async () => {
    const song = makeSong(2);
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      endedCount: 0,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockReturnValue(playbackState);
    const view = await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await runTapPracticeCountIn(() => fireEvent.keyDown(window, { key: " " }));
    fireEvent.keyDown(window, { key: "z" });

    // A range-end report can arrive without a separate render with isPlaying=true.
    playbackState.endedCount = 1;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    expect(screen.getByTestId("practice-auto-score")).toHaveTextContent("Score unavailable");
    expect(screen.getByTestId("practice-next-tap-segment")).toBeEnabled();
    expect(screen.getByTestId("practice-try-again")).toBeEnabled();
    expect(screen.queryByTestId("practice-tap-feedback")).not.toBeInTheDocument();

    await runTapPracticeCountIn(() => fireEvent.click(screen.getByTestId("practice-next-tap-segment")));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-1");
    expect(mockPlay).toHaveBeenLastCalledWith(song.segments[1].startMs, song.segments[1].endMs);
  });

  it("keeps contour mode enabled across song changes until toggled off", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const firstSong = makeSong(1);
    const secondSong = {
      ...makeSong(1),
      id: "song-2",
      title: "Second Song",
      segments: makeSong(1).segments.map((segment) => ({
        ...segment,
        songId: "song-2",
      })),
    };
    const view = render(<PracticeView song={firstSong} initialSession={makeSession(firstSong)} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${firstSong.id}/ratings`);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("practice-card-contour-toggle"));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "true");

    view.rerender(<PracticeView song={secondSong} initialSession={makeSession(secondSong)} />);

    await waitFor(() => {
      expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "true");
    });

    fireEvent.click(screen.getByTestId("practice-card-contour-toggle"));
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-show-contour-map", "false");
  });

  it("uses the letter keyboard as a tap practice pitch surface", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);

    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    fireEvent.keyDown(window, { key: "z" });
    const seekCount = mockSeek.mock.calls.length;
    fireEvent.keyDown(window, { key: "x", repeat: true });
    fireEvent.keyDown(window, { key: "j", repeat: true });
    fireEvent.keyDown(window, { key: "k", repeat: true });
    expect(mockSeek).toHaveBeenCalledTimes(seekCount);
    expect(screen.queryByTestId("practice-count-in")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "P" });
    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "9" });
    fireEvent.keyDown(window, { key: "0" });

    await waitFor(() => {
      expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(3);
    });
    expect(mockSeek).toHaveBeenCalledWith(0);

    await waitFor(() => {
      const tapPersistCalls = mockFetch.mock.calls.filter(([calledUrl, calledInit]) => (
        String(calledUrl).includes("/tap-sessions/tap-session-1") && calledInit?.method === "POST"
      ));
      expect(tapPersistCalls).toHaveLength(3);
      const directions = tapPersistCalls.map(([, calledInit]) => JSON.parse(String(calledInit?.body ?? "{}")).direction);
      const lanes = tapPersistCalls.map(([, calledInit]) => JSON.parse(String(calledInit?.body ?? "{}")).lane);
      expect(directions).toEqual(["same", "up", "down"]);
      expect(lanes[0]).toBeLessThan(0.1);
      expect(lanes[1]).toBeGreaterThan(0.9);
      expect(lanes[2]).toBeGreaterThan(0.45);
      expect(lanes[2]).toBeLessThan(0.65);
    });
  });

  it("treats adjacent keyboard keys as different notes and only repeats as same", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });
    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();
    await waitFor(() => expectTapSessionStarted(song.id));

    fireEvent.keyDown(window, { key: "z" });
    fireEvent.keyDown(window, { key: "x" });
    fireEvent.keyDown(window, { key: "x" });
    fireEvent.keyDown(window, { key: "z" });

    await waitFor(() => {
      const tapPersistCalls = mockFetch.mock.calls.filter(([calledUrl, calledInit]) => (
        String(calledUrl).includes("/tap-sessions/tap-session-1") && calledInit?.method === "POST"
      ));
      expect(tapPersistCalls).toHaveLength(4);
      expect(tapPersistCalls.map(([, init]) => JSON.parse(String(init?.body)).direction)).toEqual([
        "same",
        "up",
        "same",
        "down",
      ]);
    });
  });

  it("persists captured taps to the active tap session", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(1);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 91, clientY: 60 });
    fireEvent.pointerUp(tapBar, { pointerId: 91, clientY: 60 });

    await waitFor(() => {
      const persistCall = mockFetch.mock.calls.find(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions/tap-session-1` && init?.method === "POST"
      );
      expect(persistCall).toBeTruthy();

      const payload = JSON.parse(String((persistCall?.[1] as RequestInit | undefined)?.body ?? "{}"));
      expect(payload).toEqual(expect.objectContaining({
        segmentId: "seg-0",
        timeOffsetMs: 100,
        durationMs: 80,
      }));
      expect(payload.noteId).toEqual(expect.any(String));
      expect(typeof payload.lane).toBe("number");
    });
  });

  it("refreshes scored tap-session summaries after saving without a duplicate heat-map request", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    await renderAndWaitForRatings(song);

    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(
      `/api/songs/${song.id}/tap-sessions`,
      expect.objectContaining({ cache: "no-store" })
    ));

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 191, clientY: 60 });
    fireEvent.pointerUp(tapBar, { pointerId: 191, clientY: 60 });

    await waitFor(() => {
      const persistCall = mockFetch.mock.calls.find(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions/tap-session-1` && init?.method === "POST"
      );
      expect(persistCall).toBeTruthy();
    });

    await waitFor(() => {
      const sessionSummaryCalls = mockFetch.mock.calls.filter(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions` && init?.cache === "no-store"
      );
      expect(sessionSummaryCalls.length).toBeGreaterThanOrEqual(2);
    });
    expect(mockFetch.mock.calls.some(([url]) => String(url).endsWith("/tap-heatmap"))).toBe(false);
  });

  it("persists integer millisecond tap timings when playback time is fractional", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100.5,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 301, clientY: 70 });
    fireEvent.pointerUp(tapBar, { pointerId: 301, clientY: 70 });

    await waitFor(() => {
      const persistCall = mockFetch.mock.calls.find(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions/tap-session-1` && init?.method === "POST"
      );
      expect(persistCall).toBeTruthy();

      const payload = JSON.parse(String((persistCall?.[1] as RequestInit | undefined)?.body ?? "{}"));
      expect(Number.isInteger(payload.timeOffsetMs)).toBe(true);
      expect(Number.isInteger(payload.durationMs)).toBe(true);
      expect(payload.durationMs).toBeGreaterThan(0);
    });
  });

  it("shows a warning when tap persistence is rejected by the API", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/ratings") && (!init || init.method === undefined)) {
        return makeFetchResponse({ ratings: [] });
      }
      if (url.endsWith("/midi") && (!init || init.method === undefined)) {
        return makeFetchResponse(makeMidiSegmentAnswerKeysResponse());
      }
      if (url.endsWith("/tap-sessions") && init?.method === "POST") {
        return makeFetchResponse({ session: { id: "tap-session-1" } });
      }
      if (url.includes("/tap-sessions/") && init?.method === "POST") {
        return makeFetchResponse({ error: "bad payload" }, false, 400);
      }
      if (url.endsWith("/practice") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      if (url.endsWith("/ratings") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      return makeFetchResponse({});
    });

    const song = makeSong(1);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 302, clientY: 100 });
    fireEvent.pointerUp(tapBar, { pointerId: 302, clientY: 100 });

    await waitFor(() => {
      expect(screen.getByTestId("practice-tap-persist-warning")).toHaveTextContent("Some taps could not be saved");
    });
  });

  it("allows dismissing the tap persistence warning", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/ratings") && (!init || init.method === undefined)) {
        return makeFetchResponse({ ratings: [] });
      }
      if (url.endsWith("/midi") && (!init || init.method === undefined)) {
        return makeFetchResponse(makeMidiSegmentAnswerKeysResponse());
      }
      if (url.endsWith("/tap-sessions") && init?.method === "POST") {
        return makeFetchResponse({ session: { id: "tap-session-1" } });
      }
      if (url.includes("/tap-sessions/") && init?.method === "POST") {
        return makeFetchResponse({ error: "bad payload" }, false, 400);
      }
      if (url.endsWith("/practice") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      if (url.endsWith("/ratings") && init?.method === "POST") {
        return makeFetchResponse({});
      }
      return makeFetchResponse({});
    });

    const song = makeSong(1);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 303, clientY: 100 });
    fireEvent.pointerUp(tapBar, { pointerId: 303, clientY: 100 });

    await waitFor(() => {
      expect(screen.getByTestId("practice-tap-persist-warning")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("practice-tap-persist-warning-dismiss"));

    expect(screen.queryByTestId("practice-tap-persist-warning")).not.toBeInTheDocument();
  });

  it("keeps the contour overlay visible without adding tap-mode toolbar chrome", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    expect(screen.getByTestId("practice-piano-roll-overlay")).toBeInTheDocument();
    expect(screen.queryByTestId("practice-overlay-toggle")).not.toBeInTheDocument();
  });

  it("hides auxiliary tap debugging controls from the simplified toolbar", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 120,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(1);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));

    expect(screen.queryByTestId("practice-same-lane-guides-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-clear-taps")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-open-tap-debug")).not.toBeInTheDocument();
  });

  it("starts a fresh tap run when replaying the full song from the end", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();
    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 41, clientY: 40 });
    fireEvent.pointerUp(tapBar, { pointerId: 41, clientY: 40 });
    fireEvent.pointerDown(tapBar, { pointerId: 42, clientY: 140 });
    fireEvent.pointerUp(tapBar, { pointerId: 42, clientY: 140 });
    expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(2);

    playbackState.currentMs = 12000;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    fireEvent.click(screen.getByTestId("mock-play-toggle"));

    expect(screen.getByTestId("practice-count-in")).toHaveTextContent("2");
    expect(screen.queryAllByTestId("practice-attempt-dot")).toHaveLength(0);

    await waitFor(() => {
      const sessionStartCalls = mockFetch.mock.calls.filter(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions` && init?.method === "POST"
      );
      expect(sessionStartCalls).toHaveLength(3);
    });

    await new Promise((resolve) => setTimeout(resolve, 2100));
    await waitFor(() => {
      expect(mockPlay).toHaveBeenCalledWith(0, 4000);
    });
  });

  it("shows a two-second count-in before starting playback in tap practice mode", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    fireEvent.click(screen.getByTestId("mock-play-toggle"));

    expect(mockPlay).not.toHaveBeenCalled();
    expect(screen.getByTestId("practice-count-in")).toHaveTextContent("2");

    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(screen.getByTestId("practice-count-in")).toHaveTextContent("1");
    expect(mockPlay).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 1100));
    await waitFor(() => {
      expect(screen.queryByTestId("practice-count-in")).not.toBeInTheDocument();
      expect(mockPlay).toHaveBeenCalledWith(0, 4000);
    });
  });

  it("starts a fresh tap run when seeking back to the current segment start", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 6600,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);
    song.segments[0] = {
      ...song.segments[0],
      startMs: 6000,
      endMs: 9000,
    };

    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();
    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 51, clientY: 50 });
    fireEvent.pointerUp(tapBar, { pointerId: 51, clientY: 50 });
    fireEvent.pointerDown(tapBar, { pointerId: 52, clientY: 150 });
    fireEvent.pointerUp(tapBar, { pointerId: 52, clientY: 150 });
    expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(2);

    fireEvent.click(screen.getByTestId("mock-seek-song"));

    expect(mockSeek).toHaveBeenCalledWith(6000);
    expect(screen.queryAllByTestId("practice-attempt-dot")).toHaveLength(0);

    await waitFor(() => {
      const sessionStartCalls = mockFetch.mock.calls.filter(
        ([url, init]) => url === `/api/songs/${song.id}/tap-sessions` && init?.method === "POST"
      );
      expect(sessionStartCalls).toHaveLength(3);
    });
  });

  it("clears partial tap dots when the keyboard selects another segment during playback", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 100,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);
    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(2);
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("ratings-loading-skeleton")).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();
    await waitFor(() => {
      expectTapSessionStarted(song.id);
    });

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 61, clientY: 50 });
    fireEvent.pointerUp(tapBar, { pointerId: 61, clientY: 50 });
    expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(1);

    playbackState.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(mockSeek).toHaveBeenLastCalledWith(song.segments[0].endMs);
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-0");
    fireEvent.keyDown(window, { key: "PageDown" });

    await waitFor(() => {
      expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-segment-id", "seg-1");
      expect(screen.queryAllByTestId("practice-attempt-dot")).toHaveLength(0);
    });
  });

  it("keeps recall taps neutral while segment looping is enabled", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 3995,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(1);
    song.segments[0] = {
      ...song.segments[0],
      startMs: 0,
      endMs: 4000,
    };

    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(tapBar, { pointerId: 31, clientY: 60 });
    fireEvent.pointerUp(tapBar, { pointerId: 31, clientY: 60 });

    fireEvent.click(screen.getByTestId("mock-loop-toggle"));

    expect(screen.queryByTestId("practice-accuracy-toast")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-auto-score")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("practice-attempt-dot")).toHaveLength(1);
  });

  it("does not score tap accuracy or contour heat during regular looping", async () => {
    mockPracticeFetchWithMidiAnswerKey();

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 4000,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(1);
    song.segments[0] = {
      ...song.segments[0],
      startMs: 0,
      endMs: 4000,
    };

    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("mock-loop-toggle"));
    expect(mockUseAudioPlayer).toHaveBeenLastCalledWith(song.audioUrl, undefined, expect.objectContaining({
      repeatRange: { startMs: 0, endMs: 4000 },
    }));
    expect(mockPlay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("mock-play-toggle"));
    expect(mockPlay).toHaveBeenCalledWith(0, 4000);

    expect(screen.queryByTestId("practice-accuracy-toast")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-segment-card")).toHaveAttribute("data-contour-heat-miss-total", "0");
  });

  it("shows immediate miss feedback when a tap is classified as a miss", async () => {
    const vibrate = vi.fn();
    Object.defineProperty(window.navigator, "vibrate", {
      configurable: true,
      value: vibrate,
    });

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    mockPracticeFetchWithMidiAnswerKey();

    const song = makeSong(1);

    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    // First tap high, second tap low => down contour against an up answer key.
    fireEvent.pointerDown(tapBar, { pointerId: 11, clientY: 20 });
    fireEvent.pointerUp(tapBar, { pointerId: 11, clientY: 20 });
    fireEvent.pointerDown(tapBar, { pointerId: 12, clientY: 180 });
    fireEvent.pointerUp(tapBar, { pointerId: 12, clientY: 180 });

    expect(vibrate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("practice-accuracy-toast")).not.toBeInTheDocument();
    expect(screen.queryByTestId("practice-auto-score")).not.toBeInTheDocument();
  });

  it("buffers immediate taps until the tap session has been created", async () => {
    const sessionStartDeferred: { resolve?: (value: ReturnType<typeof makeFetchResponse>) => void } = {};
    mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/ratings") && method === "GET") {
        return Promise.resolve(makeFetchResponse({ ratings: [] }));
      }

      if (url.endsWith("/midi") && method === "GET") {
        return Promise.resolve(makeFetchResponse(makeMidiSegmentAnswerKeysResponse()));
      }

      if (url.endsWith("/tap-sessions") && method === "POST") {
        return new Promise<ReturnType<typeof makeFetchResponse>>((resolve) => {
          sessionStartDeferred.resolve = resolve;
        });
      }

      if (url.includes("/tap-sessions/tap-session-1") && method === "POST") {
        return Promise.resolve(makeFetchResponse({}));
      }

      if (url.endsWith("/tap-sessions") && method === "GET") {
        return Promise.resolve(makeFetchResponse({ sessions: [] }));
      }

      if (url.includes("/tap-sessions/") && method === "GET") {
        return Promise.resolve(
          makeFetchResponse({
            session: {
              id: "tap-session-1",
              songId: "song-1",
              startedAt: "2026-04-11T12:00:00.000Z",
              taps: [],
            },
          })
        );
      }

      return Promise.resolve(makeFetchResponse({}));
    });

    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(1);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-tap-mode-toggle"));
    await beginTapPracticeAttempt();

    const tapBar = screen.getByTestId("practice-tap-bar");
    vi.spyOn(tapBar, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 64,
      height: 200,
      top: 0,
      left: 0,
      right: 64,
      bottom: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(tapBar, { pointerId: 77, clientY: 120 });
    fireEvent.pointerUp(tapBar, { pointerId: 77, clientY: 120 });

    const persistedBeforeSession = mockFetch.mock.calls.find(([calledUrl, calledInit]) => (
      String(calledUrl).includes(`/api/songs/${song.id}/tap-sessions/tap-session-1`) &&
      (calledInit as RequestInit | undefined)?.method === "POST"
    ));
    expect(persistedBeforeSession).toBeFalsy();

    sessionStartDeferred.resolve?.(
      makeFetchResponse({
        session: {
          id: "tap-session-1",
          songId: "song-1",
          startedAt: "2026-04-11T12:00:00.000Z",
          tapCount: 0,
        },
      })
    );

    await waitFor(() => {
      const tapPersistCall = mockFetch.mock.calls.find(([calledUrl, calledInit]) => (
        String(calledUrl).includes(`/api/songs/${song.id}/tap-sessions/tap-session-1`) &&
        (calledInit as RequestInit | undefined)?.method === "POST"
      ));
      expect(tapPersistCall).toBeTruthy();
    });
  });
  it("fetches historical ratings on mount", async () => {
    const song = makeSong(2);
    render(<PracticeView song={song} initialSession={makeSession(song)} />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });
  });

  it("shows loading skeleton while ratings request is in flight", () => {
    mockFetch.mockImplementation(() => new Promise(() => undefined));
    const song = makeSong(2);
    render(<PracticeView song={song} initialSession={makeSession(song)} />);
    expect(screen.getByTestId("ratings-loading-skeleton")).toBeInTheDocument();
  });

  it("shows ratings load error and still renders knowledge bar", async () => {
    mockFetch.mockRejectedValue(new Error("network"));
    const song = makeSong(2);
    render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(screen.getByTestId("ratings-load-error")).toBeInTheDocument();
      expect(screen.getByTestId("mock-knowledge-bar")).toHaveAttribute("data-percent", "0");
    });
  });

  it("uses the direct audio URL for playback", async () => {
    const song = makeSong(2);
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(mockUseAudioPlayer).toHaveBeenCalled();
      const args = mockUseAudioPlayer.mock.calls.map((call) => String(call[0]));
      expect(args).toContain("https://cdn.example.com/audio/song-1/audio.mp3");
    });
  });

  it("does not fall back to proxy playback when a direct public URL reports an error", async () => {
    const song = {
      ...makeSong(2),
      audioUrl: "https://cantare-audio.r2.dev/users/default/audio/song-1/test%20file.mp3",
    };

    mockUseAudioPlayer.mockImplementation((audioUrl: string) => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 12000,
      playbackError: audioUrl.startsWith("https://") ? "Unable to load audio" : null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    }));

    render(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      const args = mockUseAudioPlayer.mock.calls.map((call) => String(call[0]));
      expect(args).toContain("https://cantare-audio.r2.dev/users/default/audio/song-1/test%20file.mp3");
      expect(args).not.toContain("/api/audio/users/default/audio/song-1/test%20file.mp3");
    });
  });

  it("plays full piece when toggling play", async () => {
    const song = makeSong(3);
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("mock-play-toggle"));
    expect(mockPlay).toHaveBeenCalledWith(0, 12000);
  });

  it("skips backward 5 seconds", async () => {
    const song = makeSong(3);
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 7000,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });
    await renderAndWaitForRatings(song);
    fireEvent.click(screen.getByTestId("mock-skip-back"));
    expect(mockSeek).toHaveBeenCalledWith(2000);
  });

  it("shows no-segments fallback", async () => {
    const song = makeSong(0);
    await renderAndWaitForRatings(song);
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Full piece playback");
    expect(screen.getByTestId("no-segments")).toBeInTheDocument();
  });

  it("navigates to next segment while playing without issuing pause", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 1200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(mockPlay).toHaveBeenCalledWith(3500, 12000);
    expect(mockPause).not.toHaveBeenCalled();
  });

  it("applies custom segment preroll when jumping segments while playing", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 1200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    await renderAndWaitForRatings(song, makeSession(song), 1000);

    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(mockPlay).toHaveBeenCalledWith(3000, 12000);
  });

  it("next click in an overlap jumps to the later segment", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 3400,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    song.segments = [
      { ...song.segments[0], startMs: 0, endMs: 4000 },
      { ...song.segments[1], startMs: 3300, endMs: 8000 },
      { ...song.segments[2], startMs: 7600, endMs: 12000 },
    ];

    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(mockPlay).toHaveBeenCalledTimes(1);
    expect(mockPlay).toHaveBeenCalledWith(7100, 12000);
    expect(mockPause).not.toHaveBeenCalled();
  });

  it("next click in overlap prefers the later segment and does not move backward", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 3900,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    song.segments = [
      { ...song.segments[0], startMs: 0, endMs: 4000 },
      { ...song.segments[1], startMs: 3300, endMs: 8000 },
      { ...song.segments[2], startMs: 7600, endMs: 12000 },
    ];

    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(mockPlay).toHaveBeenCalledTimes(1);
    expect(mockPlay).toHaveBeenCalledWith(7100, 12000);
  });

  it("rapid double-next clicks advance to later segments in order", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: true,
      isReady: true,
      currentMs: 1200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("practice-next-segment"));
    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(mockPlay).toHaveBeenCalledTimes(2);
    expect(mockPlay).toHaveBeenNthCalledWith(1, 3500, 12000);
    expect(mockPlay).toHaveBeenNthCalledWith(2, 7500, 12000);
  });

  it("keeps next segment card selected during preroll window", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 1200,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(3);
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} segmentPrerollMs={500} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });

    fireEvent.click(screen.getByTestId("practice-next-segment"));
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");

    // 3600ms is after preroll start (3500ms) but before segment start (4000ms).
    playbackState.currentMs = 3600;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} segmentPrerollMs={500} />);

    await waitFor(() => {
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");
    });
  });

  it("does not reset playhead to segment start after pause", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 1500,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(2);
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });

    mockSeek.mockClear();
    playbackState.isPlaying = true;
    playbackState.currentMs = 2300;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    playbackState.isPlaying = false;
    playbackState.currentMs = 2300;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    expect(mockSeek).not.toHaveBeenCalled();
  });

  it("auto-advances visible segment when playback crosses boundary", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 3500,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(3);
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`);
    });

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");

    playbackState.currentMs = 4500;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    await waitFor(() => {
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");
    });
  });

  it("shows prior segment in first half of gap and next segment in second half", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 0,
      durationMs: 14000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    // Segments with a 2000ms gap: seg0 0-4000, seg1 6000-10000
    const gappedSong: Song = {
      id: "gapped-song",
      title: "Gapped",
      audioUrl: "https://cdn.example.com/audio.mp3",
      segments: [
        { id: "g0", songId: "gapped-song", order: 0, label: "A", lyricText: "", startMs: 0, endMs: 4000 },
        { id: "g1", songId: "gapped-song", order: 1, label: "B", lyricText: "", startMs: 6000, endMs: 10000 },
      ],
      createdAt: new Date().toISOString(),
    };
    const gapSession = makeSession(gappedSong);

    const view = render(<PracticeView song={gappedSong} initialSession={gapSession} />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${gappedSong.id}/ratings`);
    });

    // During seg0 — segment 1 of 2
    playbackState.currentMs = 2000;
    view.rerender(<PracticeView song={gappedSong} initialSession={gapSession} />);
    await waitFor(() =>
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 2")
    );

    // First half of gap (4000-5000 out of 4000-6000) — still seg 1
    playbackState.currentMs = 4500;
    view.rerender(<PracticeView song={gappedSong} initialSession={gapSession} />);
    await waitFor(() =>
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 2")
    );

    // Second half of gap (5000-6000) — switches to seg 2
    playbackState.currentMs = 5500;
    view.rerender(<PracticeView song={gappedSong} initialSession={gapSession} />);
    await waitFor(() =>
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 2")
    );
  });

  it("keeps segment-scoped playback anchored during preroll gaps", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 4500,
      durationMs: 14000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const gappedSong: Song = {
      id: "gapped-song",
      title: "Gapped",
      audioUrl: "https://cdn.example.com/audio.mp3",
      segments: [
        { id: "g0", songId: "gapped-song", order: 0, label: "A", lyricText: "", startMs: 0, endMs: 4000 },
        { id: "g1", songId: "gapped-song", order: 1, label: "B", lyricText: "", startMs: 6000, endMs: 10000 },
      ],
      createdAt: new Date().toISOString(),
    };
    const focusSession = { ...makeSession(gappedSong), currentSegmentIndex: 1 };

    const view = render(
      <PracticeView
        song={gappedSong}
        initialSession={focusSession}
        segmentPrerollMs={5000}
        defaultLooping
        playScope="segment"
      />
    );
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${gappedSong.id}/ratings`);
    });

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 2");

    playbackState.currentMs = 5500;
    view.rerender(
      <PracticeView
        song={gappedSong}
        initialSession={focusSession}
        segmentPrerollMs={5000}
        defaultLooping
        playScope="segment"
      />
    );

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 2");
  });

  it("resets to the first segment when replay starts before an initial gap", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 10000,
      durationMs: 10000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };

    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const gappedSong: Song = {
      id: "gapped-song",
      title: "Gapped",
      audioUrl: "https://cdn.example.com/audio.mp3",
      segments: [
        { id: "g0", songId: "gapped-song", order: 0, label: "A", lyricText: "", startMs: 1000, endMs: 4000 },
        { id: "g1", songId: "gapped-song", order: 1, label: "B", lyricText: "", startMs: 6000, endMs: 9000 },
      ],
      createdAt: new Date().toISOString(),
    };
    const endedSession = { ...makeSession(gappedSong), currentSegmentIndex: 1 };

    const view = render(<PracticeView song={gappedSong} initialSession={endedSession} />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${gappedSong.id}/ratings`);
    });

    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 2");

    fireEvent.click(screen.getByTestId("mock-play-toggle"));
    expect(mockPlay).toHaveBeenCalledWith(0, 10000);

    playbackState.isPlaying = true;
    playbackState.currentMs = 0;
    view.rerender(<PracticeView song={gappedSong} initialSession={endedSession} />);

    await waitFor(() => {
      expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 2");
    });
  });

  it("clicking rating 1 twice toggles back to unrated", async () => {
    const song = makeSong(1);
    await renderAndWaitForRatings(song);

    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("none");

    fireEvent.click(screen.getByTestId("rate-1-btn"));
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("1");

    fireEvent.click(screen.getByTestId("rate-1-btn"));
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("none");
  });

  it("supports keyboard transport and rating shortcuts", async () => {
    mockUseAudioPlayer.mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 7000,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    });

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(mockSeek).toHaveBeenCalledWith(2000);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(mockSeek).toHaveBeenCalledWith(12000);

    fireEvent.keyDown(window, { key: " " });
    expect(mockPlay).toHaveBeenCalledWith(7000, 12000);

    fireEvent.keyDown(window, { key: "PageDown" });
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");

    fireEvent.keyDown(window, { key: "PageUp" });
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");

    // J/K/L shuttle controls
    fireEvent.keyDown(window, { key: "j" });
    expect(mockSeek).toHaveBeenCalledWith(2000); // 7000 - 5000

    fireEvent.keyDown(window, { key: "l" });
    expect(mockSeek).toHaveBeenCalledWith(12000); // 7000 + 5000

    fireEvent.keyDown(window, { key: "J", shiftKey: true });
    expect(mockSeek).toHaveBeenCalledWith(0); // 7000 - 15000, clamped to 0

    fireEvent.keyDown(window, { key: "L", shiftKey: true });
    expect(mockSeek).toHaveBeenCalledWith(12000); // 7000 + 15000, clamped to durationMs

    fireEvent.keyDown(window, { key: "k" });
    expect(mockPlay).toHaveBeenCalledTimes(2); // spacebar + k

    fireEvent.keyDown(window, { key: "o" });
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 2 of 3");

    fireEvent.keyDown(window, { key: "u" });
    expect(screen.getByTestId("segment-counter")).toHaveTextContent("Segment 1 of 3");

    fireEvent.keyDown(window, { key: "4" });
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("4");

    fireEvent.keyDown(window, { key: "1" });
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("1");

    fireEvent.keyDown(window, { key: "1" });
    expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("none");

    // R toggles loop on/off
    fireEvent.keyDown(window, { key: "r" });
    expect(screen.getByTestId("mock-loop-toggle")).toHaveAttribute("data-looping", "true");
    fireEvent.keyDown(window, { key: "r" });
    expect(screen.getByTestId("mock-loop-toggle")).toHaveAttribute("data-looping", "false");
  });

  it("pause button works while looping (does not immediately restart)", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 2000,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(3);
    const view = render(<PracticeView song={song} initialSession={makeSession(song)} />);
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`));

    // Enable loop
    fireEvent.click(screen.getByTestId("mock-loop-toggle"));

    // Pause while looping — capture how many play calls happened up to this point
    const playCallsBeforePause = mockPlay.mock.calls.length;
    fireEvent.click(screen.getByTestId("mock-play-toggle"));
    expect(mockPause).toHaveBeenCalledTimes(1);

    // Simulate isPlaying going false (user paused) with currentMs unchanged
    playbackState.isPlaying = false;
    playbackState.currentMs = 2000;
    view.rerender(<PracticeView song={song} initialSession={makeSession(song)} />);

    // play should NOT have been called again after the user pause (no loop restart)
    expect(mockPlay.mock.calls.length).toBe(playCallsBeforePause);
  });

  it("starts regular loop playback from the current playhead before the first segment", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 16000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song: Song = {
      id: "delayed-song",
      title: "Delayed",
      audioUrl: "https://cdn.example.com/audio.mp3",
      segments: [
        { id: "d0", songId: "delayed-song", order: 0, label: "A", lyricText: "", startMs: 4000, endMs: 8000 },
        { id: "d1", songId: "delayed-song", order: 1, label: "B", lyricText: "", startMs: 10000, endMs: 14000 },
      ],
      createdAt: new Date().toISOString(),
    };
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("mock-loop-toggle"));
    fireEvent.click(screen.getByTestId("mock-play-toggle"));

    expect(mockPlay).toHaveBeenCalledWith(0, 8000);
    expect(mockSeek).not.toHaveBeenCalledWith(4000);
  });

  it("next segment jumps to preroll while looping even when preroll is behind the playhead", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 7900,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("mock-loop-toggle"));
    mockPlay.mockClear();
    fireEvent.click(screen.getByTestId("practice-next-segment"));

    expect(mockPlay).toHaveBeenCalledWith(7500, 12000);
  });

  it("toggling loop while playing keeps the playhead in place", async () => {
    const playbackState = {
      isPlaying: true,
      isReady: true,
      currentMs: 4500,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    fireEvent.click(screen.getByTestId("mock-loop-toggle"));

    expect(mockPlay).not.toHaveBeenCalled();
    expect(mockSeek).not.toHaveBeenCalled();
    expect(mockSetPlaybackEndMs).toHaveBeenCalledWith(8000);
  });

  it("syncs the card to the playhead segment before enabling loop mode", async () => {
    const playbackState = {
      isPlaying: false,
      isReady: true,
      currentMs: 4500,
      durationMs: 12000,
      playbackError: null,
      debugInfo: {},
      play: mockPlay,
      pause: mockPause,
      seek: mockSeek,
      setPlaybackEndMs: mockSetPlaybackEndMs,
    };
    mockUseAudioPlayer.mockImplementation(() => playbackState);

    const song = makeSong(3);
    await renderAndWaitForRatings(song);

    expect(screen.getByTestId("mock-segment-card")).toHaveTextContent("Verse 1");

    fireEvent.click(screen.getByTestId("mock-loop-toggle"));

    await waitFor(() => {
      expect(screen.getByTestId("mock-segment-card")).toHaveTextContent("Verse 2");
    });

    fireEvent.click(screen.getByTestId("mock-play-toggle"));

    expect(mockPlay).toHaveBeenCalledWith(4500, 8000);
  });

  it("auto-saves ratings to the server after a rating change but not during initial load", async () => {
    const song = makeSong(1);
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ ratings: [] }) });

    render(<PracticeView song={song} initialSession={makeSession(song)} />);

    // Wait for initial GET — only that one call should exist
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/ratings`));
    expect(mockFetch.mock.calls.some(([url, init]) => String(url).endsWith("/ratings") && init?.method === "POST")).toBe(false);

    // Rate a segment
    fireEvent.click(screen.getByTestId("rate-btn")); // rate 4

    // Wait for the debounced POST (debounce is 400ms)
    await waitFor(() => {
      expect(mockFetch.mock.calls.some(([url, init]) => String(url).endsWith("/ratings") && init?.method === "POST")).toBe(true);
    }, { timeout: 2000 });

    expect(mockFetch).toHaveBeenLastCalledWith(
      `/api/songs/${song.id}/ratings`,
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(`"rating":4`),
      })
    );
  });
  it("resets stale fives on playback, supports undo, and does not reset again on replay", async () => {
    const song = makeSong(1);
    const original = { id: "old", segmentId: song.segments[0].id, rating: 5, ratedAt: "2025-01-01T00:00:00.000Z" };
    const state = { startedAt: "2026-10-24T12:00:00.000Z", segments: [{ segmentId: original.segmentId, ratedAt: original.ratedAt }] };
    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/memory-review") && init?.method === "POST") return makeFetchResponse({ changed: true, state, ratings: [{ ...original, rating: 4 }] });
      if (url.endsWith("/memory-review") && init?.method === "DELETE") return makeFetchResponse({ changed: true, state: { ...state, undone: true }, ratings: [original] });
      if (url.endsWith("/ratings")) return makeFetchResponse({ ratings: [original] });
      return makeFetchResponse({});
    });
    const playback = mockUseAudioPlayer.getMockImplementation()!();
    mockUseAudioPlayer.mockImplementation(() => playback);
    const session = makeSession(song);
    const view = render(<PracticeView song={song} initialSession={session} />);
    await waitFor(() => expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("5"));
    expect(mockFetch.mock.calls.some(([url, init]) => String(url).endsWith("/memory-review") && init?.method === "POST")).toBe(false);
    playback.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={session} />);
    await waitFor(() => expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("4"));
    expect(screen.getByText(/1 segments to check/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo rating reset" }));
    await waitFor(() => expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("5"));
    expect(screen.queryByText(/segments to check/)).not.toBeInTheDocument();
    playback.isPlaying = false;
    view.rerender(<PracticeView song={song} initialSession={session} />);
    playback.isPlaying = true;
    view.rerender(<PracticeView song={song} initialSession={session} />);
    expect(mockFetch.mock.calls.filter(([url, init]) => String(url).endsWith("/memory-review") && init?.method === "POST")).toHaveLength(1);
    expect(mockFetch.mock.calls.some(([url, init]) => String(url).endsWith("/ratings") && init?.method === "POST")).toBe(false);
  });

  it("dismisses the review notice as soon as a rehearsal is recorded without restoring fives", async () => {
    const song = makeSong(1);
    const rating = { id: "old", segmentId: song.segments[0].id, rating: 4, ratedAt: "2025-01-01T00:00:00.000Z" };
    const state = { startedAt: new Date().toISOString(), segments: [{ segmentId: rating.segmentId, ratedAt: rating.ratedAt }] };
    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/memory-review")) return makeFetchResponse({ changed: false, state, ratings: [rating], reviewed: false });
      if (url.endsWith("/ratings")) return makeFetchResponse({ ratings: [rating] });
      return makeFetchResponse({});
    });
    const playback = { ...mockUseAudioPlayer.getMockImplementation()!(), isPlaying: true };
    mockUseAudioPlayer.mockImplementation(() => playback);
    const session = makeSession(song);
    const view = render(<PracticeView song={song} initialSession={session} />);
    await waitFor(() => expect(screen.getByText(/segments to check/)).toBeInTheDocument());
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11000);
    try {
      playback.isPlaying = false;
      view.rerender(<PracticeView song={song} initialSession={session} />);
      await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(`/api/songs/${song.id}/practice`, { method: "POST" }));
      await waitFor(() => expect(screen.queryByText(/segments to check/)).not.toBeInTheDocument());
      expect(screen.getByTestId("mock-current-rating")).toHaveTextContent("4");
    } finally { clock.mockRestore(); }
  });

});
