import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAudioPlayer } from './useAudioPlayer';

const makeAudioStub = () => {
  const listeners: Record<string, Array<() => void>> = {};
  const buffered = {
    length: 0,
    end: vi.fn().mockReturnValue(0),
  };
  const stub = {
    src: '',
    currentTime: 0,
    duration: 12,
    playbackRate: 1,
    preload: 'none',
    readyState: 0,
    networkState: 1,
    paused: true,
    seeking: false,
    buffered,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    load: vi.fn(),
    addEventListener: vi.fn((event: string, cb: () => void) => {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(cb);
    }),
    removeEventListener: vi.fn(),
    emit: (event: string) => {
      if (event === 'play') stub.paused = false;
      if (event === 'pause' || event === 'ended') stub.paused = true;
      (listeners[event] || []).forEach((cb) => cb());
    },
  };
  return stub;
};

let stub: ReturnType<typeof makeAudioStub>;
let factory: (url: string) => HTMLAudioElement;

beforeEach(() => {
  stub = makeAudioStub();
  factory = vi.fn().mockReturnValue(stub) as unknown as (url: string) => HTMLAudioElement;
});

describe('useAudioPlayer', () => {
  it('rewinds a buffered repeat without pausing and recovers from an unexpected pause offline', async () => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const repeatRange = { startMs: 2000, endMs: 6000 };
      const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { repeatRange }));
      stub.readyState = 4;
      await act(async () => result.current.play(0, 6000));
      act(() => {
        stub.emit('play');
        stub.currentTime = 6;
        stub.emit('timeupdate');
      });
      expect(stub.currentTime).toBe(2);
      expect(stub.pause).not.toHaveBeenCalled();
      expect(stub.play).toHaveBeenCalledTimes(1);
      expect(result.current.isPlaying).toBe(true);
      expect(result.current.endedCount).toBe(0);

      // Some players pause after a rewind even with a fully ready buffer.
      act(() => {
        stub.currentTime = 2.12;
        stub.emit('pause');
        vi.advanceTimersByTime(250);
      });
      await act(async () => vi.advanceTimersByTime(1500));
      expect(stub.play).toHaveBeenCalledTimes(2);
      expect(stub.currentTime).toBe(2.12);

      act(() => result.current.pause());
      act(() => vi.advanceTimersByTime(15_000));
      expect(stub.pause).toHaveBeenCalledTimes(1);
      expect(stub.play).toHaveBeenCalledTimes(2);
    } finally {
      online.mockRestore();
      vi.useRealTimers();
    }
  });

  it('plays from the repeat lead-in again when the recording itself ends', async () => {
    const onRangeEnd = vi.fn();
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, {
      repeatRange: { startMs: 3000, endMs: 12_000 },
      onRangeEnd,
    }));
    await act(async () => result.current.play(3000, 12_000));
    await act(async () => {
      stub.emit('play');
      stub.currentTime = 12;
      stub.emit('ended');
    });
    expect(stub.play).toHaveBeenCalledTimes(2);
    expect(stub.currentTime).toBe(3);
    expect(onRangeEnd).not.toHaveBeenCalled();
    expect(result.current.endedCount).toBe(0);
  });

  it('stops at the handoff deadline and reports when no next range is supplied', async () => {
    vi.useFakeTimers();
    try {
      const onRangeEnd = vi.fn(() => true);
      const onHandsFreeGlitch = vi.fn();
      const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onRangeEnd, onHandsFreeGlitch }));
      stub.readyState = 4;
      await act(async () => result.current.play(1000, 4000));
      act(() => {
        stub.emit('play');
        stub.currentTime = 4;
        stub.emit('timeupdate');
        stub.emit('timeupdate');
      });
      expect(stub.pause).not.toHaveBeenCalled();
      expect(onRangeEnd).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(250));
      expect(stub.pause).toHaveBeenCalledTimes(1);
      expect(result.current.isPlaying).toBe(false);
      expect(onHandsFreeGlitch).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'handoff-timeout', retry: false, endMs: 4000,
      }));
      expect(onRangeEnd).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a hidden playback stall once and waits for the page to return before retrying', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const onHandsFreeGlitch = vi.fn();
      const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onHandsFreeGlitch }));
      stub.readyState = 4;
      await act(async () => result.current.play(1000, 6000));
      act(() => vi.advanceTimersByTime(5000));
      expect(stub.play).toHaveBeenCalledTimes(1);
      expect(onHandsFreeGlitch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        reason: 'unexpected-pause', retry: false,
      }));

      hidden.mockReturnValue(false);
      await act(async () => vi.advanceTimersByTime(250));
      expect(stub.play).toHaveBeenCalledTimes(2);
      expect(onHandsFreeGlitch).toHaveBeenLastCalledWith(expect.objectContaining({
        reason: 'unexpected-pause', retry: true,
      }));
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('resumes a ready audio element that briefly played and paused after the Hands Free seek', async () => {
    vi.useFakeTimers();
    try {
      const onHandsFreeGlitch = vi.fn();
      const onRangeEnd = vi.fn();
      let clock = 0;
      const writeClock = vi.fn((seconds: number) => { clock = seconds; });
      Object.defineProperty(stub, 'currentTime', { get: () => clock, set: writeClock });
      const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onRangeEnd, onHandsFreeGlitch }));
      stub.readyState = 4;

      await act(async () => result.current.play(2000, 6000));
      act(() => {
        stub.emit('play');
        stub.emit('waiting');
        stub.emit('seeked');
        stub.emit('playing');
        clock = 2.16;
        stub.emit('pause');
        vi.advanceTimersByTime(250);
      });

      await act(async () => vi.advanceTimersByTime(1500));
      expect(stub.play).toHaveBeenCalledTimes(2);
      expect(writeClock).toHaveBeenCalledExactlyOnceWith(2);
      expect(onHandsFreeGlitch).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'unexpected-pause', retry: true, timeMs: 2160, endMs: 6000,
      }));
      expect(onRangeEnd).not.toHaveBeenCalled();

      act(() => {
        stub.emit('play');
        clock = 6;
        stub.emit('timeupdate');
      });
      expect(onRangeEnd).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a settled native pause paused outside the Hands Free startup window', async () => {
    vi.useFakeTimers();
    try {
      const onHandsFreeGlitch = vi.fn();
      const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onHandsFreeGlitch }));
      stub.readyState = 4;
      await act(async () => result.current.play(1000, 9000));
      act(() => {
        stub.emit('play');
        stub.emit('waiting');
        stub.emit('playing');
        stub.currentTime = 4;
        stub.emit('pause');
        vi.advanceTimersByTime(250);
      });
      await act(async () => vi.advanceTimersByTime(12_000));
      expect(stub.play).toHaveBeenCalledTimes(1);
      expect(onHandsFreeGlitch).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'unexpected-pause', retry: false, timeMs: 4000,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a stalled Hands Free pass from its last position only once and respects an app pause', async () => {
    vi.useFakeTimers();
    try {
      const onHandsFreeGlitch = vi.fn();
      const onRangeEnd = vi.fn();
      const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onRangeEnd, onHandsFreeGlitch }));
      stub.readyState = 4;
      await act(async () => result.current.play(2000, 6000));
      act(() => {
        stub.emit('play');
        stub.currentTime = 3;
        stub.readyState = 2;
        stub.emit('waiting');
        vi.advanceTimersByTime(250);
      });

      await act(async () => vi.advanceTimersByTime(12_000));
      expect(stub.play).toHaveBeenCalledTimes(2);
      expect(stub.currentTime).toBe(3);
      expect(onHandsFreeGlitch).toHaveBeenLastCalledWith(expect.objectContaining({
        reason: 'no-progress', retry: true, timeMs: 3000, endMs: 6000,
      }));

      await act(async () => vi.advanceTimersByTime(24_000));
      expect(stub.play).toHaveBeenCalledTimes(2);
      expect(onHandsFreeGlitch).toHaveBeenLastCalledWith(expect.objectContaining({ retry: false }));
      expect(onRangeEnd).not.toHaveBeenCalled();

      await act(async () => result.current.play(3000, 6000));
      act(() => {
        result.current.pause();
        vi.advanceTimersByTime(24_000);
      });
      expect(stub.play).toHaveBeenCalledTimes(3);
      expect(onHandsFreeGlitch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('initial state has isPlaying=false and currentMs=0', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
    expect(result.current.isPlaying).toBe(false);
    expect(result.current.currentMs).toBe(0);
    expect(result.current.isReady).toBe(false);
  });

  it('requests metadata on initialization', () => {
    renderHook(() => useAudioPlayer('test.mp3', factory));
    expect(stub.preload).toBe('metadata');
    expect(stub.load).toHaveBeenCalledTimes(1);
  });

  it('seek() updates currentMs', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
    act(() => {
      result.current.seek(3000);
    });
    expect(result.current.currentMs).toBe(3000);
    expect(stub.currentTime).toBe(3);
  });

  it('reads the live audio clock between timeupdate events', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
    stub.currentTime = 1.234;
    expect(result.current.currentMs).toBe(0);
    expect(result.current.getCurrentMs?.()).toBe(1234);
  });

  it('becomes ready after canplay', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
    act(() => {
      stub.readyState = 3;
      stub.emit('canplay');
    });
    expect(result.current.isReady).toBe(true);
  });

  it('reports buffering and buffered media progress', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    expect(result.current.isBuffering).toBe(true);
    expect(result.current.loadProgress).toBeNull();

    act(() => {
      stub.buffered.length = 1;
      stub.buffered.end.mockReturnValue(6);
      stub.emit('progress');
    });

    expect(result.current.loadProgress).toBe(50);

    act(() => {
      stub.readyState = 3;
      stub.emit('canplay');
    });
    expect(result.current.isBuffering).toBe(false);

    act(() => {
      stub.emit('waiting');
    });
    expect(result.current.isBuffering).toBe(true);

    act(() => {
      stub.emit('playing');
    });
    expect(result.current.isBuffering).toBe(false);
  });

  it('play() calls audio.play and sets isPlaying via play event', async () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
    act(() => {
      stub.readyState = 3;
      stub.emit('canplay');
    });
    await act(async () => {
      result.current.play(0, 5000);
    });
    expect(stub.play).toHaveBeenCalled();
    act(() => {
      stub.emit('play');
    });
    expect(result.current.isPlaying).toBe(true);
  });

    it('pause() calls audio.pause and clears isPlaying via pause event', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
      act(() => {
        stub.readyState = 3;
        stub.emit('canplay');
      });
    act(() => {
      stub.emit('play');
    });
    act(() => {
      result.current.pause();
    });
    expect(stub.pause).toHaveBeenCalled();
    act(() => {
      stub.emit('pause');
    });
    expect(result.current.isPlaying).toBe(false);
  });

  it('tracks audio duration from loaded metadata', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));
    act(() => {
      stub.emit('loadedmetadata');
    });
    expect(result.current.durationMs).toBe(12000);
    expect(result.current.isReady).toBe(true);
  });

  it('increments endedCount when native playback ends', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    expect(result.current.endedCount).toBe(0);

    act(() => {
      stub.emit('ended');
    });

    expect(result.current.isPlaying).toBe(false);
    expect(result.current.endedCount).toBe(1);
    expect(result.current.debugInfo.lastEvent).toBe('ended');
  });

  it('increments endedCount when a bounded segment range ends', async () => {
    const onRangeEnd = vi.fn();
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onRangeEnd }));

    await act(async () => {
      result.current.play(0, 5000);
    });

    act(() => {
      stub.emit('play');
    });
    expect(result.current.isPlaying).toBe(true);

    act(() => {
      stub.currentTime = 5;
      stub.emit('timeupdate');
    });

    expect(stub.pause).toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    expect(result.current.endedCount).toBe(1);
    expect(result.current.debugInfo.lastEvent).toBe('range-ended');
    expect(onRangeEnd).toHaveBeenCalledTimes(1);
  });

  it('attempts playback immediately before audio is ready', async () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    await act(async () => {
      result.current.play(2000, 5000);
    });

    expect(stub.play).toHaveBeenCalled();
    expect(stub.currentTime).toBe(2);
  });

  it('captures audio load errors', async () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    await act(async () => {
      result.current.play(0, 4000);
    });

    act(() => {
      stub.emit('error');
    });

    expect(result.current.playbackError).toContain('Unable to load audio');
    expect(result.current.isReady).toBe(false);
  });

  it('ignores interrupted play() AbortErrors caused by pause races', async () => {
    const abortError = new Error('The play() request was interrupted by a call to pause().');
    abortError.name = 'AbortError';
    stub.play = vi.fn().mockReturnValue({
      then: (_resolve: () => void, reject: (reason: unknown) => void) => {
        reject(abortError);
      },
    });
    factory = vi.fn().mockReturnValue(stub) as unknown as (url: string) => HTMLAudioElement;

    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    await act(async () => {
      result.current.play(0, 4000);
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.playbackError).toBeNull();
    expect(result.current.isPlaying).toBe(false);
    expect(result.current.debugInfo.playRejected).toBe(1);
  });

  it('does not surface decoder errors before user presses play', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    act(() => {
      stub.emit('error');
    });

    expect(result.current.playbackError).toBeNull();
  });

  it('reports when playback needs a user gesture', async () => {
    const onPlaybackInterrupted = vi.fn();
    stub.play.mockRejectedValueOnce(new DOMException('Playback requires a gesture', 'NotAllowedError'));
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory, { onPlaybackInterrupted }));

    await act(async () => result.current.play(0, 4000));

    expect(onPlaybackInterrupted).toHaveBeenCalledWith('blocked');
    expect(result.current.isPlaying).toBe(false);
  });

  it('updates playback rate and keeps it on the audio element', () => {
    const { result } = renderHook(() => useAudioPlayer('test.mp3', factory));

    act(() => {
      result.current.setPlaybackRate?.(0.75);
    });

    expect(result.current.playbackRate).toBe(0.75);
    expect(stub.playbackRate).toBe(0.75);
  });

  it('reuses the same audio element when the source URL changes', () => {
    const { rerender } = renderHook(({ url }) => useAudioPlayer(url, factory), {
      initialProps: { url: 'part.mp3' },
    });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(stub.src).toBe('part.mp3');

    rerender({ url: 'blend.mp3' });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(stub.src).toBe('blend.mp3');
    expect(stub.load).toHaveBeenCalledTimes(2);
  });
});
