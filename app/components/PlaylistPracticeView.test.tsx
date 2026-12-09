import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist } from '../types';
import * as audioPlayerHook from '../hooks/useAudioPlayer';
import { POST as uploadHandsFreeDiagnostics } from '../api/hands-free-diagnostics/route';
import { getAutoDrillPlaybackWarning, getLastPerformedLabel, PlaylistPracticeView } from './PlaylistPracticeView';

const playlist: Playlist = {
  id: 'playlist-1',
  name: 'Morning Warmup',
  isRetired: false,
  createdAt: '2025-01-01T00:00:00.000Z',
  songs: [
    {
      id: 'song-1',
      title: 'Alpha',
      artist: 'A',
      audioUrl: 'https://example.com/alpha.mp3',
      segments: [
        {
          id: 'seg-1',
          songId: 'song-1',
          order: 0,
          label: 'Section 1',
          lyricText: 'Alpha line',
          startMs: 0,
          endMs: 1000,
        },
      ],
      createdAt: '2025-01-01T00:00:00.000Z',
      masteryPercent: 91,
      position: 0,
    },
    {
      id: 'song-2',
      title: 'Beta',
      artist: 'B',
      audioUrl: 'https://example.com/beta.mp3',
      segments: [
        {
          id: 'seg-2',
          songId: 'song-2',
          order: 0,
          label: 'Section 1',
          lyricText: 'Beta line',
          startMs: 0,
          endMs: 1000,
        },
      ],
      createdAt: '2025-01-01T00:00:00.000Z',
      masteryPercent: 7,
      position: 1,
    },
  ],
};

function mockPlaylistAudio() {
  const plays: Array<[string, number]> = [];
  const pauses: Array<[string, number]> = [];
  const audioInstances: TestAudio[] = [];
  class TestAudio extends EventTarget {
    src = '';
    currentTime = 0;
    duration = 166;
    readyState = 4;
    networkState = 1;
    paused = true;
    seeking = false;
    ended = false;

    constructor(src: string) {
      super();
      this.src = src;
      audioInstances.push(this);
    }

    load() {
      this.paused = true;
      this.ended = false;
    }

    play() {
      this.paused = false;
      this.ended = false;
      plays.push([this.src, Math.round(this.currentTime * 1000)]);
      this.dispatchEvent(new Event('play'));
      return Promise.resolve();
    }

    pause() {
      pauses.push([this.src, Math.round(this.currentTime * 1000)]);
      this.paused = true;
      this.dispatchEvent(new Event('pause'));
    }
  }
  vi.stubGlobal('Audio', TestAudio);
  return { audioInstances, plays, pauses };
}

