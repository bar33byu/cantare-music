import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { playbackEvents, type HandsFreeGlitch, type PlaybackEvent } from '../lib/handsFreeDiagnostics';

export interface AudioPlayerControls {
  isPlaying: boolean;
  isReady: boolean;
  isBuffering?: boolean;
  loadProgress?: number | null;
  currentMs: number;
  getCurrentMs?: () => number;
  durationMs: number;
  endedCount?: number;
  playbackRate?: number;
  playbackError: string | null;
  debugInfo: AudioDebugInfo;
  play: (startMs: number, endMs: number) => void;
  pause: () => void;
  seek: (ms: number) => void;
  setPlaybackEndMs: (endMs: number) => void;
  setPlaybackRate?: (rate: number) => void;
}

export interface AudioDebugInfo {
  src: string;
  elementSrc?: string;
  currentSrc: string;
  currentSrcChanges?: number;
  currentSrcHistory?: string[];
  audioInstanceId?: number;
  audioInstancesCreated?: number;
  audioInitRuns?: number;
  audioUrlChanges?: number;
  readyState: number;
  networkState: number;
  preload: string;
  hasUserPlayIntent: boolean;
  pendingSeekMs: number | null;
  pendingEndMs: number;
  lastEvent: string;
  lastEventAt: string;
  eventHistory?: string[];
  playAttempts: number;
  playCalls?: number;
  playResolved?: number;
  playRejected?: number;
  lastPlayRequest?: string;
  lastPlayOutcome?: string;
  lastPlayError?: string | null;
  errorCode: number | null;
  errorMessage: string | null;
}

type AudioFactory = (url: string) => HTMLAudioElement;

interface UseAudioPlayerOptions {
  // True means the controller is about to request another range on this source.
  onRangeEnd?: () => boolean | void;
  onPlaybackStarted?: (timeMs: number) => void;
  onPlaybackInterrupted?: (reason: 'pause' | 'buffering' | 'blocked' | 'error') => void;
  onHandsFreeGlitch?: (glitch: HandsFreeGlitch) => void;
  repeatRange?: { startMs: number; endMs: number };
}

interface MonitoredRange {
  startMs: number;
  lastMs: number;
  lastProgressAt: number;
  boundaryObservedAt: number | null;
  progressed: boolean;
  repeating: boolean;
  retried: boolean;
  reportedWhileWaiting: boolean;
  stopped: boolean;
  events: PlaybackEvent[];
}

const defaultFactory: AudioFactory = (url) => new Audio(url);
const monitoredEvents = new Set<string>(playbackEvents);
const HANDS_FREE_STALL_MS = 12_000;
const HANDS_FREE_BOUNDARY_GRACE_MS = 300;
const HANDS_FREE_STARTUP_PAUSE_MS = 1_500;
const SAME_SOURCE_HANDOFF_MS = 250;

function mediaMs(seconds: number) {
  return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
}

function glitchSnapshot(
  audio: HTMLAudioElement,
  range: MonitoredRange,
  endMs: number,
  reason: HandsFreeGlitch["reason"],
  retry: boolean
): HandsFreeGlitch {
  return {
    reason,
    retry,
    timeMs: mediaMs(audio.currentTime),
    endMs: Math.max(0, Math.round(endMs)),
    durationMs: mediaMs(audio.duration),
    readyState: audio.readyState,
    networkState: audio.networkState,
    seeking: audio.seeking,
    mediaErrorCode: audio.error?.code ?? 0,
    events: [...range.events],
  };
}

function getPlaybackErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Playback failed';
}

function isBenignPlayAbort(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    error.name === 'AbortError' ||
    message.includes('interrupted by a call to pause') ||
    message.includes('play() request was interrupted')
  );
}

function isPlaybackBlocked(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'NotAllowedError';
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as PromiseLike<T>).then === 'function'
  );
}

function makeDefaultDebugInfo(audioUrl: string): AudioDebugInfo {
  return {
    src: audioUrl,
    currentSrc: '',
    readyState: 0,
    networkState: 0,
    preload: 'none',
    hasUserPlayIntent: false,
    pendingSeekMs: null,
    pendingEndMs: 0,
    lastEvent: 'init',
    lastEventAt: new Date().toISOString(),
    eventHistory: [],
    playAttempts: 0,
    playCalls: 0,
    playResolved: 0,
    playRejected: 0,
    lastPlayRequest: '',
    lastPlayOutcome: 'none',
    lastPlayError: null,
    errorCode: null,
    errorMessage: null,
  };
}

