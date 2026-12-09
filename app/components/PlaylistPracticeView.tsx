"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Playlist } from '../types';
import { getMasteryColor, getMasteryGradientColor } from '../lib/masteryColors';
import { sortSongs, type SongSortKey, type SongSortState } from '../lib/songSort';
import { resolvePreferredAudioUrl, toPlayableAudioUrl, type PreferredAudioVersion } from '../lib/audioUrls';
import { prefetchAudioFile } from '../lib/audioPrefetch';
import { loadPracticeRatings } from '../lib/practiceRatingsCache';
import { SongReadinessIcons } from './SongReadinessIcons';
import PracticeView, { type ProgressStorageMode } from './PracticeView';
import { getGuestSongRatings } from '../lib/guestProgress';
import { withUserIdHeader } from '../lib/userContext';
import type { Segment, SegmentRating } from '../types';
import type { SessionState } from '../lib/sessionReducer';
import type { AutoDrillState, PracticeMode } from '../lib/autoDrill';
import { getAutoDrillTargetPasses } from '../lib/autoDrill';
import { flushHandsFreeDiagnostics, recordHandsFreeGlitch, type HandsFreeGlitch } from '../lib/handsFreeDiagnostics';
import type { MemoryRating } from '../types';
import { SongSortMenu } from './SongSortMenu';

type PlaylistMode = 'practice' | 'listen' | 'auto';
type ExplainedMode = Extract<PlaylistMode, 'listen' | 'auto'>;
type AutoDrillTransition = {
  kind: 'full' | 'quick' | 'previous' | 'again' | 'continuous';
  prerollMs?: number;
};
const SORT_STORAGE_KEY = 'playlist-practice-sort';
const MODE_EXPLAINER_STORAGE_KEY_PREFIX = 'playlist-practice-mode-explainer:';
const DEFAULT_SORT: SongSortState = { key: 'date-practiced', asc: false };
const AUTO_DRILL_PREROLL_MS = 3000;
const AUTO_DRILL_COMPLETION_REDIRECT_DELAY_MS = 500;
const HANDS_FREE_LABEL = 'Hands Free';
const AUTO_DRILL_PERMISSION_WARNING =
  'Automatic audio is blocked on this device. Tap Play once to continue.';

const sortDirLabel: Record<SongSortKey, [string, string]> = {
  alphabetical: ['Z–A', 'A–Z'],
  'date-added': ['Newest', 'Oldest'],
  'date-practiced': ['Recent', 'Oldest'],
  'memory-score': ['Lowest', 'Lowest'],
};

const defaultAscForKey = (key: SongSortKey) => key === 'alphabetical' || key === 'memory-score';

const normalizeSort = (sort: SongSortState): SongSortState => (
  sort.key === 'memory-score' ? { ...sort, asc: true } : sort
);

const modeLabel: Record<PlaylistMode, string> = {
  practice: 'Songs',
  auto: HANDS_FREE_LABEL,
  listen: 'Listen',
};

const modeExplainerCopy: Record<ExplainedMode, { title: string; description: string; detail: string }> = {
  auto: {
    title: HANDS_FREE_LABEL,
    description: `${HANDS_FREE_LABEL} steps through the playlist for you and keeps repeating segments until it is time to advance.`,
    detail: 'It is meant for situations where you want the app to keep moving with minimal tapping.',
  },
  listen: {
    title: 'Listen mode',
    description: 'Listen mode plays the playlist straight through without opening the practice-card workflow for each song.',
    detail: 'Use it when you want continuous rehearsal playback instead of segment drills.',
  },
};

function hasSeenModeExplainer(mode: ExplainedMode): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    return window.localStorage.getItem(`${MODE_EXPLAINER_STORAGE_KEY_PREFIX}${mode}`) === 'seen';
  } catch {
    return false;
  }
}

function markModeExplainerSeen(mode: ExplainedMode): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(`${MODE_EXPLAINER_STORAGE_KEY_PREFIX}${mode}`, 'seen');
  } catch {
    // Ignore storage failures; the explainer can show again.
  }
}

interface AutoDrillQueueItem {
  id: string;
  song: Playlist["songs"][number];
  segment: Segment;
  songIndex: number;
  segmentIndex: number;
}

function isPlaybackPermissionBlockMessage(message: string | null | undefined): boolean {
  if (!message) {
    return false;
  }

  const normalized = message.toLowerCase();
  return (
    normalized.includes('request is not allowed by the user agent') ||
    normalized.includes('user denied permission') ||
    normalized.includes('notallowederror') ||
    normalized.includes('automatic audio') ||
    normalized.includes('autoplay')
  );
}

export function getAutoDrillPlaybackWarning(message: string | null): string | null {
  if (!message) {
    return null;
  }

  return isPlaybackPermissionBlockMessage(message) ? AUTO_DRILL_PERMISSION_WARNING : message;
}

const SHORT_MONTH_NAMES = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'Jun.', 'Jul.', 'Aug.', 'Sep.', 'Oct.', 'Nov.', 'Dec.'] as const;

function getRelativeTimeLabel(value?: string | null): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  const elapsed = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  const units: Array<{ unit: Intl.RelativeTimeFormatUnit; seconds: number }> = [
    { unit: 'year', seconds: 31536000 },
    { unit: 'month', seconds: 2592000 },
    { unit: 'week', seconds: 604800 },
    { unit: 'day', seconds: 86400 },
    { unit: 'hour', seconds: 3600 },
    { unit: 'minute', seconds: 60 },
  ];
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'always' });
  for (const { unit, seconds } of units) {
    if (elapsed >= seconds) return rtf.format(-Math.floor(elapsed / seconds), unit);
  }
  return 'just now';
}

function getLastPracticedLabel(value?: string | null): string {
  const relative = getRelativeTimeLabel(value);
  if (!relative) return 'Not practiced yet';
  return relative.startsWith('Last practiced ') ? relative : `Last practiced ${relative}`;
}