describe('PlaylistPracticeView', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.localStorage.setItem('playlist-practice-mode-explainer:listen', 'seen');
    window.localStorage.setItem('playlist-practice-mode-explainer:auto', 'seen');
    Reflect.deleteProperty(window, 'caches');
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('selects songs in displayed order with J/L and opens with K', () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;
    const onSelectSong = vi.fn();
    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={onSelectSong} revalidatePlaylist={false} />);
    const first = screen.getByTestId('playlist-practice-song-song-1');
    const second = screen.getByTestId('playlist-practice-song-song-2');
    expect(first).toHaveAttribute('aria-current', 'true');
    fireEvent.keyDown(window, { key: 'j' });
    expect(first).toHaveAttribute('aria-current', 'true');
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });
    expect(first).toHaveAttribute('aria-current', 'true');
    fireEvent.keyDown(window, { key: 'l' });
    expect(second).toHaveAttribute('aria-current', 'true');
    expect(second).toHaveFocus();
    fireEvent.keyDown(window, { key: 'l' });
    fireEvent.keyDown(window, { key: 'k', repeat: true });
    expect(onSelectSong).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'k' });
    expect(onSelectSong).toHaveBeenLastCalledWith(playlist.songs[1]);
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'k' });
    expect(onSelectSong).toHaveBeenLastCalledWith(playlist.songs[0]);
  });

  it('formats performed recency with the month and year', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-26T12:00:00.000Z'));
    try {
      expect(getLastPerformedLabel('2026-03-15T00:00:00.000Z')).toBe('Last performed 6 months ago (Mar. 2026)');
      expect(getLastPerformedLabel(null)).toBe('Never performed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows playlist name, knowledge score, and song cards', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    expect(screen.getByRole('heading', { name: 'Morning Warmup' })).toHaveClass('text-gray-900');
    expect(await screen.findByTestId('playlist-practice-score')).toHaveTextContent('Playlist Knowledge: 67%');
    expect(screen.getByTestId('playlist-practice-song-song-1')).toHaveTextContent('Alpha');
    expect(screen.getByRole('heading', { name: 'Alpha' })).toHaveClass('text-gray-900');
    expect(screen.getByTestId('playlist-practice-song-song-2')).toHaveTextContent('Beta');
    expect(screen.getByRole('button', { name: 'Hands Free' })).toBeInTheDocument();
  });

  it('sorts numeric song-title prefixes numerically in alphabetical order', async () => {
    const numericPlaylist: Playlist = {
      ...playlist,
      songs: [
        { ...playlist.songs[0], id: 'song-1000', title: '1000 Voices' },
        { ...playlist.songs[0], id: 'song-100', title: '100 Songs' },
        { ...playlist.songs[0], id: 'song-20', title: '20 Questions' },
      ],
    };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={numericPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-sort-toggle'));
    fireEvent.click(screen.getByTestId('playlist-sort-alphabetical'));

    const titles = screen
      .getAllByTestId(/^playlist-practice-song-song-(?:20|100|1000)$/)
      .map((card) => card.textContent);
    expect(titles).toEqual([
      expect.stringContaining('20 Questions'),
      expect.stringContaining('100 Songs'),
      expect.stringContaining('1000 Voices'),
    ]);
  });

  it('only sorts memory score from lowest to highest', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-sort-toggle'));
    fireEvent.click(screen.getByTestId('playlist-sort-memory-score'));

    expect(screen.getByTestId('playlist-sort-toggle')).toHaveTextContent('Lowest');
    expect(screen.getAllByTestId(/^playlist-practice-song-song-[12]$/).map((card) => card.textContent)).toEqual([
      expect.stringContaining('Beta'),
      expect.stringContaining('Alpha'),
    ]);

    fireEvent.click(screen.getByTestId('playlist-sort-toggle'));
    fireEvent.click(screen.getByTestId('playlist-sort-memory-score'));

    expect(screen.getByTestId('playlist-sort-toggle')).toHaveTextContent('Lowest');
    expect(JSON.parse(window.localStorage.getItem('playlist-practice-sort') ?? 'null')).toEqual({
      key: 'memory-score',
      asc: true,
    });
  });

  it('normalizes a saved descending memory-score sort', async () => {
    window.localStorage.setItem('playlist-practice-sort', JSON.stringify({ key: 'memory-score', asc: false }));
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByTestId('playlist-sort-toggle')).toHaveTextContent('Lowest');
    });
    expect(screen.getAllByTestId(/^playlist-practice-song-song-[12]$/).map((card) => card.textContent)).toEqual([
      expect.stringContaining('Beta'),
      expect.stringContaining('Alpha'),
    ]);
  });

  it('exposes Songs, Hands Free, and Listen playlist modes', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    expect(await screen.findByTestId('playlist-mode-practice')).toBeInTheDocument();
    expect(screen.getByTestId('playlist-mode-auto')).toHaveTextContent('Hands Free');
    expect(screen.getByTestId('playlist-mode-listen')).toHaveTextContent('Listen');
    expect(screen.queryByTestId('playlist-mode-focus')).not.toBeInTheDocument();
  });

  it('calls onSelectSong when a song card is clicked', async () => {
    const onSelectSong = vi.fn();
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={onSelectSong} />);

    await waitFor(() => expect(screen.getByTestId('playlist-practice-song-song-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('playlist-practice-song-song-1'));
    expect(onSelectSong).toHaveBeenCalledWith(expect.objectContaining({ id: 'song-1', title: 'Alpha' }));
  });

  it('calls onExit when back button is clicked', async () => {
    const onExit = vi.fn();
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0.6 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={onExit} onSelectSong={() => undefined} />);

    fireEvent.click(await screen.findByTestId('playlist-practice-exit'));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('shows empty state with manage button when playlist has no songs', async () => {
    const onManage = vi.fn();
    const emptyPlaylist: Playlist = { ...playlist, songs: [] };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={emptyPlaylist} onExit={() => undefined} onSelectSong={() => undefined} onManage={onManage} />);

    expect(screen.getByTestId('playlist-practice-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('playlist-practice-manage'));
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it('keeps playlist header controls wrap-friendly on narrow screens when manage is available', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 25 }) }) as unknown as typeof fetch;

    render(
      <PlaylistPracticeView
        playlist={playlist}
        onExit={() => undefined}
        onSelectSong={() => undefined}
        onManage={() => undefined}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-score')).toBeInTheDocument();
    });

    const manageButton = screen.getByTestId('playlist-practice-manage');
    const controlsRow = manageButton.parentElement;
    expect(controlsRow?.className).toContain('flex-wrap');
    expect(controlsRow?.className).toContain('w-full');
    expect(manageButton.className).toContain('ml-auto');
  });

  it('shows readiness tags for songs missing audio and/or segments', async () => {
    const mixedPlaylist: Playlist = {
      ...playlist,
      songs: [
        playlist.songs[0],
        { ...playlist.songs[1], audioUrl: '' },
        {
          ...playlist.songs[1],
          id: 'song-3',
          title: 'Gamma',
          audioUrl: 'https://example.com/gamma.mp3',
          segments: [],
        },
      ],
    };

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={mixedPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1')).toBeInTheDocument();
    });

    expect(screen.getByTestId('playlist-practice-song-song-2')).toBeInTheDocument();
    expect(screen.getByTestId('playlist-practice-song-song-3')).toBeInTheDocument();

    expect(screen.getByTestId('playlist-practice-song-song-2-readiness-part-audio')).toHaveAttribute('aria-label', 'Part audio missing');
    expect(screen.getByTestId('playlist-practice-song-song-2-readiness-blend-audio')).toHaveAttribute('aria-label', 'Blend audio missing');
    expect(screen.getByTestId('playlist-practice-song-song-2-readiness-segments')).toHaveAttribute('aria-label', 'Lyrics and sections present');
    expect(screen.getByTestId('playlist-practice-song-song-3-readiness-part-audio')).toHaveAttribute('aria-label', 'Part audio present');
    expect(screen.getByTestId('playlist-practice-song-song-3-readiness-segments')).toHaveAttribute('aria-label', 'Lyrics and sections missing');
  });

  it('shows blend-only audio separately in readiness', async () => {
    const blendOnlyPlaylist: Playlist = {
      ...playlist,
      songs: [
        { ...playlist.songs[0], audioUrl: '', alternateAudioUrl: 'https://example.com/blend.mp3' },
      ],
    };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={blendOnlyPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1-readiness-part-audio')).toHaveAttribute('aria-label', 'Part audio missing');
      expect(screen.getByTestId('playlist-practice-song-song-1-readiness-blend-audio')).toHaveAttribute('aria-label', 'Blend audio present');
    });
  });

  it('shows both readiness tags when both audio and segments are missing', async () => {
    const notReadyPlaylist: Playlist = {
      ...playlist,
      songs: [
        { ...playlist.songs[0], audioUrl: '', segments: [] },
      ],
    };
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 0 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={notReadyPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1')).toBeInTheDocument();
    });

    expect(screen.getByTestId('playlist-practice-song-song-1-readiness-part-audio')).toHaveAttribute('aria-label', 'Part audio missing');
    expect(screen.getByTestId('playlist-practice-song-song-1-readiness-blend-audio')).toHaveAttribute('aria-label', 'Blend audio missing');
    expect(screen.getByTestId('playlist-practice-song-song-1-readiness-segments')).toHaveAttribute('aria-label', 'Lyrics and sections missing');
  });

  it('opens the full lyric player, starts playback, and uses the Hands Free viewport on mode entry', async () => {
    const play = vi.fn();
    const pause = vi.fn();
    const seek = vi.fn();
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });

    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(() => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 12000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: playlist.songs[0].audioUrl,
        currentSrc: playlist.songs[0].audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause,
      seek,
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    const { rerender } = render(
      <PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />
    );

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));

    await waitFor(() => {
      expect(play).toHaveBeenCalledWith(0, Number.POSITIVE_INFINITY);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    });
    expect(screen.getByTestId('playlist-listen-full-display')).toBeInTheDocument();
    expect(screen.getByTestId('segment-lyric-text')).toHaveTextContent('Alpha line');

    fireEvent.click(screen.getByTestId('audio-play-pause'));

    expect(play).toHaveBeenCalledTimes(2);
    expect(play).toHaveBeenCalledWith(0, 12000);

    rerender(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    expect(play).toHaveBeenCalledTimes(2);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: originalScrollIntoView,
    });
  });

  it('skips songs without audio before starting the full lyric player', async () => {
    const play = vi.fn();

    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 12000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));

    const mixedPlaylist: Playlist = {
      ...playlist,
      songs: [
        { ...playlist.songs[0], audioUrl: '' },
        { ...playlist.songs[1], audioUrl: '/audio/song-2/beta.mp3' },
      ],
    };

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={mixedPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));

    await waitFor(() => {
      expect(screen.getByTestId('song-title')).toHaveTextContent('Beta');
      expect(screen.getByTestId('segment-lyric-text')).toHaveTextContent('Beta line');
    });

    fireEvent.click(screen.getByTestId('audio-play-pause'));

    expect(play).toHaveBeenCalledWith(0, 12000);
  });

  it('advances to the next playable song when the current song ends', async () => {
    let started = false;
    const play = vi.fn(() => {
      started = true;
    });
    let endedCount = 0;

    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: started && endedCount === 0,
      isReady: true,
      currentMs: endedCount === 0 ? 11000 : 0,
      durationMs: 12000,
      endedCount,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: endedCount > 0 ? 'ended' : 'playing',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    const onExit = vi.fn();
    const view = render(<PlaylistPracticeView playlist={playlist} userId="user-1" onExit={onExit} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));
    fireEvent.click(screen.getByTestId('audio-play-pause'));

    expect(screen.getByTestId('song-title')).toHaveTextContent('Alpha');

    endedCount = 1;
    view.rerender(<PlaylistPracticeView playlist={playlist} userId="user-2" onExit={onExit} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByTestId('song-title')).toHaveTextContent('Beta');
      expect(play).toHaveBeenLastCalledWith(0, Number.POSITIVE_INFINITY);
    });

    endedCount = 2;
    view.rerender(<PlaylistPracticeView playlist={playlist} userId="user-3" onExit={onExit} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(onExit).toHaveBeenCalledTimes(1);
    });
  });

  it('refreshes stale playlist song readiness from playlist detail in the background', async () => {
    const stalePlaylist: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          audioUrl: '',
          segments: [],
        },
      ],
    };
    const freshPlaylist: Playlist = {
      ...stalePlaylist,
      songs: [
        {
          ...stalePlaylist.songs[0],
          audioUrl: 'https://example.com/fresh-alpha.mp3',
          segments: playlist.songs[0].segments,
        },
      ],
    };

    const cache = {
      match: vi.fn().mockResolvedValue(undefined),
      put: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: {
        open: vi.fn().mockResolvedValue(cache),
      },
    });

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 67 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(freshPlaylist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={stalePlaylist} userId="user-1" onExit={() => undefined} onSelectSong={() => undefined} />);

    expect(screen.getByTestId('playlist-practice-song-song-1-readiness-part-audio')).toHaveAttribute('aria-label', 'Part audio missing');
    expect(screen.getByTestId('playlist-practice-song-song-1-readiness-segments')).toHaveAttribute('aria-label', 'Lyrics and sections missing');

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1-readiness-part-audio')).toHaveAttribute('aria-label', 'Part audio present');
      expect(screen.getByTestId('playlist-practice-song-song-1-readiness-segments')).toHaveAttribute('aria-label', 'Lyrics and sections present');
    });

    expect(cache.put).toHaveBeenCalled();
  });

  it('uses direct playable audio URLs for listen mode playback', async () => {
    const useAudioPlayerSpy = vi.spyOn(audioPlayerHook, 'useAudioPlayer');

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    const firstView = render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));

    await waitFor(() => {
      expect(useAudioPlayerSpy.mock.calls.some(([audioUrl]) => audioUrl === 'https://example.com/alpha.mp3')).toBe(true);
    });

    firstView.unmount();

    const r2Playlist: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          audioUrl: 'https://pub-example.r2.dev/audio/song-1/test.mp3',
        },
      ],
    };

    render(<PlaylistPracticeView playlist={r2Playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));

    await waitFor(() => {
      expect(useAudioPlayerSpy.mock.calls.some(([audioUrl]) => audioUrl === 'https://pub-example.r2.dev/audio/song-1/test.mp3')).toBe(true);
    });
  });

  it('uses preferred blend audio for listen playback and falls back to part audio', async () => {
    const useAudioPlayerSpy = vi.spyOn(audioPlayerHook, 'useAudioPlayer');
    const mixedAudioPlaylist: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          alternateAudioUrl: 'https://example.com/alpha-blend.mp3',
        },
        playlist.songs[1],
      ],
    };

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(
      <PlaylistPracticeView
        playlist={mixedAudioPlaylist}
        preferredAudioVersion="blend"
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));

    await waitFor(() => {
      expect(useAudioPlayerSpy.mock.calls.some(([audioUrl]) => audioUrl === 'https://example.com/alpha-blend.mp3')).toBe(true);
    });

    expect(screen.getByTestId('playlist-listen-full-display')).toBeInTheDocument();
  });

  it('keeps listen playback position when switching between part and blend audio', async () => {
    let started = false;
    const play = vi.fn(() => {
      started = true;
    });
    const pause = vi.fn(() => {
      started = false;
    });
    const seek = vi.fn();
    const useAudioPlayerSpy = vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: started,
      isReady: true,
      currentMs: started ? 4200 : 0,
      durationMs: 12000,
      endedCount: 0,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: true,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'playing',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause,
      seek,
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));
    const mixedAudioPlaylist: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          alternateAudioUrl: 'https://example.com/alpha-blend.mp3',
        },
      ],
    };
    let preferredAudioVersion: 'part' | 'blend' = 'part';
    const onPreferredAudioVersionChange = vi.fn((version: 'part' | 'blend') => {
      preferredAudioVersion = version;
    });

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    const view = render(
      <PlaylistPracticeView
        playlist={mixedAudioPlaylist}
        userId="user-1"
        preferredAudioVersion={preferredAudioVersion}
        onPreferredAudioVersionChange={onPreferredAudioVersionChange}
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));
    await waitFor(() => {
      expect(play).toHaveBeenCalledWith(0, Number.POSITIVE_INFINITY);
    });

    view.rerender(
      <PlaylistPracticeView
        playlist={mixedAudioPlaylist}
        userId="user-2"
        preferredAudioVersion={preferredAudioVersion}
        onPreferredAudioVersionChange={onPreferredAudioVersionChange}
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    window.localStorage.setItem('practice-control-explainer:blend', 'seen');
    fireEvent.click(screen.getByTestId('practice-audio-version-blend'));
    expect(onPreferredAudioVersionChange).toHaveBeenCalledWith('blend');

    view.rerender(
      <PlaylistPracticeView
        playlist={mixedAudioPlaylist}
        preferredAudioVersion={preferredAudioVersion}
        onPreferredAudioVersionChange={onPreferredAudioVersionChange}
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    await waitFor(() => {
      expect(useAudioPlayerSpy.mock.calls.some(([audioUrl]) => audioUrl === 'https://example.com/alpha-blend.mp3')).toBe(true);
      expect(seek).toHaveBeenCalledWith(4200);
      expect(play).toHaveBeenLastCalledWith(4200, 12000);
    });
  });

  it('does not fall back to the proxy URL when direct listen playback reports an error', async () => {
    const useAudioPlayerSpy = vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 12000,
      playbackRate: 1,
      playbackError: audioUrl.startsWith('https://') ? 'Unable to load audio' : null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));

    const fallbackPlaylist: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          audioUrl: 'https://cantare-audio.r2.dev/users/default/audio/song-1/test%20file.mp3',
        },
      ],
    };

    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={fallbackPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-listen'));

    await waitFor(() => {
      const args = useAudioPlayerSpy.mock.calls.map((call) => String(call[0]));
      expect(args).toContain('https://cantare-audio.r2.dev/users/default/audio/song-1/test%20file.mp3');
      expect(args).not.toContain('/api/audio/users/default/audio/song-1/test%20file.mp3');
    });
  });

  it('places mastery label inside the bar at 10% or higher and outside when below 10%', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1')).toBeInTheDocument();
    });

    const insideLabel = screen.getByTestId('playlist-practice-mastery-label-song-1');
    expect(insideLabel).toHaveTextContent('91%');
    expect(insideLabel.className).toContain('text-white');
    expect(screen.getByTestId('playlist-practice-mastery-fill-song-1')).toHaveStyle({
      backgroundColor: 'rgb(95, 87, 231)',
    });

    const outsideLabel = screen.getByTestId('playlist-practice-mastery-label-song-2');
    expect(outsideLabel).toHaveTextContent('7%');
    expect(outsideLabel.className).toContain('text-gray-700');
    expect(screen.getByTestId('playlist-practice-mastery-fill-song-2')).toHaveStyle({
      backgroundColor: 'rgb(243, 242, 253)',
    });
  });

  it('shows clean local-only progress on guest shared playlist cards', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ score: 67 }) }) as unknown as typeof fetch;
    const ownerProgressPlaylist: Playlist = {
      ...playlist,
      songs: playlist.songs.map((song, index) => ({
        ...song,
        masteryPercent: index === 0 ? 91 : 40,
        lastPracticedAt: index === 0 ? '2026-05-18T00:00:00.000Z' : '2026-05-23T00:00:00.000Z',
      })),
    };

    render(
      <PlaylistPracticeView
        playlist={ownerProgressPlaylist}
        persistProgress={false}
        progressStorage="local"
        revalidatePlaylist={false}
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1')).toBeInTheDocument();
    });

    expect(screen.getByTestId('playlist-practice-mastery-label-song-1')).toHaveTextContent('0%');
    expect(screen.getByTestId('playlist-practice-mastery-label-song-2')).toHaveTextContent('0%');
    expect(screen.getByTestId('playlist-practice-song-song-1')).toHaveTextContent('Not practiced yet');
    expect(screen.getByTestId('playlist-practice-song-song-2')).toHaveTextContent('Not practiced yet');
  });

  it('plays every Hands Free pass in playlist order with preroll and continues across songs', async () => {
    const firstSong = {
      ...playlist.songs[0],
      segments: [5, 4, 3, 2, 1, undefined].map((_, index) => ({
        ...playlist.songs[0].segments[0],
        id: `hands-free-${index}`,
        label: `Segment ${index + 1}`,
        order: index,
        startMs: 1000 + index * 3000,
        endMs: 3000 + index * 3000,
      })),
    };
    const secondSong = {
      ...playlist.songs[1],
      segments: [{ ...playlist.songs[1].segments[0], startMs: 11000, endMs: 13000 }],
    };
    const savedPlaylist = { ...playlist, songs: [{ ...firstSong, segments: [...firstSong.segments].reverse() }, secondSong] };
    const ratings = [5, 4, 3, 2, 1].map((rating, index) => ({
      id: `rating-${index}`,
      segmentId: firstSong.segments[index].id,
      rating,
      ratedAt: '2026-01-01T00:00:00.000Z',
    }));
    let loadRatings!: () => void;
    let failSecondSongRatings = false;
    const ratingsLoaded = new Promise<void>((resolve) => { loadRatings = resolve; });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const runtimeLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/hands-free-diagnostics') {
        const headers = new Headers(init?.headers);
        headers.set('origin', 'https://cantare.test');
        return uploadHandsFreeDiagnostics(new Request(`https://cantare.test${url}`, { ...init, headers }));
      }
      if (url.endsWith('/ratings')) await ratingsLoaded;
      if (failSecondSongRatings && url.endsWith('/song-2/ratings')) return new Response(null, { status: 503 });
      const songRatings = url.includes('/song-1/') ? ratings : [{ ...ratings[1], segmentId: secondSong.segments[0].id }];
      return new Response(JSON.stringify({ ratings: songRatings }), { status: 200 });
    }));

    const { plays, audioInstances } = mockPlaylistAudio();

    const props = { revalidatePlaylist: false, onExit: vi.fn(), onSelectSong: vi.fn() };
    const view = render(<PlaylistPracticeView {...props} playlist={savedPlaylist} />);
    fireEvent.click(screen.getByTestId('playlist-mode-auto'));
    expect(plays).toEqual([]);
    await act(async () => { loadRatings(); });

    const expected = [
      [firstSong.audioUrl, 0, 3000],
      [firstSong.audioUrl, 3000, 6000], [firstSong.audioUrl, 1000, 6000],
      [firstSong.audioUrl, 6000, 9000], [firstSong.audioUrl, 4000, 9000], [firstSong.audioUrl, 4000, 9000],
      [firstSong.audioUrl, 9000, 12000], [firstSong.audioUrl, 7000, 12000], [firstSong.audioUrl, 7000, 12000],
      [firstSong.audioUrl, 12000, 15000], [firstSong.audioUrl, 10000, 15000], [firstSong.audioUrl, 10000, 15000],
      [firstSong.audioUrl, 15000, 18000], [firstSong.audioUrl, 13000, 18000], [firstSong.audioUrl, 13000, 18000],
      [secondSong.audioUrl, 8000, 13000], [secondSong.audioUrl, 8000, 13000],
    ] as const;

    for (const [index, [src, startMs, endMs]] of expected.entries()) {
      await waitFor(() => expect(plays).toHaveLength(index + 1));
      expect(plays[index]).toEqual([src, startMs]);
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      const media = audioInstances[audioInstances.length - 1];

      if (index === 5) {
        expect(runtimeLog).not.toHaveBeenCalled();
        online.mockReturnValue(true);
        await act(async () => { window.dispatchEvent(new Event('online')); });
      }

      if (index === 2) {
        // A refresh must not move the current segment to a different place in the run.
        failSecondSongRatings = true;
        view.rerender(<PlaylistPracticeView {...props} playlist={{
          ...savedPlaylist,
          songs: [secondSong, firstSong],
        }} />);
        act(() => {
          const start = media.currentTime;
          media.seeking = true;
          media.currentTime = endMs / 1000;
          media.dispatchEvent(new Event('timeupdate'));
          media.currentTime = start;
          media.seeking = false;
          media.dispatchEvent(new Event('pause')); // Queued by the previous pass.
        });
        expect(plays).toHaveLength(index + 1);
        expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      }

      act(() => {
        media.currentTime = (endMs - 100) / 1000;
        media.dispatchEvent(new Event('timeupdate'));
      });
      expect(plays).toHaveLength(index + 1);
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();

      await act(async () => {
        media.currentTime = endMs / 1000;
        if (index === expected.length - 1) {
          media.ended = true;
          media.paused = true;
          media.dispatchEvent(new Event('ended'));
        } else if (index === 3) {
          // Some players report the boundary through a pause before a time update.
          media.paused = true;
          media.dispatchEvent(new Event('pause'));
        } else if (index === 4) {
          // The media clock reached the boundary, but no event reached the page.
          online.mockReturnValue(false);
          return;
        } else {
          media.dispatchEvent(new Event('timeupdate'));
          media.dispatchEvent(new Event('ended')); // Late event must not count a second time.
        }
      });
    }

    expect(fetch).toHaveBeenCalledWith('/api/hands-free-diagnostics', expect.objectContaining({
      body: expect.stringContaining('"online":false'),
    }));
    expect(runtimeLog).toHaveBeenCalledWith('hands-free-diagnostics', expect.stringContaining('"reason":"boundary-event-missing"'));
    expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Playlist complete.');
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(plays).toHaveLength(expected.length);
  }, 15_000);

  it('uses ratings recovered by the song card and distinguishes unavailable ratings from unrated segments', async () => {
    const [firstSong, secondSong] = playlist.songs;
    const recoveredSong = {
      ...firstSong,
      segments: [0, 1, 2].map((index) => ({
        ...firstSong.segments[0],
        id: `segment-${index}`,
        order: index,
        startMs: index * 5000,
        endMs: index * 5000 + 1000,
      })),
    };
    const ratings = [5, 4].map((rating, index) => ({
      id: `rating-${index}`,
      segmentId: recoveredSong.segments[index].id,
      rating,
      ratedAt: '2026-01-01T00:00:00.000Z',
    }));
    const fetchRatings = vi.fn()
      .mockImplementationOnce(() => new Response(null, { status: 503 }))
      .mockImplementation(() => Response.json({ ratings }));
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith('/song-1/ratings')) return fetchRatings();
      if (url.endsWith('/song-2/ratings')) return new Response(null, { status: 503 });
      return Response.json({ score: 0 });
    }));
    const { plays, audioInstances } = mockPlaylistAudio();
    await act(async () => {
      render(<PlaylistPracticeView
        playlist={{ ...playlist, songs: [recoveredSong, secondSong] }}
        revalidatePlaylist={false}
        onExit={vi.fn()}
        onSelectSong={vi.fn()}
      />);
    });
    expect(fetchRatings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    const passes = [
      [firstSong.audioUrl, 0, 1000],
      [firstSong.audioUrl, 2000, 6000], [firstSong.audioUrl, 2000, 6000],
      [firstSong.audioUrl, 7000, 11000], [firstSong.audioUrl, 7000, 11000], [firstSong.audioUrl, 7000, 11000],
      [secondSong.audioUrl, 0, 1000],
    ] as const;
    for (const [index, [src, startMs, endMs]] of passes.entries()) {
      await waitFor(() => expect(plays).toHaveLength(index + 1));
      expect(plays[index]).toEqual([src, startMs]);
      await waitFor(() => expect(screen.queryByTestId('ratings-loading-skeleton')).not.toBeInTheDocument());
      const expectedRating = [5, 4, 4][index];
      if (expectedRating) {
        expect(screen.getByRole('button', { name: `Rate ${expectedRating}` })).toHaveAttribute('aria-pressed', 'true');
      }
      const media = audioInstances[audioInstances.length - 1];
      await act(async () => {
        media.currentTime = endMs / 1000;
        media.dispatchEvent(new Event('timeupdate'));
      });
    }
    expect(plays).toHaveLength(passes.length);
    expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Playlist complete.');
  });

  it('keeps the second song playing through its first segment handoff after a song skip', async () => {
    const first = { ...playlist.songs[1].segments[0], endMs: 23_000 };
    const second = { ...first, id: 'seg-3', label: 'Section 2', order: 1, startMs: 24_000, endMs: 47_000 };
    const secondSong = { ...playlist.songs[1], segments: [first, second] };
    const ratings = [first, second].map((segment) => ({
      id: `rating-${segment.id}`,
      segmentId: segment.id,
      rating: 5,
      ratedAt: '2026-01-01T00:00:00.000Z',
    }));
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ ratings }), { status: 200 })
    ));
    const { plays, pauses, audioInstances } = mockPlaylistAudio();
    render(<PlaylistPracticeView
      playlist={{ ...playlist, songs: [playlist.songs[0], secondSong] }}
      revalidatePlaylist={false}
      onExit={vi.fn()}
      onSelectSong={vi.fn()}
    />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));
    await waitFor(() => expect(plays).toEqual([[playlist.songs[0].audioUrl, 0]]));
    fireEvent.keyDown(window, { key: 'p' });
    await waitFor(() => expect(plays).toHaveLength(2));
    expect(plays[1]).toEqual([secondSong.audioUrl, 0]);
    expect(audioInstances).toHaveLength(1);
    const media = audioInstances[0];

    await act(async () => {
      media.currentTime = 23;
      media.dispatchEvent(new Event('timeupdate'));
    });
    await waitFor(() => expect(plays).toHaveLength(3));
    expect(plays[2]).toEqual([secondSong.audioUrl, 23_000]);
    expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Section 2');
    expect(pauses).toEqual([]);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();

    await act(async () => {
      media.currentTime = 47;
      media.dispatchEvent(new Event('timeupdate'));
    });
    expect(pauses).toEqual([[secondSong.audioUrl, 47_000]]);
    expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Playlist complete.');
  });

  it('plays unrated Auto Drill segments three times and advances on a high rating', async () => {
    const play = vi.fn();
    let latestAudioOptions: { onRangeEnd?: () => void } | undefined;
    const audioState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(((_audioUrl: string, _factory?: unknown, options?: { onRangeEnd?: () => void }) => {
      latestAudioOptions = options;
      return audioState;
    }) as typeof audioPlayerHook.useAudioPlayer);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.method === 'POST' && url.includes('/api/songs/song-2/ratings')) {
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 67 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(play).toHaveBeenCalledWith(0, 1000);
    });
    expect(screen.getByTestId('practice-prev-segment')).toBeDisabled();
    expect(screen.getByTestId('practice-next-segment')).not.toBeDisabled();
    expect(screen.queryByTestId('audio-skip-back')).not.toBeInTheDocument();

    for (let expectedPlayCount = 2; expectedPlayCount <= 3; expectedPlayCount += 1) {
      act(() => {
        latestAudioOptions?.onRangeEnd?.();
      });

      await waitFor(() => {
        expect(play).toHaveBeenCalledTimes(expectedPlayCount);
      });
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Alpha');
      expect(screen.getByTestId('auto-drill-live')).not.toHaveTextContent('Rate your recall from 1 to 5.');
    }

    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Beta');
      expect(play).toHaveBeenCalledTimes(4);
    });

    fireEvent.click(screen.getByTestId('rating-button-5'));
    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Rated 5.');
    });
    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Playlist complete.');
    });
    await waitFor(() => {
      expect(screen.getByTestId('playlist-practice-song-song-1')).toBeInTheDocument();
    }, { timeout: 2000 }); // Includes the rating save, review check, and completion redirect.
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => {
        const [input, init] = call;
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        return url === '/api/songs/song-2/ratings' && init?.method === 'POST';
      })).toBe(true);
    });
  });

  it('starts Hands Free in the currently displayed playlist order', async () => {
    const play = vi.fn();
    const audioState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockReturnValue(audioState);

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 67 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-sort-toggle'));
    fireEvent.click(screen.getByTestId('playlist-sort-memory-score'));

    expect(screen.getAllByTestId(/^playlist-practice-song-song-[12]$/).map((card) => card.textContent)).toEqual([
      expect.stringContaining('Beta'),
      expect.stringContaining('Alpha'),
    ]);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Beta');
      expect(play).toHaveBeenCalledWith(0, 1000);
    });
  });

  it('prefetches the next song audio into the shared audio cache during Hands Free playback', async () => {
    const cache = {
      match: vi.fn().mockResolvedValue(undefined),
      put: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: { open: vi.fn().mockResolvedValue(cache) },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response('audio', { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockReturnValue({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    });

    render(
      <PlaylistPracticeView
        playlist={playlist}
        persistProgress={false}
        revalidatePlaylist={false}
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => expect(cache.put).toHaveBeenCalledTimes(1));
    const prefetchedRequest = cache.put.mock.calls[0][0] as Request;
    expect(prefetchedRequest.url).toBe('https://example.com/beta.mp3');
  });

  it('repeats a rating-2 Auto Drill segment three total plays before advancing', async () => {
    const play = vi.fn();
    let latestAudioOptions: { onRangeEnd?: () => void } | undefined;
    const audioState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(((_audioUrl: string, _factory?: unknown, options?: { onRangeEnd?: () => void }) => {
      latestAudioOptions = options;
      return audioState;
    }) as typeof audioPlayerHook.useAudioPlayer);

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 67 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(play).toHaveBeenCalledWith(0, 1000);
    });

    fireEvent.keyDown(window, { key: '2' });

    for (let expectedPlayCount = 2; expectedPlayCount <= 3; expectedPlayCount += 1) {
      act(() => {
        latestAudioOptions?.onRangeEnd?.();
      });

      await waitFor(() => {
        expect(play).toHaveBeenCalledTimes(expectedPlayCount);
      });
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Alpha');
    }

    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Beta');
      expect(play).toHaveBeenCalledTimes(4);
    });
  });

  it('advances through adjacent and overlapping Hands Free segments without replaying their lead-in', async () => {
    const oneSongPlaylist: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          segments: [
            {
              id: 'song-1-seg-1',
              songId: 'song-1',
              order: 0,
              label: 'First',
              lyricText: 'First line',
              startMs: 4000,
              endMs: 5000,
            },
            {
              id: 'song-1-seg-2',
              songId: 'song-1',
              order: 1,
              label: 'Second',
              lyricText: 'Second line',
              startMs: 5000,
              endMs: 6000,
            },
            {
              id: 'song-1-seg-3',
              songId: 'song-1',
              order: 2,
              label: 'Third',
              lyricText: 'Third line',
              startMs: 5900,
              endMs: 7000,
            },
          ],
        },
      ],
    };
    const play = vi.fn();
    let latestAudioOptions: { onRangeEnd?: () => void } | undefined;
    const audioState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(((_audioUrl: string, _factory?: unknown, options?: { onRangeEnd?: () => void }) => {
      latestAudioOptions = options;
      return audioState;
    }) as typeof audioPlayerHook.useAudioPlayer);

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/song-1/ratings')) {
        return {
          ok: true,
          json: async () => ({
            ratings: [
              { id: 'rating-1', segmentId: 'song-1-seg-1', rating: 5, ratedAt: '2026-01-01T00:00:00.000Z' },
              { id: 'rating-2', segmentId: 'song-1-seg-2', rating: 5, ratedAt: '2026-01-01T00:00:00.000Z' },
              { id: 'rating-3', segmentId: 'song-1-seg-3', rating: 4, ratedAt: '2026-01-01T00:00:00.000Z' },
            ],
          }),
        } as Response;
      }
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 93 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(oneSongPlaylist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={oneSongPlaylist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));
    await waitFor(() => {
      const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
      expect(fetchMock.mock.calls.some(([input]) => input === '/api/songs/song-1/ratings')).toBe(true);
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('First');
      expect(play).toHaveBeenCalledWith(1000, 5000);
    });

    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Second');
      expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Playing Second.');
      expect(play).toHaveBeenCalledWith(5000, 6000);
      expect(play).toHaveBeenCalledTimes(2);
    });

    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Third');
      expect(play).toHaveBeenCalledWith(5900, 7000);
      expect(play).toHaveBeenCalledTimes(3);
    });
  });

  it('keeps hands-free Auto Drill silent', async () => {
    const speak = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel: vi.fn(),
        speak,
      },
    });
    const play = vi.fn();
    let latestAudioOptions: { onRangeEnd?: () => void } | undefined;
    const audioState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(((_audioUrl: string, _factory?: unknown, options?: { onRangeEnd?: () => void }) => {
      latestAudioOptions = options;
      return audioState;
    }) as typeof audioPlayerHook.useAudioPlayer);

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 67 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(play).toHaveBeenCalledWith(0, 1000);
    });

    expect(speak).not.toHaveBeenCalled();
    expect(screen.queryByTestId('auto-drill-voice-toggle')).not.toBeInTheDocument();

    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(play).toHaveBeenCalledTimes(2);
    });
    expect(speak).not.toHaveBeenCalled();
  });

  it('uses card arrows for Auto Drill navigation and restarts the target card loop count', async () => {
    const play = vi.fn();
    let latestAudioOptions: { onRangeEnd?: () => void } | undefined;
    const audioState = {
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(((_audioUrl: string, _factory?: unknown, options?: { onRangeEnd?: () => void }) => {
      latestAudioOptions = options;
      return audioState;
    }) as typeof audioPlayerHook.useAudioPlayer);

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1/knowledge')) {
        return { ok: true, json: async () => ({ score: 67 }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Alpha');
      expect(play).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('practice-prev-segment')).toBeDisabled();
    fireEvent.click(screen.getByTestId('practice-next-segment'));

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Beta');
      expect(play).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId('practice-prev-segment')).not.toBeDisabled();
    expect(screen.getByTestId('practice-next-segment')).toBeDisabled();

    fireEvent.click(screen.getByTestId('practice-prev-segment'));

    let playsAfterReturning = 0;
    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Alpha');
      expect(play.mock.calls.length).toBeGreaterThanOrEqual(3);
    });
    playsAfterReturning = play.mock.calls.length;

    act(() => {
      latestAudioOptions?.onRangeEnd?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-current-segment')).toHaveTextContent('Alpha');
      expect(play).toHaveBeenCalledTimes(playsAfterReturning + 1);
    });
  });

  it('continues Auto Drill when speech synthesis never reports completion', async () => {
    vi.useFakeTimers();
    class MockSpeechSynthesisUtterance {
      text: string;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(text: string) {
        this.text = text;
      }
    }

    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: MockSpeechSynthesisUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance);
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel: vi.fn(),
        speak: vi.fn(),
      },
    });

    const play = vi.fn();
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({ score: 67 }) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    try {
      fireEvent.click(screen.getByTestId('playlist-mode-auto'));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
      });

      expect(play).toHaveBeenCalledWith(0, 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues Auto Drill when speech synthesis is denied by the browser', async () => {
    class MockSpeechSynthesisUtterance {
      text: string;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(text: string) {
        this.text = text;
      }
    }

    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: MockSpeechSynthesisUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance);
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel: vi.fn(),
        speak: vi.fn(() => {
          throw new Error('The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.');
        }),
      },
    });

    const play = vi.fn();
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play,
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({ score: 67 }) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(screen.getByTestId('auto-drill-live')).toHaveTextContent('Playing Section 1.');
      expect(play).toHaveBeenCalledWith(0, 1000);
    });
    expect(screen.getByTestId('auto-drill-live')).not.toHaveTextContent('request is not allowed');
  });

  it('sanitizes mobile permission errors shown in the Auto Drill warning banner', () => {
    const rawPermissionMessage =
      'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.';

    const warning = getAutoDrillPlaybackWarning(rawPermissionMessage);

    expect(warning).toContain('Automatic audio is blocked');
    expect(warning).not.toContain('request is not allowed');
  });

  it('retries Hands Free with alternate audio when the preferred recording fails', async () => {
    const onPreferredAudioVersionChange = vi.fn();
    const playlistWithAlternate: Playlist = {
      ...playlist,
      songs: [
        {
          ...playlist.songs[0],
          alternateAudioUrl: 'https://example.com/alpha-blend.mp3',
        },
      ],
    };

    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation((audioUrl: string) => ({
      isPlaying: false,
      isReady: false,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: audioUrl.endsWith('alpha.mp3') ? 'Unable to load audio (code 4)' : null,
      debugInfo: {
        src: audioUrl,
        currentSrc: audioUrl,
        readyState: 0,
        networkState: 3,
        preload: 'metadata',
        hasUserPlayIntent: true,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'error',
        lastEventAt: new Date().toISOString(),
        playAttempts: 1,
        errorCode: 4,
        errorMessage: null,
      },
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlistWithAlternate), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({ score: 67 }) } as Response;
    }) as unknown as typeof fetch;

    render(
      <PlaylistPracticeView
        playlist={playlistWithAlternate}
        preferredAudioVersion="part"
        onPreferredAudioVersionChange={onPreferredAudioVersionChange}
        onExit={() => undefined}
        onSelectSong={() => undefined}
      />
    );

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));

    await waitFor(() => {
      expect(onPreferredAudioVersionChange).toHaveBeenCalledWith('blend');
    }, { timeout: 3000 });
    expect(screen.getByTestId('auto-drill-playback-warning')).toHaveTextContent(
      'Part audio could not load. Retrying with Blend audio.'
    );
  });

  it('exits Auto Drill with Escape', async () => {
    vi.spyOn(audioPlayerHook, 'useAudioPlayer').mockImplementation(() => ({
      isPlaying: false,
      isReady: true,
      currentMs: 0,
      durationMs: 30000,
      playbackRate: 1,
      playbackError: null,
      debugInfo: {
        src: '',
        currentSrc: '',
        readyState: 4,
        networkState: 1,
        preload: 'metadata',
        hasUserPlayIntent: false,
        pendingSeekMs: null,
        pendingEndMs: 0,
        lastEvent: 'init',
        lastEventAt: new Date().toISOString(),
        playAttempts: 0,
        errorCode: null,
        errorMessage: null,
      },
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setPlaybackEndMs: vi.fn(),
      setPlaybackRate: vi.fn(),
    }));
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/songs/') && url.includes('/ratings')) {
        return { ok: true, json: async () => ({ ratings: [] }) } as Response;
      }
      if (url.includes('/api/playlists/playlist-1')) {
        return new Response(JSON.stringify(playlist), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return { ok: true, json: async () => ({ score: 67 }) } as Response;
    }) as unknown as typeof fetch;

    render(<PlaylistPracticeView playlist={playlist} onExit={() => undefined} onSelectSong={() => undefined} />);

    fireEvent.click(screen.getByTestId('playlist-mode-auto'));
    await waitFor(() => expect(screen.getByTestId('playlist-auto-drill')).toBeInTheDocument());
    expect(screen.getByTestId('auto-drill-practice-surface').className).toContain('min-h-0');
    expect(screen.getByTestId('auto-drill-practice-surface').className).not.toContain('min-h-[720px]');
    expect(screen.getByTestId('segment-lyric-text')).toHaveStyle({ fontSize: 'clamp(2rem, 7vw, 4.5rem)' });
    expect(screen.getByTestId('audio-unified-timeline')).toBeInTheDocument();
    expect(screen.getByTestId('practice-main')).toHaveStyle({
      paddingBottom: 'calc(3.75rem + env(safe-area-inset-bottom))',
    });

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.getByTestId('playlist-song-grid')).toBeInTheDocument();
    });
  });
});