export function useAudioPlayer(
  audioUrl: string,
  audioFactory: AudioFactory = defaultFactory,
  options: UseAudioPlayerOptions = {}
): AudioPlayerControls {
  const mountedRef = useRef(true);
  const audioFactoryRef = useRef(audioFactory);
  const optionsRef = useRef(options);
  const currentAudioUrlRef = useRef(audioUrl);
  const previousAudioUrlRef = useRef<string | null>(null);
  const audioUrlChangeCountRef = useRef(0);
  const audioInitRunsRef = useRef(0);
  const audioInstanceIdRef = useRef(0);
  const audioInstancesCreatedRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playRequestIdRef = useRef(0);
  const endMsRef = useRef<number>(0);
  const rangeEndHandledRef = useRef(false);
  const handoffTimerRef = useRef<number | null>(null);
  const monitoredRangeRef = useRef<MonitoredRange | null>(null);
  const pendingSeekMsRef = useRef<number | null>(null);
  const pendingPlayRangeRef = useRef<{ startMs: number; endMs: number } | null>(null);
  const playbackRateRef = useRef(1);
  const hasUserPlayIntentRef = useRef(false);
  const lastErrorRef = useRef<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [loadProgress, setLoadProgress] = useState<number | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [endedCount, setEndedCount] = useState(0);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [debugInfo, setDebugInfo] = useState<AudioDebugInfo>(() => makeDefaultDebugInfo(audioUrl));

  const updateDebugInfo = useCallback((audio: HTMLAudioElement | null, eventName: string) => {
    const now = new Date().toISOString();
    const range = monitoredRangeRef.current;
    if (range && monitoredEvents.has(eventName)) {
      range.events.push(eventName as PlaybackEvent);
      if (range.events.length > 12) range.events.shift();
    }

    setDebugInfo((previous) => {
      const nextCurrentSrc = audio?.currentSrc ?? previous.currentSrc;
      const didCurrentSrcChange = nextCurrentSrc !== previous.currentSrc;
      const nextCurrentSrcHistory = didCurrentSrcChange
        ? [`${now} ${eventName}: ${nextCurrentSrc || '(empty)'}`, ...(previous.currentSrcHistory ?? [])].slice(0, 8)
        : (previous.currentSrcHistory ?? []);
      const nextEventHistory = [`${now} ${eventName}`, ...(previous.eventHistory ?? [])].slice(0, 12);

      return {
        ...previous,
        src: currentAudioUrlRef.current,
        elementSrc: audio?.src ?? previous.elementSrc,
        currentSrc: nextCurrentSrc,
        currentSrcChanges: didCurrentSrcChange ? (previous.currentSrcChanges ?? 0) + 1 : (previous.currentSrcChanges ?? 0),
        currentSrcHistory: nextCurrentSrcHistory,
        eventHistory: nextEventHistory,
        audioInstanceId: audioInstanceIdRef.current,
        audioInstancesCreated: audioInstancesCreatedRef.current,
        audioInitRuns: audioInitRunsRef.current,
        audioUrlChanges: audioUrlChangeCountRef.current,
        readyState: audio?.readyState ?? previous.readyState,
        networkState: audio?.networkState ?? previous.networkState,
        preload: audio?.preload ?? previous.preload,
        hasUserPlayIntent: hasUserPlayIntentRef.current,
        pendingSeekMs: pendingSeekMsRef.current,
        pendingEndMs: endMsRef.current,
        lastEvent: eventName,
        lastEventAt: now,
        playAttempts: eventName === 'play-attempt' ? previous.playAttempts + 1 : previous.playAttempts,
        errorCode: audio?.error?.code ?? previous.errorCode,
        errorMessage: audio?.error?.message ?? previous.errorMessage,
      };
    });
  }, []);

  const reportGlitch = useCallback((audio: HTMLAudioElement, reason: HandsFreeGlitch["reason"], retry = false) => {
    const range = monitoredRangeRef.current;
    if (!range || range.stopped) return;
    optionsRef.current.onHandsFreeGlitch?.(glitchSnapshot(audio, range, endMsRef.current, reason, retry));
  }, []);

  const cancelHandoff = useCallback(() => {
    if (handoffTimerRef.current === null) return;
    window.clearTimeout(handoffTimerRef.current);
    handoffTimerRef.current = null;
  }, []);

  const updateLoadProgress = useCallback((audio: HTMLAudioElement) => {
    if (!Number.isFinite(audio.duration) || audio.duration <= 0 || !audio.buffered || audio.buffered.length === 0) {
      setLoadProgress(null);
      return;
    }

    try {
      const bufferedEnd = audio.buffered.end(audio.buffered.length - 1);
      const nextProgress = Math.round(Math.min(1, Math.max(0, bufferedEnd / audio.duration)) * 100);
      setLoadProgress(nextProgress);
    } catch {
      setLoadProgress(null);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    audioFactoryRef.current = audioFactory;
  }, [audioFactory]);

  const applyCurrentTime = useCallback(
    (audio: HTMLAudioElement, ms: number, eventName: string) => {
      try {
        audio.currentTime = ms / 1000;
        pendingSeekMsRef.current = null;
        updateDebugInfo(audio, eventName);
      } catch {
        // Some browsers throw until metadata is available; keep seek pending.
        pendingSeekMsRef.current = ms;
        updateDebugInfo(audio, `${eventName}-deferred`);
      }
    },
    [updateDebugInfo]
  );

  const startPlayback = useCallback((
    audio: HTMLAudioElement,
    startMs: number,
    endMs: number,
    mode: 'play' | 'retry' | 'repeat' = 'play'
  ) => {
    cancelHandoff();
    const retry = mode === 'retry';
    const keepPlaying = mode === 'repeat' && !audio.paused && !audio.ended;
    const playRequestId = playRequestIdRef.current + 1;
    playRequestIdRef.current = playRequestId;

    const isStalePlayRequest = () => !mountedRef.current || audioRef.current !== audio || playRequestIdRef.current !== playRequestId;

    hasUserPlayIntentRef.current = true;
    setIsBuffering(audio.readyState < 3);
    lastErrorRef.current = null;
    setPlaybackError(null);
    const resumeInPlace = retry && audio.paused && audio.readyState > 0 && !audio.seeking &&
      pendingSeekMsRef.current === null && Math.abs(audio.currentTime * 1000 - startMs) < 25;
    pendingSeekMsRef.current = resumeInPlace ? null : startMs;
    rangeEndHandledRef.current = false;
    endMsRef.current = Number.isFinite(endMs) ? endMs : 0;
    if (!retry) {
      const { onHandsFreeGlitch, repeatRange } = optionsRef.current;
      const monitorRange = onHandsFreeGlitch || repeatRange?.endMs === endMsRef.current;
      monitoredRangeRef.current = monitorRange && endMsRef.current > 0 ? {
        startMs,
        lastMs: startMs,
        lastProgressAt: Date.now(),
        boundaryObservedAt: null,
        progressed: false,
        repeating: mode === 'repeat',
        retried: false,
        reportedWhileWaiting: false,
        stopped: false,
        events: [],
      } : null;
    }
    if (audio.readyState === 0) {
      audio.load?.();
      updateDebugInfo(audio, 'load');
    }
    audio.playbackRate = playbackRateRef.current;
    if (!resumeInPlace) {
      applyCurrentTime(audio, startMs, 'seek-before-play');
      setCurrentMs(startMs);
    }
    if (keepPlaying && !audio.paused) {
      updateDebugInfo(audio, 'range-repeated');
      return;
    }
    updateDebugInfo(audio, 'play-attempt');
    setDebugInfo((previous) => ({
      ...previous,
      playCalls: (previous.playCalls ?? 0) + 1,
      lastPlayRequest: `${new Date().toISOString()} start=${startMs} end=${endMs}`,
      lastPlayOutcome: 'pending',
      lastPlayError: null,
    }));

    try {
      const result = audio.play();
      if (isPromiseLike<void>(result)) {
        result.then(
          () => {
            if (isStalePlayRequest()) {
              return;
            }
            if (!audio.paused) setIsPlaying(true);
            setDebugInfo((previous) => ({
              ...previous,
              playResolved: (previous.playResolved ?? 0) + 1,
              lastPlayOutcome: 'resolved',
            }));
            updateDebugInfo(audio, 'play-resolved');
          },
          (error: unknown) => {
            if (isStalePlayRequest()) {
              return;
            }
            const message = getPlaybackErrorMessage(error);
            const isBenignAbort = isBenignPlayAbort(error);
            const isBlocked = isPlaybackBlocked(error);
            if (!isBenignAbort) {
              setPlaybackError(message);
              optionsRef.current.onPlaybackInterrupted?.(isBlocked ? 'blocked' : 'error');
            }
            setIsPlaying(false);
            setIsBuffering(false);
            setDebugInfo((previous) => ({
              ...previous,
              playRejected: (previous.playRejected ?? 0) + 1,
              lastPlayOutcome: isBenignAbort ? 'aborted' : 'rejected',
              lastPlayError: message,
            }));
            updateDebugInfo(audio, isBenignAbort ? 'play-aborted' : 'play-rejected');
            if (!isBenignAbort) {
              reportGlitch(audio, isBlocked ? 'play-blocked' : 'play-error');
              if (monitoredRangeRef.current) monitoredRangeRef.current.stopped = true;
            }
          }
        );
      }
    } catch (error) {
      if (isStalePlayRequest()) {
        return;
      }
      const message = getPlaybackErrorMessage(error);
      const isBenignAbort = isBenignPlayAbort(error);
      const isBlocked = isPlaybackBlocked(error);
      if (!isBenignAbort) {
        setPlaybackError(message);
        optionsRef.current.onPlaybackInterrupted?.(isBlocked ? 'blocked' : 'error');
      }
      setIsPlaying(false);
      setIsBuffering(false);
      setDebugInfo((previous) => ({
        ...previous,
        playRejected: (previous.playRejected ?? 0) + 1,
        lastPlayOutcome: isBenignAbort ? 'aborted' : 'throw',
        lastPlayError: message,
      }));
      updateDebugInfo(audio, isBenignAbort ? 'play-aborted' : 'play-throw');
      if (!isBenignAbort) {
        reportGlitch(audio, isBlocked ? 'play-blocked' : 'play-error');
        if (monitoredRangeRef.current) monitoredRangeRef.current.stopped = true;
      }
    }
  }, [applyCurrentTime, cancelHandoff, reportGlitch, updateDebugInfo]);

  const finishPlayback = useCallback((audio: HTMLAudioElement, naturalEnd: boolean) => {
    const completedEndMs = endMsRef.current;
    const completedRange = monitoredRangeRef.current;
    const { onRangeEnd, onHandsFreeGlitch, repeatRange } = optionsRef.current;
    if (repeatRange && repeatRange.endMs === completedEndMs && repeatRange.startMs < completedEndMs) {
      startPlayback(audio, repeatRange.startMs, completedEndMs, 'repeat');
      return;
    }
    endMsRef.current = 0;
    rangeEndHandledRef.current = true;
    monitoredRangeRef.current = null;
    playRequestIdRef.current += 1;
    setEndedCount((previous) => previous + 1);
    updateDebugInfo(audio, naturalEnd ? 'ended' : 'range-ended');
    const expectsSameSource = completedEndMs > 0 && onRangeEnd?.() === true;
    const stop = () => {
      if (!audio.paused && !naturalEnd) audio.pause();
      setIsPlaying(false);
      setIsBuffering(false);
    };
    if (!expectsSameSource) {
      stop();
      return;
    }

    // Let React commit the next range without issuing a pause on the same
    // element. The deadline bounds how far the old range can keep playing.
    if (naturalEnd || audio.paused) stop();
    handoffTimerRef.current = window.setTimeout(() => {
      handoffTimerRef.current = null;
      stop();
      if (completedRange) {
        onHandsFreeGlitch?.(glitchSnapshot(audio, completedRange, completedEndMs, 'handoff-timeout', false));
      }
    }, SAME_SOURCE_HANDOFF_MS);
  }, [startPlayback, updateDebugInfo]);

  const monitorPlaybackRange = Boolean(options.onHandsFreeGlitch || options.repeatRange);
  useEffect(() => {
    if (!monitorPlaybackRange) return;
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      const range = monitoredRangeRef.current;
      const endMs = endMsRef.current;
      if (!audio || !range || range.stopped || !endMs) return;
      const now = Date.now();
      const seeking = audio.seeking || pendingSeekMsRef.current !== null;
      const timeMs = audio.currentTime * 1000;
      if (!seeking && (audio.ended || timeMs >= endMs)) {
        // Allow normal media events to deliver completion before falling back to the clock.
        range.boundaryObservedAt ??= now;
        if (now - range.boundaryObservedAt < HANDS_FREE_BOUNDARY_GRACE_MS) return;
        reportGlitch(audio, 'boundary-event-missing');
        setCurrentMs(timeMs);
        finishPlayback(audio, audio.ended);
        return;
      }
      range.boundaryObservedAt = null;
      if (!seeking && timeMs > range.lastMs) {
        range.lastMs = timeMs;
        range.lastProgressAt = now;
        range.progressed = true;
        range.reportedWhileWaiting = false;
      }
      const pausedAndReady = audio.paused && !seeking && audio.readyState >= 3;
      // A seek can start rendering, advance briefly, and then pause. Treat
      // this as part of startup if the new pass was still settling its buffer.
      const pausedDuringStartup = pausedAndReady && (
        !range.progressed || (
          range.lastMs - range.startMs <= HANDS_FREE_STARTUP_PAUSE_MS &&
          (range.repeating || range.events.includes('waiting'))
        )
      );
      const timeout = pausedDuringStartup ? HANDS_FREE_STARTUP_PAUSE_MS : HANDS_FREE_STALL_MS;
      if (now - range.lastProgressAt < timeout) return;

      // A native pause after playback began may come from a hardware control.
      const nativePause = pausedAndReady && !pausedDuringStartup;
      const reason = audio.paused && !seeking ? 'unexpected-pause' : 'no-progress';
      const canResumeBufferedRepeat = range.repeating && pausedDuringStartup;
      if (document.hidden || (!navigator.onLine && !nativePause && !canResumeBufferedRepeat)) {
        if (!range.reportedWhileWaiting) reportGlitch(audio, reason);
        range.reportedWhileWaiting = true;
        return;
      }
      const retry = !range.retried && !nativePause;
      reportGlitch(audio, reason, retry);
      if (!retry) {
        range.stopped = true;
        return;
      }
      range.retried = true;
      range.lastProgressAt = now;
      startPlayback(audio, Math.max(range.startMs, range.lastMs), endMs, 'retry');
    }, 250);
    return () => window.clearInterval(timer);
  }, [finishPlayback, monitorPlaybackRange, reportGlitch, startPlayback]);

  const flushPendingPlay = useCallback((audio: HTMLAudioElement) => {
    if (!pendingPlayRangeRef.current) {
      return;
    }

    const { startMs, endMs } = pendingPlayRangeRef.current;
    pendingPlayRangeRef.current = null;
    startPlayback(audio, startMs, endMs);
  }, [startPlayback]);

  useLayoutEffect(() => {
    audioInitRunsRef.current += 1;
    const audio = audioFactoryRef.current(currentAudioUrlRef.current);
    audioInstancesCreatedRef.current += 1;
    audioInstanceIdRef.current += 1;
    audioRef.current = audio;
    updateDebugInfo(audio, 'audio-created');

    const handleTimeUpdate = () => {
      // Ignore old positions while the browser is still applying the new seek.
      if (audio.seeking || pendingSeekMsRef.current !== null || rangeEndHandledRef.current) return;
      const ms = audio.currentTime * 1000;
      setCurrentMs(ms);
      if (endMsRef.current > 0 && ms >= endMsRef.current) finishPlayback(audio, false);
    };
    const handleSeeked = () => {
      updateDebugInfo(audio, 'seeked');
      handleTimeUpdate();
    };

    const syncPlaying = () => setIsPlaying(!audio.paused);
    const handlePause = () => {
      syncPlaying();
      if (audio.paused) handleTimeUpdate();
      if (audio.paused) optionsRef.current.onPlaybackInterrupted?.('pause');
    };
    const handleEnded = () => {
      if (audio.ended === false || audio.seeking || pendingSeekMsRef.current !== null || rangeEndHandledRef.current) return;
      finishPlayback(audio, true);
    };
    const handleCanPlay = () => {
      setIsReady(true);
      setIsBuffering(false);
      updateLoadProgress(audio);
      updateDebugInfo(audio, 'canplay');
      flushPendingPlay(audio);
    };
    const handleLoadedMetadata = () => {
      if (Number.isFinite(audio.duration)) {
        setDurationMs(audio.duration * 1000);
      }
      updateLoadProgress(audio);
      // Metadata availability is enough to allow user-triggered playback.
      setIsReady(true);
      updateDebugInfo(audio, 'loadedmetadata');
      if (pendingSeekMsRef.current !== null) {
        applyCurrentTime(audio, pendingSeekMsRef.current, 'apply-pending-seek');
      }
      if (audio.readyState >= 2) {
        setIsReady(true);
        flushPendingPlay(audio);
      }
    };
    const handleError = () => {
      const mediaError = audio.error;
      const errorCode = mediaError?.code;
      const detail = mediaError?.message ? ` (${mediaError.message})` : '';
      const errorMessage =
        errorCode
          ? `Unable to load audio (code ${errorCode})${detail}`
          : `Unable to load audio for this song${detail}`;

      // Do not surface noisy demux errors until user explicitly tries to play.
      if (hasUserPlayIntentRef.current && lastErrorRef.current !== errorMessage) {
        lastErrorRef.current = errorMessage;
        setPlaybackError(errorMessage);
      }

      setIsReady(false);
      setIsPlaying(false);
      setIsBuffering(false);
      updateDebugInfo(audio, 'error');
      optionsRef.current.onPlaybackInterrupted?.('error');
      reportGlitch(audio, 'media-error');
      if (monitoredRangeRef.current) monitoredRangeRef.current.stopped = true;
    };
    const handleLoadStart = () => {
      setIsBuffering(true);
      setLoadProgress(null);
      updateDebugInfo(audio, 'loadstart');
    };
    const handleProgress = () => {
      updateLoadProgress(audio);
      updateDebugInfo(audio, 'progress');
    };
    const handleStalled = () => {
      setIsBuffering(true);
      updateDebugInfo(audio, 'stalled');
    };
    const handleWaiting = () => {
      setIsBuffering(true);
      updateDebugInfo(audio, 'waiting');
      optionsRef.current.onPlaybackInterrupted?.('buffering');
    };
    const handleSuspend = () => updateDebugInfo(audio, 'suspend');
    const handlePlaying = () => {
      setIsBuffering(false);
      updateLoadProgress(audio);
      updateDebugInfo(audio, 'playing');
      if (!audio.seeking && pendingSeekMsRef.current === null) {
        optionsRef.current.onPlaybackStarted?.(audio.currentTime * 1000);
      }
    };
    const handlePauseDebug = () => updateDebugInfo(audio, 'pause');

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('seeked', handleSeeked);
    audio.addEventListener('play', syncPlaying);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('canplay', handleCanPlay);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('error', handleError);
    audio.addEventListener('loadstart', handleLoadStart);
    audio.addEventListener('progress', handleProgress);
    audio.addEventListener('stalled', handleStalled);
    audio.addEventListener('waiting', handleWaiting);
    audio.addEventListener('suspend', handleSuspend);
    audio.addEventListener('playing', handlePlaying);
    audio.addEventListener('pause', handlePauseDebug);

    return () => {
      cancelHandoff();
      playRequestIdRef.current += 1;
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('seeked', handleSeeked);
      audio.removeEventListener('play', syncPlaying);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('canplay', handleCanPlay);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('loadstart', handleLoadStart);
      audio.removeEventListener('progress', handleProgress);
      audio.removeEventListener('stalled', handleStalled);
      audio.removeEventListener('waiting', handleWaiting);
      audio.removeEventListener('suspend', handleSuspend);
      audio.removeEventListener('playing', handlePlaying);
      audio.removeEventListener('pause', handlePauseDebug);
      audio.pause();
    };
  }, [applyCurrentTime, cancelHandoff, finishPlayback, flushPendingPlay, reportGlitch, updateDebugInfo, updateLoadProgress]);

  useLayoutEffect(() => {
    cancelHandoff();
    currentAudioUrlRef.current = audioUrl;
    if (previousAudioUrlRef.current !== audioUrl) {
      audioUrlChangeCountRef.current += 1;
      previousAudioUrlRef.current = audioUrl;
    }

    // Reset the hook snapshot while replacing the media source, but keep the
    // same audio element so mobile browsers do not lose the unlocked element.
    setIsReady(false);
    setIsBuffering(Boolean(audioUrl));
    setLoadProgress(null);
    setIsPlaying(false);
    setCurrentMs(0);
    setDurationMs(0);
    setPlaybackError(null);
    setDebugInfo(makeDefaultDebugInfo(audioUrl));
    endMsRef.current = 0;
    rangeEndHandledRef.current = false;
    monitoredRangeRef.current = null;
    playRequestIdRef.current += 1;

    const audio = audioRef.current;
    if (!audio) {
      return;
    }

    if (!audioUrl) {
      audio.pause();
      audio.removeAttribute?.('src');
      updateDebugInfo(audio, 'audio-src-cleared');
      return;
    }

    if (audio.src !== audioUrl) {
      audio.src = audioUrl;
    }
    if ('preload' in audio) {
      audio.preload = 'metadata';
    }
    audio.playbackRate = playbackRateRef.current;
    audio.load?.();
    updateDebugInfo(audio, 'audio-src-updated');

    if (pendingSeekMsRef.current !== null) {
      applyCurrentTime(audio, pendingSeekMsRef.current, 'apply-pending-seek');
    }

    if (audio.readyState >= 2) {
      setIsReady(true);
      updateDebugInfo(audio, 'already-ready');
      flushPendingPlay(audio);
    }
  }, [applyCurrentTime, audioUrl, cancelHandoff, flushPendingPlay, updateDebugInfo]);

  const play = useCallback((startMs: number, endMs: number) => {
    hasUserPlayIntentRef.current = true;
    const audio = audioRef.current;
    if (!audio) {
      pendingSeekMsRef.current = startMs;
      pendingPlayRangeRef.current = { startMs, endMs };
      setCurrentMs(startMs);
      updateDebugInfo(null, 'play-queued-no-audio');
      return;
    }
    startPlayback(audio, startMs, endMs);
  }, [startPlayback, updateDebugInfo]);

  const pause = useCallback(() => {
    cancelHandoff();
    const audio = audioRef.current;
    playRequestIdRef.current += 1;
    pendingPlayRangeRef.current = null;
    monitoredRangeRef.current = null;
    endMsRef.current = 0;
    if (!audio) return;
    audio.pause();
    setIsPlaying(false);
    setIsBuffering(false);
    updateDebugInfo(audio, 'pause-call');
  }, [cancelHandoff, updateDebugInfo]);

  const seek = useCallback((ms: number) => {
    const audio = audioRef.current;
    pendingSeekMsRef.current = ms;
    const range = monitoredRangeRef.current;
    if (range) {
      range.lastMs = ms;
      range.lastProgressAt = Date.now();
    }
    if (audio) {
      applyCurrentTime(audio, ms, 'seek');
    }
    setCurrentMs(ms);
  }, [applyCurrentTime]);

  const setPlaybackEndMs = useCallback((endMs: number) => {
    endMsRef.current = Number.isFinite(endMs) ? endMs : 0;
    updateDebugInfo(audioRef.current, 'set-playback-end');
  }, [updateDebugInfo]);

  const setPlaybackRate = useCallback((rate: number) => {
    const nextRate = Math.min(2, Math.max(0.25, rate));
    playbackRateRef.current = nextRate;
    setPlaybackRateState(nextRate);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
      updateDebugInfo(audioRef.current, 'set-playback-rate');
    }
  }, [updateDebugInfo]);

  const getCurrentMs = useCallback(() => {
    const audio = audioRef.current;
    return audio ? audio.currentTime * 1000 : currentMs;
  }, [currentMs]);

  return {
    isPlaying,
    isReady,
    isBuffering,
    loadProgress,
    currentMs,
    getCurrentMs,
    durationMs,
    endedCount,
    playbackRate,
    playbackError,
    debugInfo,
    play,
    pause,
    seek,
    setPlaybackEndMs,
    setPlaybackRate,
  };
}