function getMonthYearLabel(value: string): string | null {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  const date = new Date(ms);
  return `${SHORT_MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function getLastPerformedLabel(value?: string | null): string {
  const relative = getRelativeTimeLabel(value);
  const monthYear = value ? getMonthYearLabel(value) : null;
  if (!relative || !monthYear) return 'Never performed';
  return `Last performed ${relative} (${monthYear})`;
}

function getLocalSongPracticeSummary(
  song: Playlist["songs"][number],
  ratings: SegmentRating[]
): { masteryPercent: number; lastPracticedAt: string | null } {
  if (ratings.length === 0) {
    return { masteryPercent: 0, lastPracticedAt: null };
  }

  const latestBySegment = new Map<string, SegmentRating>();
  for (const rating of ratings) {
    const previous = latestBySegment.get(rating.segmentId);
    if (!previous || Date.parse(rating.ratedAt) > Date.parse(previous.ratedAt)) {
      latestBySegment.set(rating.segmentId, rating);
    }
  }

  const totalSegments = song.segments.length;
  const scoreTotal = [...latestBySegment.values()].reduce((total, rating) => total + rating.rating * 20, 0);
  const latestRatedAt = ratings
    .map((rating) => rating.ratedAt)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;

  return {
    masteryPercent: totalSegments > 0 ? Math.round(scoreTotal / totalSegments) : 0,
    lastPracticedAt: latestRatedAt,
  };
}

function getSongRatingDistribution(ratings: SegmentRating[], segmentIds: string[]): [number, number, number, number, number, number] {
  const latestBySegment = new Map<string, SegmentRating>();
  for (const rating of ratings) {
    const previous = latestBySegment.get(rating.segmentId);
    if (!previous || Date.parse(rating.ratedAt) > Date.parse(previous.ratedAt)) {
      latestBySegment.set(rating.segmentId, rating);
    }
  }
  const validSegmentIds = new Set(segmentIds);
  const distribution: [number, number, number, number, number, number] = [validSegmentIds.size, 0, 0, 0, 0, 0];
  for (const rating of latestBySegment.values()) {
    if (!validSegmentIds.has(rating.segmentId) || rating.rating < 1 || rating.rating > 5) continue;
    distribution[0] -= 1;
    distribution[rating.rating] += 1;
  }
  return distribution;
}

interface PlaylistPracticeViewProps {
  playlist: Playlist;
  userId?: string;
  persistProgress?: boolean;
  progressStorage?: ProgressStorageMode;
  revalidatePlaylist?: boolean;
  sharedPlaylistToken?: string;
  sharedPlaylistId?: string;
  preferredAudioVersion?: PreferredAudioVersion;
  onPreferredAudioVersionChange?: (version: PreferredAudioVersion) => void;
  collapseLyricLineBreaks?: boolean;
  diagnosticBuild?: string;
  onExit: () => void;
  onManage?: () => void;
  onSelectSong: (song: Playlist["songs"][number]) => void;
}

const PLAYLIST_PRACTICE_CACHE_NAME = 'cantare-playlist-practice-v1';

export function PlaylistPracticeView({
  playlist,
  userId,
  persistProgress = true,
  progressStorage: progressStorageOverride,
  revalidatePlaylist = true,
  sharedPlaylistToken,
  sharedPlaylistId,
  preferredAudioVersion = 'part',
  onPreferredAudioVersionChange,
  collapseLyricLineBreaks = false,
  diagnosticBuild = 'unknown',
  onExit,
  onManage,
  onSelectSong,
}: PlaylistPracticeViewProps) {
  const [livePlaylist, setLivePlaylist] = useState(playlist);
  const [playlistScore, setPlaylistScore] = useState(0);
  const [sort, setSort] = useState<SongSortState>(DEFAULT_SORT);
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const songCardsRef = useRef(new Map<string, HTMLDivElement>());
  const [refetchTrigger, setRefetchTrigger] = useState(0);
  const [mode, setMode] = useState<PlaylistMode>('practice');
  const [practiceMode, setPracticeMode] = useState<PracticeMode>('manual');
  const [autoDrillState, setAutoDrillState] = useState<AutoDrillState>('idle');
  const [autoDrillIndex, setAutoDrillIndex] = useState(0);
  const [autoDrillQueue, setAutoDrillQueue] = useState<AutoDrillQueueItem[]>([]);
  const [autoDrillPlayToken, setAutoDrillPlayToken] = useState(0);
  const [autoDrillMessage, setAutoDrillMessage] = useState(`${HANDS_FREE_LABEL} idle`);
  const [autoDrillPlaybackWarning, setAutoDrillPlaybackWarning] = useState<string | null>(null);
  const [autoDrillCompletedPasses, setAutoDrillCompletedPasses] = useState<Record<string, number>>({});
  const [autoDrillRunRatings, setAutoDrillRunRatings] = useState<Record<string, MemoryRating>>({});
  const [currentSongIndex, setCurrentSongIndex] = useState(0);
  const [listenAutoPlayToken, setListenAutoPlayToken] = useState(0);
  const [listenPlaybackWarning, setListenPlaybackWarning] = useState<string | null>(null);
  const [ratingsBySongId, setRatingsBySongId] = useState<Record<string, SegmentRating[]>>({});
  const [ratingsLoadedForPlaylist, setRatingsLoadedForPlaylist] = useState<string | null>(null);
  const autoDrillRunIdRef = useRef(0);
  const [autoDrillTransition, setAutoDrillTransition] = useState<AutoDrillTransition>({ kind: 'full' });
  const autoDrillHandledCompletionRef = useRef<string | null>(null);
  const autoDrillAudioFallbackItemRef = useRef<string | null>(null);
  const [modeExplainer, setModeExplainer] = useState<ExplainedMode | null>(null);

  const userScopedHeaders = useMemo(() => {
    return withUserIdHeader(undefined, userId)?.headers;
  }, [userId]);
  const progressStorage = progressStorageOverride ?? (persistProgress ? 'account' : 'none');
  const accountProgressEnabled = progressStorage === 'account';
  const localProgressEnabled = progressStorage === 'local';
  const loadSongRatings = mode !== 'listen';
  const readOnlyDataUserId = !persistProgress ? livePlaylist.owner?.id : undefined;

  const playlistDetailRequest = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    return new Request(new URL(`/api/playlists/${playlist.id}`, origin), {
      headers: userScopedHeaders,
    });
  }, [playlist.id, userScopedHeaders]);

  useEffect(() => {
    setLivePlaylist(playlist);
  }, [playlist]);

  useEffect(() => {
    let cancelled = false;

    const loadFromCacheThenRevalidate = async () => {
      if (!revalidatePlaylist) {
        return;
      }

      const canUseCacheStorage = typeof window !== 'undefined' && 'caches' in window;
      let cache: Cache | null = null;

      if (canUseCacheStorage) {
        try {
          cache = await window.caches.open(PLAYLIST_PRACTICE_CACHE_NAME);
          const cachedResponse = await cache.match(playlistDetailRequest);
          if (cachedResponse?.ok) {
            const cachedPlaylist = (await cachedResponse.clone().json()) as Playlist;
            if (!cancelled && cachedPlaylist.id === playlist.id) {
              setLivePlaylist(cachedPlaylist);
            }
          }
        } catch {
          cache = null;
        }
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return;
      }

      try {
        const response = await fetch(playlistDetailRequest, { cache: 'no-store' });
        if (!response.ok) {
          return;
        }

        const freshPlaylist = (await response.clone().json()) as Playlist;
        if (!cancelled && freshPlaylist.id === playlist.id) {
          setLivePlaylist(freshPlaylist);
        }

        if (cache) {
          await cache.put(playlistDetailRequest, response);
        }
      } catch {
        // Cached playlist data is enough to keep practice usable offline.
      }
    };

    void loadFromCacheThenRevalidate();

    return () => {
      cancelled = true;
    };
  }, [playlist.id, playlistDetailRequest, revalidatePlaylist]);

  const songsWithProgress = useMemo(() => {
    if (accountProgressEnabled) {
      return livePlaylist.songs;
    }

    return livePlaylist.songs.map((song) => {
      const localSummary = getLocalSongPracticeSummary(song, ratingsBySongId[song.id] ?? []);
      return {
        ...song,
        masteryPercent: localSummary.masteryPercent,
        lastPracticedAt: localSummary.lastPracticedAt,
      };
    });
  }, [accountProgressEnabled, livePlaylist.songs, ratingsBySongId]);

  const displayedSongs = useMemo(() => {
    return sortSongs(songsWithProgress, sort);
  }, [songsWithProgress, sort]);

  useEffect(() => {
    let cancelled = false;
    const songsWithSegments = livePlaylist.songs.filter((song) => song.segments.length > 0);

    if (localProgressEnabled) {
      setRatingsBySongId(Object.fromEntries(
        livePlaylist.songs.map((song) => [song.id, getGuestSongRatings(song.id)] as const)
      ));
      setRatingsLoadedForPlaylist(playlist.id);
      return;
    }

    if (!loadSongRatings) {
      return;
    }

    if (songsWithSegments.length === 0 || progressStorage === 'none') {
      setRatingsBySongId({});
      setRatingsLoadedForPlaylist(playlist.id);
      return;
    }

    const loadRatings = async () => {
      const entries = await Promise.allSettled(
        songsWithSegments.map(async (song) => {
          const ratings = await loadPracticeRatings(userId, song.id, () => fetch(`/api/songs/${song.id}/ratings`, {
            headers: userScopedHeaders,
            cache: 'no-store',
          }));
          return [song.id, ratings] as const;
        })
      );

      if (!cancelled) {
        const loaded = entries.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
        // A failed request leaves the last known ratings intact. A successful empty list clears them.
        if (loaded.length > 0) {
          setRatingsBySongId((previous) => ({ ...previous, ...Object.fromEntries(loaded) }));
        }
        setRatingsLoadedForPlaylist(playlist.id);
      }
    };

    void loadRatings();

    return () => {
      cancelled = true;
    };
  }, [livePlaylist.songs, loadSongRatings, localProgressEnabled, playlist.id, progressStorage, refetchTrigger, userId, userScopedHeaders]);

  const availableAutoDrillQueue = useMemo<AutoDrillQueueItem[]>(() => {
    return displayedSongs.flatMap((song, songIndex) => {
      if (!resolvePreferredAudioUrl(song, preferredAudioVersion)) {
        return [];
      }

      const segments = [...song.segments].sort((a, b) => a.order - b.order || a.startMs - b.startMs);
      const orderedSong = { ...song, segments };
      return segments.map((segment, segmentIndex) => ({
        id: `${song.id}:${segment.id}`,
        song: orderedSong,
        segment,
        songIndex,
        segmentIndex,
      }));
    });
  }, [displayedSongs, preferredAudioVersion]);

  const currentAutoDrillItem = autoDrillQueue[autoDrillIndex];
  const handleHandsFreeGlitch = useCallback((glitch: HandsFreeGlitch) => {
    if (!currentAutoDrillItem) return;
    recordHandsFreeGlitch(glitch, {
      build: diagnosticBuild,
      song: currentAutoDrillItem.songIndex + 1,
      segment: currentAutoDrillItem.segmentIndex + 1,
      pass: (autoDrillCompletedPasses[currentAutoDrillItem.id] ?? 0) + 1,
    });
  }, [autoDrillCompletedPasses, currentAutoDrillItem, diagnosticBuild]);

  useEffect(() => {
    if (practiceMode !== 'auto-drill') return;
    void flushHandsFreeDiagnostics();
    window.addEventListener('online', flushHandsFreeDiagnostics);
    const timer = window.setInterval(flushHandsFreeDiagnostics, 30_000);
    return () => {
      window.removeEventListener('online', flushHandsFreeDiagnostics);
      window.clearInterval(timer);
    };
  }, [practiceMode]);

  const nextAutoDrillAudioUrl = useMemo(() => {
    if (!currentAutoDrillItem) {
      return '';
    }

    const nextSongItem = autoDrillQueue
      .slice(autoDrillIndex + 1)
      .find((item) => item.song.id !== currentAutoDrillItem.song.id);

    return toPlayableAudioUrl(resolvePreferredAudioUrl(nextSongItem?.song, preferredAudioVersion));
  }, [autoDrillIndex, autoDrillQueue, currentAutoDrillItem, preferredAudioVersion]);

  useEffect(() => {
    if (practiceMode !== 'auto-drill' || autoDrillState !== 'playing' || !nextAutoDrillAudioUrl) {
      return;
    }

    void prefetchAudioFile(nextAutoDrillAudioUrl);
  }, [autoDrillState, nextAutoDrillAudioUrl, practiceMode]);

  const autoDrillPracticeSession = useMemo<SessionState | null>(() => {
    if (!currentAutoDrillItem) {
      return null;
    }

    return {
      id: `playlist-auto-${playlist.id}-${currentAutoDrillItem.segment.id}`,
      songId: currentAutoDrillItem.song.id,
      currentSongId: currentAutoDrillItem.song.id,
      currentSegmentIndex: currentAutoDrillItem.segmentIndex,
      isLocked: false,
      ratings: ratingsBySongId[currentAutoDrillItem.song.id] ?? [],
      startedAt: new Date().toISOString(),
    };
  }, [currentAutoDrillItem, playlist.id, ratingsBySongId]);

  const selectedSong = displayedSongs.find((song) => song.id === selectedSongId) ?? displayedSongs[0];

  useEffect(() => {
    if (mode !== 'practice' || modeExplainer || showSortMenu) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      const target = event.target;
      if (target instanceof HTMLElement && (
        target.isContentEditable || target.closest('input, textarea, select, [role="dialog"]')
      )) return;
      const key = event.key.toLowerCase();
      if (!selectedSong || !['j', 'k', 'l'].includes(key)) return;
      event.preventDefault();
      if (key === 'k') {
        onSelectSong(selectedSong);
        return;
      }
      const index = displayedSongs.findIndex((song) => song.id === selectedSong.id);
      const nextIndex = Math.max(0, Math.min(displayedSongs.length - 1, index + (key === 'j' ? -1 : 1)));
      const nextSong = displayedSongs[nextIndex];
      setSelectedSongId(nextSong.id);
      songCardsRef.current.get(nextSong.id)?.focus({ preventScroll: true });
      songCardsRef.current.get(nextSong.id)?.scrollIntoView?.({ block: 'nearest' });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayedSongs, mode, modeExplainer, onSelectSong, selectedSong, showSortMenu]);

  const listenQueue = displayedSongs;
  const currentSong = listenQueue[currentSongIndex];
  const findNextPlayableIndex = useCallback((startIndex: number) => {
    for (let index = Math.max(0, startIndex); index < listenQueue.length; index += 1) {
      if (resolvePreferredAudioUrl(listenQueue[index], preferredAudioVersion)) {
        return index;
      }
    }
    return -1;
  }, [listenQueue, preferredAudioVersion]);

  useEffect(() => {
    if (mode !== 'listen' || !currentSong || resolvePreferredAudioUrl(currentSong, preferredAudioVersion)) {
      return;
    }

    const nextPlayableIndex = findNextPlayableIndex(currentSongIndex);
    if (nextPlayableIndex >= 0 && nextPlayableIndex !== currentSongIndex) {
      setCurrentSongIndex(nextPlayableIndex);
    }
  }, [currentSong, currentSongIndex, findNextPlayableIndex, mode, preferredAudioVersion]);

  const listenPracticeSession = useMemo<SessionState | null>(() => {
    if (!currentSong) {
      return null;
    }

    return {
      id: `playlist-listen-${playlist.id}-${currentSong.id}`,
      songId: currentSong.id,
      currentSongId: currentSong.id,
      currentSegmentIndex: 0,
      isLocked: false,
      ratings: [],
      startedAt: new Date().toISOString(),
    };
  }, [currentSong, playlist.id]);

  const handlePlaylistAudioPreferenceChange = (nextVersion: PreferredAudioVersion) => {
    if (nextVersion === preferredAudioVersion) {
      return;
    }

    flushSync(() => {
      onPreferredAudioVersionChange?.(nextVersion);
    });
  };

  const handleListenPlaybackComplete = useCallback(() => {
    const nextPlayableIndex = findNextPlayableIndex(currentSongIndex + 1);
    if (nextPlayableIndex === -1) {
      onExit();
      return;
    }

    setCurrentSongIndex(nextPlayableIndex);
    setListenPlaybackWarning(null);
    setListenAutoPlayToken((previous) => previous + 1);
  }, [currentSongIndex, findNextPlayableIndex, onExit]);

  const handleListenPlaybackBlocked = useCallback((message: string | null) => {
    setListenPlaybackWarning(getAutoDrillPlaybackWarning(message));
  }, []);

  const stopAutoDrill = useCallback(() => {
    autoDrillRunIdRef.current += 1;
    setPracticeMode('manual');
    setAutoDrillState('idle');
    setAutoDrillMessage(`${HANDS_FREE_LABEL} idle`);
    setMode('practice');
  }, []);

  const startAutoDrill = useCallback(() => {
    autoDrillRunIdRef.current += 1;
    setAutoDrillTransition({ kind: 'full' });
    autoDrillHandledCompletionRef.current = null;
    setMode('auto');
    setPracticeMode('auto-drill');
    setAutoDrillQueue(availableAutoDrillQueue);
    setAutoDrillIndex(0);
    setAutoDrillCompletedPasses({});
    setAutoDrillRunRatings({});
    autoDrillAudioFallbackItemRef.current = null;
    setAutoDrillPlaybackWarning(null);
    setAutoDrillMessage(`${HANDS_FREE_LABEL} starting`);
    setAutoDrillState(availableAutoDrillQueue.length > 0 ? 'announcing' : 'complete');
  }, [availableAutoDrillQueue]);

  const activateMode = useCallback((nextMode: PlaylistMode) => {
    if (nextMode === 'auto') {
      startAutoDrill();
      return;
    }

    if (practiceMode === 'auto-drill') {
      autoDrillRunIdRef.current += 1;
      setPracticeMode('manual');
      setAutoDrillState('idle');
    }

    if (nextMode === 'listen') {
      setListenAutoPlayToken((previous) => previous + 1);
      setListenPlaybackWarning(null);
      const firstPlayableIndex = findNextPlayableIndex(currentSongIndex);
      if (firstPlayableIndex >= 0) {
        setCurrentSongIndex(firstPlayableIndex);
      }
    }

    setMode(nextMode);
  }, [currentSongIndex, findNextPlayableIndex, practiceMode, startAutoDrill]);

  const requestModeChange = useCallback((nextMode: PlaylistMode) => {
    if ((nextMode === 'listen' || nextMode === 'auto') && !hasSeenModeExplainer(nextMode)) {
      setModeExplainer(nextMode);
      return;
    }

    activateMode(nextMode);
  }, [activateMode]);

  const dismissModeExplainer = useCallback(() => {
    setModeExplainer(null);
  }, []);

  const confirmModeExplainer = useCallback(() => {
    if (!modeExplainer) {
      return;
    }

    markModeExplainerSeen(modeExplainer);
    const nextMode = modeExplainer;
    setModeExplainer(null);
    activateMode(nextMode);
  }, [activateMode, modeExplainer]);

  const handleAutoDrillRatingsSaved = useCallback((ratings: SessionState["ratings"]) => {
    if (!currentAutoDrillItem) {
      return;
    }

    setRatingsBySongId((prev) => ({ ...prev, [currentAutoDrillItem.song.id]: ratings }));
    setRefetchTrigger((prev) => prev + 1);
  }, [currentAutoDrillItem]);

  const advanceAutoDrillSegment = useCallback((
    fromItem: AutoDrillQueueItem,
    options?: { continueWithoutPrompt?: boolean }
  ) => {
    if (autoDrillIndex >= autoDrillQueue.length - 1) {
      setAutoDrillState('complete');
      setAutoDrillMessage('Playlist complete.');
      setAutoDrillPlaybackWarning(null);
      return;
    }

    const nextItem = autoDrillQueue[autoDrillIndex + 1];
    const sameSong = nextItem.song.id === fromItem.song.id;
    const continuesMasteredSong = options?.continueWithoutPrompt && sameSong;
    // On an automatic advance, use the gap as lead-in without replaying the previous section.
    const gapMs = nextItem.segment.startMs - fromItem.segment.endMs;
    setAutoDrillTransition({
      kind: continuesMasteredSong ? 'continuous' : sameSong ? 'quick' : 'full',
      prerollMs: sameSong ? Math.max(0, Math.min(AUTO_DRILL_PREROLL_MS, gapMs)) : undefined,
    });
    setAutoDrillIndex((prev) => Math.min(prev + 1, Math.max(autoDrillQueue.length - 1, 0)));
    setAutoDrillState('announcing');
    setAutoDrillPlaybackWarning(null);
    setAutoDrillMessage(continuesMasteredSong
      ? `Playing ${nextItem.segment.label}.`
      : sameSong ? 'Next' : nextItem.song.title);
  }, [autoDrillIndex, autoDrillQueue]);

  const jumpAutoDrillSegment = useCallback((targetIndex: number, direction: 'previous' | 'next') => {
    if (
      !currentAutoDrillItem ||
      practiceMode !== 'auto-drill' ||
      autoDrillState === 'idle' ||
      autoDrillState === 'complete' ||
      targetIndex < 0 ||
      targetIndex >= autoDrillQueue.length ||
      targetIndex === autoDrillIndex
    ) {
      return;
    }

    const targetItem = autoDrillQueue[targetIndex];
    if (!targetItem) {
      return;
    }

    autoDrillHandledCompletionRef.current = null;
    setAutoDrillCompletedPasses((prev) => ({
      ...prev,
      [targetItem.id]: 0,
    }));
    setAutoDrillTransition({
      kind: direction === 'previous' ? 'previous' : targetItem.song.id === currentAutoDrillItem.song.id ? 'quick' : 'full',
    });
    setAutoDrillIndex(targetIndex);
    setAutoDrillState('announcing');
    setAutoDrillPlaybackWarning(null);
    setAutoDrillMessage(direction === 'previous'
      ? 'Previous'
      : targetItem.song.id === currentAutoDrillItem.song.id ? 'Next' : targetItem.song.title);
  }, [autoDrillIndex, autoDrillQueue, autoDrillState, currentAutoDrillItem, practiceMode]);

  const handlePrevAutoDrillSegment = useCallback(() => {
    jumpAutoDrillSegment(autoDrillIndex - 1, 'previous');
  }, [autoDrillIndex, jumpAutoDrillSegment]);

  const handleNextAutoDrillSegment = useCallback(() => {
    jumpAutoDrillSegment(autoDrillIndex + 1, 'next');
  }, [autoDrillIndex, jumpAutoDrillSegment]);

  const handleNextAutoDrillSong = useCallback(() => {
    if (!currentAutoDrillItem || practiceMode !== 'auto-drill' || autoDrillState === 'idle' || autoDrillState === 'complete') {
      return;
    }

    const nextSongIndex = autoDrillQueue.findIndex(
      (item, index) => index > autoDrillIndex && item.song.id !== currentAutoDrillItem.song.id
    );
    if (nextSongIndex >= 0) {
      jumpAutoDrillSegment(nextSongIndex, 'next');
    }
  }, [autoDrillIndex, autoDrillQueue, autoDrillState, currentAutoDrillItem, jumpAutoDrillSegment, practiceMode]);

  const handleAutoDrillPlaybackComplete = useCallback((segmentId: string, cardRating: MemoryRating | null | undefined) => {
    if (
      practiceMode !== 'auto-drill' ||
      autoDrillState !== 'playing'
    ) {
      return;
    }

    if (!currentAutoDrillItem) {
      setAutoDrillState('complete');
      setAutoDrillMessage('Playlist complete.');
      return;
    }
    if (segmentId !== currentAutoDrillItem.segment.id) {
      return;
    }

    const completionKey = `${currentAutoDrillItem.id}:${autoDrillPlayToken}`;
    if (autoDrillHandledCompletionRef.current === completionKey) {
      return;
    }
    autoDrillHandledCompletionRef.current = completionKey;

    const completedPasses = (autoDrillCompletedPasses[currentAutoDrillItem.id] ?? 0) + 1;
    const songRatings = ratingsBySongId[currentAutoDrillItem.song.id];
    const savedRating = songRatings?.filter((rating) => rating.segmentId === segmentId)
      .sort((a, b) => Date.parse(b.ratedAt) - Date.parse(a.ratedAt))[0]?.rating;
    const activeRating = autoDrillRunRatings[currentAutoDrillItem.id]
      ?? (cardRating === undefined ? savedRating : cardRating ?? undefined);
    const ratingsUnavailable = accountProgressEnabled && !songRatings && cardRating === undefined;
    const targetPasses = ratingsUnavailable && activeRating === undefined ? 1 : getAutoDrillTargetPasses(activeRating);
    const shouldReplaySegment = completedPasses < targetPasses;

    setAutoDrillCompletedPasses((prev) => ({
      ...prev,
      [currentAutoDrillItem.id]: completedPasses,
    }));
    setAutoDrillPlaybackWarning(null);

    if (shouldReplaySegment) {
      setAutoDrillTransition({ kind: 'again' });
      setAutoDrillState('repeating');
      setAutoDrillMessage('Again');
      return true;
    }

    advanceAutoDrillSegment(currentAutoDrillItem, {
      continueWithoutPrompt: activeRating === 5,
    });
    return autoDrillQueue[autoDrillIndex + 1]?.song.id === currentAutoDrillItem.song.id;
  }, [
    accountProgressEnabled,
    advanceAutoDrillSegment,
    autoDrillCompletedPasses,
    autoDrillIndex,
    autoDrillPlayToken,
    autoDrillQueue,
    autoDrillState,
    currentAutoDrillItem,
    practiceMode,
    autoDrillRunRatings,
    ratingsBySongId,
  ]);

  const handleAutoDrillPlaybackBlocked = useCallback((message: string | null) => {
    const alternateVersion: PreferredAudioVersion | null =
      preferredAudioVersion === 'part' && currentAutoDrillItem?.song.alternateAudioUrl?.trim()
        ? 'blend'
        : preferredAudioVersion === 'blend' && currentAutoDrillItem?.song.audioUrl?.trim()
          ? 'part'
          : null;
    if (
      message &&
      !isPlaybackPermissionBlockMessage(message) &&
      alternateVersion &&
      onPreferredAudioVersionChange &&
      currentAutoDrillItem &&
      autoDrillAudioFallbackItemRef.current !== currentAutoDrillItem.id
    ) {
      autoDrillAudioFallbackItemRef.current = currentAutoDrillItem.id;
      onPreferredAudioVersionChange(alternateVersion);
      setAutoDrillTransition({ kind: 'again' });
      setAutoDrillPlaybackWarning(
        `${preferredAudioVersion === 'part' ? 'Part' : 'Blend'} audio could not load. Retrying with ${alternateVersion === 'part' ? 'Part' : 'Blend'} audio.`
      );
      setAutoDrillMessage(`Retrying with ${alternateVersion === 'part' ? 'Part' : 'Blend'} audio.`);
      setAutoDrillState('repeating');
      return;
    }

    if (
      message &&
      !isPlaybackPermissionBlockMessage(message) &&
      currentAutoDrillItem &&
      autoDrillAudioFallbackItemRef.current === currentAutoDrillItem.id
    ) {
      return;
    }

    setAutoDrillPlaybackWarning(getAutoDrillPlaybackWarning(message));
  }, [
    currentAutoDrillItem,
    onPreferredAudioVersionChange,
    preferredAudioVersion,
  ]);

  const handleAutoDrillRatingSubmitted = useCallback((rating: MemoryRating) => {
    if (
      !currentAutoDrillItem ||
      practiceMode !== 'auto-drill' ||
      autoDrillState === 'idle' ||
      autoDrillState === 'complete'
    ) {
      return;
    }

    setAutoDrillRunRatings((prev) => ({
      ...prev,
      [currentAutoDrillItem.id]: rating,
    }));
    setAutoDrillPlaybackWarning(null);
    setAutoDrillMessage(`Rated ${rating}.`);

    if (autoDrillState !== 'playing') {
      const completedPasses = autoDrillCompletedPasses[currentAutoDrillItem.id] ?? 0;
      const targetPasses = getAutoDrillTargetPasses(rating);
      if (completedPasses >= targetPasses) {
        advanceAutoDrillSegment(currentAutoDrillItem, {
          continueWithoutPrompt: rating === 5,
        });
        return;
      }
      setAutoDrillTransition({ kind: 'again' });
      setAutoDrillState('repeating');
      setAutoDrillMessage('Again');
    }
  }, [advanceAutoDrillSegment, autoDrillCompletedPasses, autoDrillState, currentAutoDrillItem, practiceMode]);

  useEffect(() => {
    if (practiceMode !== 'auto-drill') {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        stopAutoDrill();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [practiceMode, stopAutoDrill]);

  useEffect(() => {
    if (practiceMode !== 'auto-drill') {
      return;
    }

    if (autoDrillState === 'complete') {
      autoDrillRunIdRef.current += 1;
      setAutoDrillMessage('Playlist complete.');
      if (autoDrillQueue.length > 0) {
        const redirectTimer = window.setTimeout(stopAutoDrill, AUTO_DRILL_COMPLETION_REDIRECT_DELAY_MS);
        return () => window.clearTimeout(redirectTimer);
      }
      return;
    }

    if (!currentAutoDrillItem) {
      setAutoDrillState('complete');
      return;
    }

    if (autoDrillState !== 'announcing' && autoDrillState !== 'repeating') {
      return;
    }
    if (accountProgressEnabled && ratingsLoadedForPlaylist !== playlist.id) return;

    const runId = autoDrillRunIdRef.current + 1;
    autoDrillRunIdRef.current = runId;
    let cancelled = false;

    const runTransition = async () => {
      const transition = autoDrillTransition.kind;

      if (autoDrillState === 'repeating' || transition === 'again') {
        setAutoDrillMessage('Again');
      } else if (transition === 'previous') {
        setAutoDrillMessage('Previous');
      } else if (transition === 'quick') {
        setAutoDrillMessage('Next');
      } else if (transition !== 'continuous') {
        setAutoDrillMessage(currentAutoDrillItem.song.title);
      }

      await Promise.resolve();

      if (cancelled || autoDrillRunIdRef.current !== runId) {
        return;
      }

      setAutoDrillState('playing');
      setAutoDrillMessage(`Playing ${currentAutoDrillItem.segment.label}.`);
      autoDrillHandledCompletionRef.current = null;
      setAutoDrillPlayToken((prev) => prev + 1);
    };

    void runTransition();

    return () => {
      cancelled = true;
    };
  }, [accountProgressEnabled, autoDrillIndex, autoDrillQueue.length, autoDrillState, autoDrillTransition, currentAutoDrillItem, playlist.id, practiceMode, ratingsLoadedForPlaylist, stopAutoDrill]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SORT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (
          parsed !== null &&
          typeof parsed === 'object' &&
          'key' in parsed && 'asc' in parsed &&
          ['alphabetical', 'date-added', 'date-practiced', 'memory-score'].includes((parsed as SongSortState).key) &&
          typeof (parsed as SongSortState).asc === 'boolean'
        ) {
          setSort(normalizeSort(parsed as SongSortState));
        }
      }
    } catch {
      // Ignore malformed persisted sorting preferences.
    }
  }, []);

  const updateSort = (next: SongSortState) => {
    const normalized = normalizeSort(next);
    setSort(normalized);
    try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(normalized)); } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!accountProgressEnabled) {
      return;
    }
    const load = async () => {
      try {
        const res = await fetch(`/api/playlists/${playlist.id}/knowledge`, {
          headers: userScopedHeaders,
        });
        if (res.ok) {
          const data = (await res.json()) as { score?: number };
          setPlaylistScore(Math.min(Math.round(data.score ?? 0), 100));
        }
      } catch { /* ignore */ }
    };
    void load();
  }, [accountProgressEnabled, playlist.id, refetchTrigger, userScopedHeaders]);

  useEffect(() => {
    if (accountProgressEnabled) {
      return;
    }
    const ratedSegments = Object.values(ratingsBySongId).flat();
    if (ratedSegments.length === 0) {
      setPlaylistScore(0);
      return;
    }
    const totalSegments = livePlaylist.songs.reduce((total, song) => total + song.segments.length, 0);
    const scoreTotal = ratedSegments.reduce((total, rating) => total + rating.rating * 20, 0);
    setPlaylistScore(totalSegments > 0 ? Math.round(scoreTotal / totalSegments) : 0);
  }, [accountProgressEnabled, livePlaylist.songs, ratingsBySongId]);

  useEffect(() => {
    const handleRatingsUpdated = () => {
      setRefetchTrigger(prev => prev + 1);
    };
    window.addEventListener('ratingsUpdated', handleRatingsUpdated);
    window.addEventListener('online', handleRatingsUpdated);
    return () => {
      window.removeEventListener('ratingsUpdated', handleRatingsUpdated);
      window.removeEventListener('online', handleRatingsUpdated);
    };
  }, []);

  useEffect(() => {
    const maybePrecachePlaylist = async () => {
      if (!accountProgressEnabled) {
        return;
      }
      if (typeof window === 'undefined' || !('caches' in window)) {
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return;
      }

      const connection = (navigator as Navigator & {
        connection?: { effectiveType?: string; saveData?: boolean };
      }).connection;

      if (connection?.saveData) {
        return;
      }

      const effectiveType = connection?.effectiveType ?? '';
      if (effectiveType.includes('2g')) {
        return;
      }

      try {
        const playlistCache = await window.caches.open(PLAYLIST_PRACTICE_CACHE_NAME);

        await Promise.allSettled(
          livePlaylist.songs.map(async (song) => {
            const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
            const songRequest = new Request(new URL(`/api/songs/${song.id}`, origin), {
              headers: userScopedHeaders,
            });
            const songResponse = await fetch(songRequest, { cache: 'force-cache' });
            if (songResponse.ok) {
              await playlistCache.put(songRequest, songResponse.clone());
            }
          })
        );
      } catch {
        // Pre-cache failures should never block practice.
      }
    };

    void maybePrecachePlaylist();
  }, [accountProgressEnabled, livePlaylist.songs, userScopedHeaders]);

  if (livePlaylist.songs.length === 0) {
    return (
      <section data-testid="playlist-practice-empty" className="space-y-4">
        <header className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1 text-sm text-gray-600">
              <button
                data-testid="playlist-practice-exit"
                className="hover:text-indigo-700 hover:underline"
                onClick={onExit}
              >
                Playlists
              </button>
              <span>/</span>
              <span className="text-gray-900">{livePlaylist.name}</span>
            </div>
            {onManage ? (
              <button
                data-testid="playlist-practice-manage"
                aria-label="Edit Playlist"
                title="Edit Playlist"
                className="flex h-10 w-10 items-center justify-center rounded bg-indigo-600 text-white hover:bg-indigo-700"
                onClick={onManage}
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
            ) : null}
          </div>
          <p className="text-gray-600">No songs in this playlist yet.</p>
          <div className="flex gap-2">
            <button className="rounded border border-gray-300 px-3 py-2" onClick={onExit}>
              Back to Playlists
            </button>
          </div>
        </header>
      </section>
    );
  }

  return (
    <section data-testid="playlist-practice-view" className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <button
            type="button"
            data-testid="playlist-practice-exit"
            aria-label="Back to playlists"
            title="Back to playlists"
            className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gray-300 bg-white text-gray-700 hover:border-indigo-400 hover:text-indigo-700"
            onClick={onExit}
          >
            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <path d="M19 12H5" />
              <path d="m12 19-7-7 7-7" />
            </svg>
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-2xl font-bold text-gray-900">{livePlaylist.name}</h2>
            <p data-testid="playlist-practice-score" className="text-sm font-medium text-indigo-700">
              Playlist Knowledge: {playlistScore}%
            </p>
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto sm:flex-nowrap">
          <div className="inline-flex h-10 min-w-0 max-w-full rounded border border-indigo-300 bg-white p-0.5">
            {([
              ['practice', modeLabel.practice],
              ['auto', modeLabel.auto],
              ['listen', modeLabel.listen],
            ] as const).map(([nextMode, label]) => (
              <button
                key={nextMode}
                type="button"
                data-testid={`playlist-mode-${nextMode}`}
                aria-pressed={mode === nextMode}
                onClick={() => requestModeChange(nextMode)}
                className={`rounded px-2.5 text-xs font-semibold sm:px-3 sm:text-sm ${
                  mode === nextMode
                    ? 'bg-indigo-600 text-white'
                    : 'text-indigo-700 hover:bg-indigo-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {mode !== 'listen' ? (
            <div
              className="inline-flex h-10 shrink-0 rounded border border-slate-300 bg-white p-0.5"
              data-testid="playlist-audio-preference-toggle"
              title="Default audio version"
            >
              {([
                ['part', 'Part'],
                ['blend', 'Blend'],
              ] as const).map(([version, label]) => (
                <button
                  key={version}
                  type="button"
                  data-testid={`playlist-audio-preference-${version}`}
                  aria-pressed={preferredAudioVersion === version}
                  onClick={() => handlePlaylistAudioPreferenceChange(version)}
                  className={`rounded px-2.5 text-xs font-semibold sm:px-3 sm:text-sm ${
                    preferredAudioVersion === version
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {onManage ? (
            <button
              data-testid="playlist-practice-manage"
              aria-label="Edit Playlist"
              title="Edit Playlist"
              className="ml-auto flex h-10 w-10 shrink-0 items-center justify-center rounded border border-indigo-300 text-indigo-700 hover:bg-indigo-50 sm:ml-0"
              onClick={onManage}
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
            </button>
          ) : null}
        </div>
      </header>

      {modeExplainer ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4" role="dialog" aria-modal="true" aria-labelledby="playlist-mode-explainer-title">
          <div className="w-full max-w-md rounded-xl border border-indigo-100 bg-white p-5 shadow-xl">
            <p className="text-sm font-semibold uppercase tracking-wide text-indigo-700">Playlist mode</p>
            <h3 id="playlist-mode-explainer-title" className="mt-2 text-xl font-semibold text-gray-950">
              {modeExplainerCopy[modeExplainer].title}
            </h3>
            <p className="mt-3 text-sm leading-6 text-gray-700">
              {modeExplainerCopy[modeExplainer].description}
            </p>
            <p className="mt-2 text-sm leading-6 text-gray-600">
              {modeExplainerCopy[modeExplainer].detail}
            </p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                data-testid="playlist-mode-explainer-cancel"
                onClick={dismissModeExplainer}
                className="rounded border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="playlist-mode-explainer-continue"
                onClick={confirmModeExplainer}
                className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {mode === 'practice' && (
        <>
          {/* Sort toolbar */}
          <div className="flex items-center gap-2">
            <SongSortMenu
              sort={sort}
              isOpen={showSortMenu}
              testIdPrefix="playlist-sort"
              directionLabels={sortDirLabel}
              defaultAscForKey={defaultAscForKey}
              onOpenChange={setShowSortMenu}
              onSortChange={updateSort}
            />
          </div>

          <p className="text-xs text-gray-500">J / L: previous / next song · K: practice selected song</p>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" data-testid="playlist-song-grid">
            {displayedSongs.map((song) => {
              const mastery = Math.max(0, Math.min(100, Math.round(song.masteryPercent ?? 0)));
              const masteryColor = getMasteryGradientColor(mastery);
              const shouldRenderLabelInsideBar = mastery >= 10;
              const hasPartAudio = Boolean(song.audioUrl?.trim());
              const hasBlendAudio = Boolean(song.alternateAudioUrl?.trim());
              const hasSegments = song.segments.length > 0;
              const hasMidiContour = Boolean(song.hasMidiContour);
              const lastPerformedLabel = getLastPerformedLabel(song.lastPerformedAt);
              const ratingDistribution = getSongRatingDistribution(ratingsBySongId[song.id] ?? [], song.segments.map((segment) => segment.id));
              const maxRatingCount = Math.max(...ratingDistribution, 1);
              return (
                <div
                  key={song.id}
                  data-testid={`playlist-practice-song-${song.id}`}
                  ref={(node) => { if (node) songCardsRef.current.set(song.id, node); else songCardsRef.current.delete(song.id); }}
                  role="button"
                  tabIndex={0}
                  aria-label={`Practice ${song.title}`}
                  aria-current={selectedSong?.id === song.id ? 'true' : undefined}
                  onFocus={() => setSelectedSongId(song.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectSong(song);
                    }
                  }}
                  className={`relative bg-white p-6 pt-10 rounded-lg shadow hover:shadow-md transition-shadow cursor-pointer border-2 ${selectedSong?.id === song.id ? 'border-indigo-500' : 'border-transparent'}`}
                  onClick={() => onSelectSong(song)}
                >
                  <div className="absolute inset-x-0 top-0 h-6 rounded-t-lg border-b border-black/5 bg-gray-100">
                    <div
                      className="relative h-full rounded-tl-lg"
                      data-testid={`playlist-practice-mastery-fill-${song.id}`}
                      style={{ width: `${mastery}%`, backgroundColor: masteryColor }}
                    >
                      {shouldRenderLabelInsideBar ? (
                        <span
                          data-testid={`playlist-practice-mastery-label-${song.id}`}
                          className={`absolute right-1 top-1/2 -translate-y-1/2 text-[11px] font-semibold ${mastery >= 90 ? 'text-white' : 'text-slate-950'}`}
                        >
                          {mastery}%
                        </span>
                      ) : null}
                    </div>
                    {!shouldRenderLabelInsideBar ? (
                      <span
                        data-testid={`playlist-practice-mastery-label-${song.id}`}
                        className="absolute top-1/2 -translate-y-1/2 text-[11px] font-semibold text-gray-700"
                        style={{ left: `calc(${mastery}% + 4px)` }}
                      >
                        {mastery}%
                      </span>
                    ) : null}
                  </div>

                  <div
                    className="absolute right-3 top-8 flex h-8 items-end gap-0.5"
                    role="img"
                    aria-label={`Segment ratings: ${ratingDistribution.map((count, index) => `score ${index}: ${count}`).join(', ')}`}
                    data-testid={`playlist-practice-rating-distribution-${song.id}`}
                  >
                    {ratingDistribution.map((count, index) => (
                      <div
                        key={index}
                        title={`Score ${index}: ${count} ${count === 1 ? 'segment' : 'segments'}`}
                        className="w-1.5 rounded-t-sm"
                        style={{
                          height: `${Math.max(count > 0 ? 3 : 1, (count / maxRatingCount) * 32)}px`,
                          backgroundColor: getMasteryColor(index * 20),
                        }}
                      />
                    ))}
                  </div>
                  <h3 className="mb-2 pr-12 text-xl font-semibold text-gray-900">{song.title}</h3>
                  <div className="mt-3 space-y-1 border-t border-gray-100 pt-2">
                    <p className="text-xs text-gray-500" data-testid={`playlist-practice-last-practiced-${song.id}`}>
                      {getLastPracticedLabel(song.lastPracticedAt)}
                      {song.memoryReviewDue && <span className="ml-2 font-medium text-amber-700">Memorization review due</span>}
                    </p>
                    <p
                      className={`text-xs ${lastPerformedLabel === 'Never performed' ? 'text-gray-500' : 'text-indigo-700'}`}
                      data-testid={`playlist-practice-last-performed-${song.id}`}
                    >
                      {lastPerformedLabel}
                    </p>
                    <div className="mt-2 flex justify-end">
                      <SongReadinessIcons
                        hasPartAudio={hasPartAudio}
                        hasBlendAudio={hasBlendAudio}
                        hasSegments={hasSegments}
                        hasMidiContour={hasMidiContour}
                        testIdPrefix={`playlist-practice-song-${song.id}`}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {mode === 'auto' && (
        <div className="space-y-3" data-testid="playlist-auto-drill">
          <div
            aria-live="polite"
            data-testid="auto-drill-live"
            className="sr-only"
          >
            {autoDrillMessage}
          </div>

          {autoDrillPlaybackWarning ? (
            <div
              data-testid="auto-drill-playback-warning"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800"
            >
              {getAutoDrillPlaybackWarning(autoDrillPlaybackWarning)}
            </div>
          ) : null}

          {!currentAutoDrillItem ? (
            <div className="rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              This playlist needs songs with audio and segments before {HANDS_FREE_LABEL} can start.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2">
                <div className="min-w-0 flex-1" data-testid="auto-drill-current-segment">
                  <p className="truncate text-sm font-semibold text-gray-950">
                    {currentAutoDrillItem.song.title}
                    {currentAutoDrillItem.song.artist ? ` - ${currentAutoDrillItem.song.artist}` : ''}
                  </p>
                  <p className="truncate text-xs text-gray-600">
                    {currentAutoDrillItem.segment.label} - Song {currentAutoDrillItem.songIndex + 1} - Segment {currentAutoDrillItem.segmentIndex + 1}
                  </p>
                </div>
                {autoDrillState === 'playing' ? (
                  <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">
                    Listening
                  </span>
                ) : practiceMode === 'auto-drill' && autoDrillState !== 'complete' ? (
                  <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900">
                    Rating optional
                  </span>
                ) : null}
                {practiceMode === 'auto-drill' && autoDrillState !== 'idle' ? (
                  <button
                    type="button"
                    data-testid="auto-drill-exit"
                    aria-label={`Exit ${HANDS_FREE_LABEL}`}
                    onClick={stopAutoDrill}
                    className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Exit
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="auto-drill-start"
                    aria-label={`Start ${HANDS_FREE_LABEL}`}
                    onClick={startAutoDrill}
                    disabled={availableAutoDrillQueue.length === 0}
                    className="rounded bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                  >
                    Start
                  </button>
                )}
              </div>

              {autoDrillPracticeSession ? (
                <div className="min-h-0" data-testid="auto-drill-practice-surface">
                  <PracticeView
                    embedded
                    song={currentAutoDrillItem.song}
                    userId={userId}
                    persistProgress={persistProgress}
                    progressStorage={progressStorage}
                    readOnlyDataUserId={readOnlyDataUserId}
                    sharedPlaylistToken={sharedPlaylistToken}
                    sharedPlaylistId={sharedPlaylistId}
                    initialSession={autoDrillPracticeSession}
                    onRatingsSaved={handleAutoDrillRatingsSaved}
                    breadcrumbRootLabel={HANDS_FREE_LABEL}
                    onBreadcrumbRootClick={stopAutoDrill}
                    onNextSong={handleNextAutoDrillSong}
                    segmentPrerollMs={autoDrillTransition.prerollMs ?? AUTO_DRILL_PREROLL_MS}
                    preferredAudioVersion={preferredAudioVersion}
                    onPreferredAudioVersionChange={onPreferredAudioVersionChange}
                    collapseLyricLineBreaks={collapseLyricLineBreaks}
                    lyricSize="large"
                    playScope="segment"
                    autoPlayToken={autoDrillState === 'playing' ? autoDrillPlayToken : 0}
                    reducedControls={practiceMode === 'auto-drill'}
                    showSegmentNavigationControls={practiceMode === 'auto-drill'}
                    ratingKeysEnabled={practiceMode === 'auto-drill'}
                    onSegmentPlaybackComplete={handleAutoDrillPlaybackComplete}
                    onRatingSubmitted={handleAutoDrillRatingSubmitted}
                    onAutoPlayBlocked={handleAutoDrillPlaybackBlocked}
                    onHandsFreeGlitch={handleHandsFreeGlitch}
                    onPrevSegment={handlePrevAutoDrillSegment}
                    onNextSegment={handleNextAutoDrillSegment}
                    canUsePrevSegment={autoDrillIndex > 0}
                    canUseNextSegment={autoDrillIndex < autoDrillQueue.length - 1}
                    practiceTimeTrackingEnabled={progressStorage !== 'none'}
                    practiceTimeSource="playlist-auto"
                    handsFreeViewport
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      {mode === 'listen' && currentSong && (
        <div data-testid="playlist-listen-full-display" className="space-y-2">
          {listenPlaybackWarning ? (
            <div
              data-testid="playlist-listen-playback-warning"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800"
            >
              {listenPlaybackWarning}
            </div>
          ) : null}
          {listenPracticeSession ? (
            <PracticeView
              key={`playlist-listen-${currentSong.id}`}
              song={currentSong}
              userId={userId}
              persistProgress={persistProgress}
              progressStorage={progressStorage}
              readOnlyDataUserId={readOnlyDataUserId}
              sharedPlaylistToken={sharedPlaylistToken}
              sharedPlaylistId={sharedPlaylistId}
              initialSession={listenPracticeSession}
              breadcrumbRootLabel="Playlists"
              onBreadcrumbRootClick={onExit}
              onNextSong={handleListenPlaybackComplete}
              canUseNextSong={findNextPlayableIndex(currentSongIndex + 1) >= 0}
              preferredAudioVersion={preferredAudioVersion}
              onPreferredAudioVersionChange={onPreferredAudioVersionChange}
              collapseLyricLineBreaks={collapseLyricLineBreaks}
              lyricSize="large"
              playScope="song"
              autoPlayToken={listenAutoPlayToken}
              onSongPlaybackComplete={handleListenPlaybackComplete}
              onAutoPlayBlocked={handleListenPlaybackBlocked}
              practiceTimeTrackingEnabled={progressStorage !== 'none'}
              practiceTimeSource="playlist-listen"
              handsFreeViewport
            />
          ) : null}
        </div>
      )}

      {mode === 'listen' && !currentSong && (
        <div className="rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          This playlist does not have any songs yet.
        </div>
      )}
    </section>
  );
}
