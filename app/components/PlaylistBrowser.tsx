"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildUserScopedCacheKey, readCachedJson, writeCachedJson } from '../lib/localJsonCache';
import { isResponseForAnotherUser, isScopedResponse } from '../lib/clientCacheScope';
import { withUserIdHeader } from '../lib/userContext';
import type { Playlist } from '../types';
import { getMasteryColor } from '../lib/masteryColors';

type PlaylistListItem = {
  id: string;
  name: string;
  eventDate?: string;
  performanceStatus?: PlaylistPerformanceStatus | null;
  isRetired: boolean;
  isPublic?: boolean;
  publishedAt?: string | null;
  shareToken?: string | null;
  sharedAt?: string | null;
  createdAt: string;
  songCount: number;
  knowledgePercent?: number;
  ratingDistribution?: [number, number, number, number, number, number];
  healthStats?: PlaylistHealthStats;
  songs?: Playlist['songs'];
};

type PlaylistPerformanceStatus = 'Performed' | 'Recorded' | 'Absent' | 'Sick' | 'Canceled';
type PlaylistSortMode = 'performanceDate' | 'name';
type ArchivedYearFilter = 'all' | string;

const PLAYLIST_PERFORMANCE_STATUSES: PlaylistPerformanceStatus[] = ['Performed', 'Recorded', 'Absent', 'Sick', 'Canceled'];

function sortPlaylists(list: PlaylistListItem[], sortMode: PlaylistSortMode) {
  return [...list].sort((a, b) => {
    if (sortMode === 'name') {
      return a.name.localeCompare(b.name) || (b.eventDate ?? '').localeCompare(a.eventDate ?? '') || b.createdAt.localeCompare(a.createdAt);
    }

    const aDate = a.eventDate ?? '';
    const bDate = b.eventDate ?? '';
    if (aDate || bDate) {
      return (bDate ? 1 : 0) - (aDate ? 1 : 0) || aDate.localeCompare(bDate) || a.name.localeCompare(b.name);
    }
    return b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name);
  });
}

type PlaylistHealthStats = {
  songsWithPartAudio: number;
  songsWithBlendAudio: number;
  songsWithSegments: number;
  songsWithMidiContour: number;
};

type CachedPlaylistListPayload = {
  playlists: PlaylistListItem[];
  knowledgeByPlaylist: Record<string, number>;
  statsByPlaylist: Record<string, PlaylistHealthStats>;
};

const EMPTY_PLAYLIST_STATS: PlaylistHealthStats = {
  songsWithPartAudio: 0,
  songsWithBlendAudio: 0,
  songsWithSegments: 0,
  songsWithMidiContour: 0,
};

function PublicSharedIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 0 20" />
      <path d="M12 2a15.3 15.3 0 0 0 0 20" />
    </svg>
  );
}

function UrlSharedIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
    >
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

interface PlaylistBrowserProps {
  onSelectPlaylist: (playlist: Playlist) => void;
  onManagePlaylist: (playlist: Playlist) => void;
  userId?: string;
  refreshTrigger?: number;
}

export function PlaylistBrowser({ onSelectPlaylist, onManagePlaylist, userId, refreshTrigger }: PlaylistBrowserProps) {
  const [playlists, setPlaylists] = useState<PlaylistListItem[]>([]);
  const [knowledgeByPlaylist, setKnowledgeByPlaylist] = useState<Record<string, number>>({});
  const [statsByPlaylist, setStatsByPlaylist] = useState<Record<string, PlaylistHealthStats>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archivedYearFilter, setArchivedYearFilter] = useState<ArchivedYearFilter>('all');
  const [sortMode, setSortMode] = useState<PlaylistSortMode>('performanceDate');
  const [showCreate, setShowCreate] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createEventDate, setCreateEventDate] = useState('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [openActionsId, setOpenActionsId] = useState<string | null>(null);
  const [refetchTrigger, setRefetchTrigger] = useState(0);
  const latestFetchIdRef = useRef(0);
  const fetchControllerRef = useRef<AbortController | null>(null);

  const withUserHeader = useCallback((init?: RequestInit): RequestInit | undefined => {
    const scopedInit: RequestInit = {
      ...init,
      cache: 'no-store',
    };
    return withUserIdHeader(scopedInit, userId);
  }, [userId]);

  const request = useCallback((url: string, init?: RequestInit) => {
    const scopedInit = withUserHeader(init);
    return scopedInit ? fetch(url, scopedInit) : fetch(url);
  }, [withUserHeader]);

  const fetchPlaylists = useCallback(async (includeRetired: boolean) => {
    const fetchId = latestFetchIdRef.current + 1;
    latestFetchIdRef.current = fetchId;
    fetchControllerRef.current?.abort();
    const controller = new AbortController();
    fetchControllerRef.current = controller;
    const cacheKey = buildUserScopedCacheKey('playlists-v2', userId, includeRetired ? 'retired' : 'active');
    const cached = readCachedJson<CachedPlaylistListPayload>(cacheKey);
    const hasCachedPlaylists = cached !== null && Array.isArray(cached.value.playlists);
    if (cached && hasCachedPlaylists) {
      setPlaylists(sortPlaylists(cached.value.playlists, sortMode));
      setKnowledgeByPlaylist(cached.value.knowledgeByPlaylist ?? {});
      setStatsByPlaylist(cached.value.statsByPlaylist ?? {});
      setLoading(false);
      setError(null);
    }

    setLoading(!hasCachedPlaylists);
    setError(null);
    try {
      const query = includeRetired ? '?includeRetired=true' : '';
      const response = await request(`/api/playlists${query}`, { signal: controller.signal });
      if (latestFetchIdRef.current !== fetchId) return;
      if (isResponseForAnotherUser(response, userId) || [401, 403, 409].includes(response.status)) {
        setPlaylists([]);
        setKnowledgeByPlaylist({});
        setStatsByPlaylist({});
        setError('Reload to use the current account.');
        return;
      }
      if (!response.ok) {
        throw new Error('Failed to load playlists');
      }
      const data = (await response.json()) as { playlists?: PlaylistListItem[] };
      const list = Array.isArray(data.playlists) ? data.playlists : [];
      if (latestFetchIdRef.current !== fetchId) {
        return;
      }
      setPlaylists(sortPlaylists(list, sortMode));
      const knowledge = Object.fromEntries(list.map((playlist) => [playlist.id, Math.min(Math.round(playlist.knowledgePercent ?? 0), 100)]));
      const stats = Object.fromEntries(list.map((playlist) => [playlist.id, playlist.healthStats ?? EMPTY_PLAYLIST_STATS]));
      setKnowledgeByPlaylist(knowledge);
      setStatsByPlaylist(stats);
      if (isScopedResponse(response, userId)) {
        writeCachedJson(cacheKey, { playlists: list, knowledgeByPlaylist: knowledge, statsByPlaylist: stats });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      if (latestFetchIdRef.current !== fetchId) {
        return;
      }
      if (!hasCachedPlaylists) {
        setError('Unable to load playlists right now.');
        setPlaylists([]);
        setKnowledgeByPlaylist({});
        setStatsByPlaylist({});
      }
    } finally {
      if (latestFetchIdRef.current === fetchId) {
        setLoading(false);
      }
    }
  }, [request, sortMode, userId]);

  useEffect(() => {
    void fetchPlaylists(showArchived);
  }, [fetchPlaylists, showArchived, refreshTrigger, userId, refetchTrigger]);

  useEffect(() => {
    return () => {
      fetchControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const handleRatingsUpdated = () => {
      setRefetchTrigger(prev => prev + 1);
    };
    window.addEventListener('ratingsUpdated', handleRatingsUpdated);
    return () => {
      window.removeEventListener('ratingsUpdated', handleRatingsUpdated);
    };
  }, []);

  const handleCreate = async () => {
    if (!createName.trim()) {
      setError('Playlist name is required.');
      return;
    }

    const response = await request('/api/playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: createName.trim(),
        eventDate: createEventDate || undefined,
      }),
    });

    if (!response.ok) {
      setError('Unable to create playlist right now.');
      return;
    }

    const createdPlaylist = (await response.json()) as PlaylistListItem;

    setCreateName('');
    setCreateEventDate('');
    setShowCreate(false);
    onManagePlaylist({ ...createdPlaylist, songs: [] } as Playlist);
  };

  const handleRetireToggle = async (playlist: PlaylistListItem, isRetired: boolean, performanceStatus?: PlaylistPerformanceStatus) => {
    const response = await request(`/api/playlists/${playlist.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isRetired, performanceStatus }),
    });

    if (!response.ok) {
      setError('Unable to update playlist status right now.');
      return;
    }

    await fetchPlaylists(showArchived);
  };

  const handlePerformanceStatusChange = async (playlist: PlaylistListItem, performanceStatus: PlaylistPerformanceStatus) => {
    const response = await request(`/api/playlists/${playlist.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ performanceStatus }),
    });

    if (!response.ok) {
      setError('Unable to update playlist status right now.');
      return;
    }

    setPlaylists((current) => sortPlaylists(
      current.map((item) => item.id === playlist.id ? { ...item, performanceStatus } : item),
      sortMode
    ));
  };

  const handleDuplicate = async (playlist: PlaylistListItem) => {
    const response = await request(`/api/playlists/${playlist.id}/duplicate`, {
      method: 'POST',
    });

    if (!response.ok) {
      setError('Unable to duplicate playlist right now.');
      return;
    }

    const duplicatedPlaylist = (await response.json()) as PlaylistListItem;
    await fetchPlaylists(showArchived);
    onManagePlaylist({ ...duplicatedPlaylist, songs: [] } as Playlist);
  };

  const handleDelete = async (playlistId: string) => {
    const response = await request(`/api/playlists/${playlistId}`, {
      method: 'DELETE',
    });

    if (!response.ok) {
      setError('Unable to delete playlist right now.');
      return;
    }

    setDeleteConfirmId(null);
    await fetchPlaylists(showArchived);
  };

  const archivedYearOptions = useMemo(() => Array.from(new Set(
    playlists
      .filter((playlist) => playlist.isRetired && playlist.eventDate)
      .map((playlist) => playlist.eventDate!.slice(0, 4))
      .filter((year) => /^\d{4}$/.test(year))
  )).sort((a, b) => b.localeCompare(a)), [playlists]);

  const visiblePlaylists = useMemo(() => {
    if (!showArchived || archivedYearFilter === 'all' || !archivedYearOptions.includes(archivedYearFilter)) {
      return playlists;
    }
    return playlists.filter((playlist) => playlist.eventDate?.startsWith(`${archivedYearFilter}-`));
  }, [archivedYearFilter, archivedYearOptions, playlists, showArchived]);

  return (
    <section data-testid="playlist-browser" className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          data-testid="new-playlist-button"
          className="rounded bg-indigo-600 px-4 py-2 text-white"
          onClick={() => setShowCreate((v) => !v)}
        >
          New Playlist
        </button>
        <button
          data-testid="toggle-archived-button"
          className="rounded border border-indigo-300 px-4 py-2 text-indigo-700"
          onClick={() => {
            setShowArchived((v) => !v);
            setArchivedYearFilter('all');
          }}
        >
          {showArchived ? 'Hide Archived' : 'Show Archived'}
        </button>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <span className="font-medium">Sort</span>
          <select
            data-testid="playlist-sort-mode"
            value={sortMode}
            onChange={(event) => setSortMode(event.target.value as PlaylistSortMode)}
            className="rounded border border-gray-300 bg-white px-3 py-2"
          >
            <option value="performanceDate">Performance date</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>

      {showArchived && archivedYearOptions.length > 0 ? (
        <div data-testid="archived-year-filters" className="flex flex-wrap items-center gap-2" aria-label="Archived playlist years">
          <span className="mr-1 text-sm font-medium text-gray-600">Year</span>
          <button
            type="button"
            data-testid="archived-year-all"
            aria-pressed={archivedYearFilter === 'all'}
            onClick={() => setArchivedYearFilter('all')}
            className={`rounded-full border px-3 py-1 text-sm font-semibold ${archivedYearFilter === 'all' ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-indigo-300 hover:text-indigo-700'}`}
          >
            All years
          </button>
          {archivedYearOptions.map((year) => {
            const yearCount = playlists.filter((playlist) => playlist.isRetired && playlist.eventDate?.startsWith(`${year}-`)).length;
            const isSelected = archivedYearFilter === year;
            return (
              <button
                key={year}
                type="button"
                data-testid={`archived-year-${year}`}
                aria-pressed={isSelected}
                onClick={() => setArchivedYearFilter(year)}
                className={`rounded-full border px-3 py-1 text-sm font-semibold ${isSelected ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-indigo-300 hover:text-indigo-700'}`}
              >
                {year} <span className={isSelected ? 'text-indigo-100' : 'text-gray-500'}>({yearCount})</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {showCreate ? (
        <div data-testid="new-playlist-form" className="rounded border border-gray-200 bg-white p-4">
          <div>
            <input
              data-testid="new-playlist-name"
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              placeholder="Playlist name"
              className="rounded border border-gray-300 px-3 py-2"
            />
            <input
              data-testid="new-playlist-event-date"
              type="date"
              value={createEventDate}
              onChange={(event) => setCreateEventDate(event.target.value)}
              className="ml-2 rounded border border-gray-300 px-3 py-2"
            />
          </div>
          <div className="mt-3 flex gap-2">
            <button data-testid="create-playlist-submit" className="rounded bg-indigo-600 px-3 py-2 text-white" onClick={() => void handleCreate()}>
              Create
            </button>
            <button data-testid="create-playlist-cancel" className="rounded border border-gray-300 px-3 py-2" onClick={() => setShowCreate(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div data-testid="playlist-error" className="rounded border border-red-200 bg-red-50 px-4 py-3 text-red-700">
          <div className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <button data-testid="dismiss-error" onClick={() => setError(null)} className="text-sm underline">Dismiss</button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div data-testid="playlist-loading" className="space-y-2">
          <div className="h-12 animate-pulse rounded bg-gray-200" />
          <div className="h-12 animate-pulse rounded bg-gray-200" />
          <div className="h-12 animate-pulse rounded bg-gray-200" />
        </div>
      ) : (
        <div data-testid="playlist-list" className="space-y-3">
          {visiblePlaylists.map((playlist) => {
            const retiredClass = playlist.isRetired ? 'text-gray-500 italic' : '';
            const playlistPayload = { ...playlist, songs: playlist.songs ?? [] } as Playlist;
            const knowledgePercent = Math.min(knowledgeByPlaylist[playlist.id] ?? 0, 100);
            const ratingDistribution = playlist.ratingDistribution ?? [0, 0, 0, 0, 0, 0];
            const maxRatingCount = Math.max(...ratingDistribution, 1);
            const stats = statsByPlaylist[playlist.id] ?? EMPTY_PLAYLIST_STATS;
            const totalSongs = Math.max(playlist.songCount ?? 0, 0);
            const healthMetrics = [
              { key: 'part-audio', label: 'Part audio', count: stats.songsWithPartAudio },
              { key: 'blend-audio', label: 'Blend audio', count: stats.songsWithBlendAudio },
              { key: 'sections', label: 'Sections', count: stats.songsWithSegments },
              { key: 'midi-contour', label: 'MIDI contour', count: stats.songsWithMidiContour },
            ] as const;
            const isPublicShared = Boolean(playlist.isPublic);
            const isUrlShared = Boolean(playlist.shareToken);
            return (
              <article
                key={playlist.id}
                data-testid={`playlist-row-${playlist.id}`}
                className={`rounded border border-gray-200 p-4 transition hover:border-indigo-300 ${retiredClass}`}
                style={{
                  backgroundImage: `linear-gradient(90deg, rgba(79, 70, 229, 0.15) 0%, rgba(79, 70, 229, 0.15) ${knowledgePercent}%, rgba(255, 255, 255, 1) ${knowledgePercent}%, rgba(255, 255, 255, 1) 100%)`,
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    data-testid={`playlist-open-${playlist.id}`}
                    className="min-w-0 flex-1 text-left"
                    onClick={() => onSelectPlaylist(playlistPayload)}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold" data-testid={`playlist-name-${playlist.id}`}>{playlist.name}</h3>
                      {isPublicShared ? (
                        <span
                          data-testid={`playlist-public-shared-${playlist.id}`}
                          title="Published in Shared for logged-in users"
                          aria-label="Published in Shared for logged-in users"
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                        >
                          <PublicSharedIcon />
                          Shared
                        </span>
                      ) : null}
                      {isUrlShared ? (
                        <span
                          data-testid={`playlist-url-shared-${playlist.id}`}
                          title="Shared by URL"
                          aria-label="Shared by URL"
                          className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800"
                        >
                          <UrlSharedIcon />
                          URL
                        </span>
                      ) : null}
                    </div>
                    {playlist.eventDate ? <p className="text-sm text-gray-500">{new Date(`${playlist.eventDate}T00:00:00`).toLocaleDateString()}</p> : null}
                    {playlist.isRetired && playlist.performanceStatus ? (
                      <p className="text-sm font-medium text-gray-600">{playlist.performanceStatus}</p>
                    ) : null}
                    <p className="text-xs text-gray-500">Songs: {totalSongs}</p>
                    <p className="text-sm font-semibold text-indigo-800" data-testid={`playlist-knowledge-${playlist.id}`}>
                      Knowledge: {knowledgePercent}%
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] lg:grid-cols-4" data-testid={`playlist-health-${playlist.id}`}>
                      {healthMetrics.map(({ key, label, count }) => {
                        const readyCount = Math.min(Math.max(count, 0), totalSongs);
                        const readyPercent = totalSongs > 0 ? Math.round((readyCount / totalSongs) * 100) : 0;
                        const isComplete = totalSongs > 0 && readyCount === totalSongs;
                        const completionLabel = totalSongs > 0
                          ? `${readyCount} of ${totalSongs} songs have ${label}`
                          : `No songs in playlist for ${label.toLowerCase()} readiness`;

                        return (
                          <div
                            key={key}
                            role="progressbar"
                            aria-label={`${label} readiness`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={readyPercent}
                            aria-valuetext={completionLabel}
                            title={completionLabel}
                            data-testid={`playlist-health-${playlist.id}-${key}`}
                            className={`relative overflow-hidden rounded border px-2 py-1 ${
                              isComplete
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-rose-200 bg-white/80 text-rose-800'
                            }`}
                          >
                            <span className="relative">{label} {readyCount}/{totalSongs}</span>
                            <div className="absolute inset-x-0 bottom-0 h-1 bg-rose-100" aria-hidden="true">
                              <div
                                data-testid={`playlist-health-${playlist.id}-${key}-fill`}
                                className="h-full bg-emerald-500"
                                style={{ width: `${readyPercent}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </button>

                  <div className="relative">
                    <div
                      className="mb-2 flex h-9 items-end justify-end gap-0.5"
                      role="img"
                      aria-label={`Segment ratings: ${ratingDistribution.map((count, index) => `score ${index}: ${count}`).join(', ')}`}
                      data-testid={`playlist-rating-distribution-${playlist.id}`}
                    >
                      {ratingDistribution.map((count, index) => (
                        <div
                          key={index}
                          title={`Score ${index}: ${count} ${count === 1 ? 'segment' : 'segments'}`}
                          className="w-2 rounded-t-sm"
                          style={{
                            height: `${Math.max(count > 0 ? 3 : 1, (count / maxRatingCount) * 36)}px`,
                            backgroundColor: getMasteryColor(index * 20),
                          }}
                        />
                      ))}
                    </div>
                    <div className="mb-1 text-right text-2xl font-bold leading-none text-indigo-800" aria-hidden="true">
                      {knowledgePercent}%
                    </div>
                    <button
                      type="button"
                      data-testid={`playlist-actions-${playlist.id}`}
                      className="rounded border border-gray-300 px-3 py-1 text-gray-700 hover:bg-gray-50"
                      aria-label={`Playlist actions for ${playlist.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOpenActionsId((previous) => (previous === playlist.id ? null : playlist.id));
                      }}
                    >
                      •••
                    </button>

                    {openActionsId === playlist.id ? (
                      <div
                        data-testid={`playlist-actions-menu-${playlist.id}`}
                        className="absolute right-0 z-10 mt-2 min-w-[140px] rounded border border-gray-200 bg-white p-1 shadow-lg"
                      >
                        <button
                          data-testid={`playlist-manage-${playlist.id}`}
                          className="block w-full rounded px-3 py-2 text-left text-sm text-indigo-700 hover:bg-indigo-50"
                          onClick={() => {
                            setOpenActionsId(null);
                            onManagePlaylist(playlistPayload);
                          }}
                        >
                          Edit Playlist
                        </button>
                        <button
                          data-testid={`playlist-duplicate-${playlist.id}`}
                          className="block w-full rounded px-3 py-2 text-left text-sm text-indigo-700 hover:bg-indigo-50"
                          onClick={() => {
                            setOpenActionsId(null);
                            void handleDuplicate(playlist);
                          }}
                        >
                          Duplicate
                        </button>
                        <button
                          data-testid={`playlist-retire-${playlist.id}`}
                          className="block w-full rounded px-3 py-2 text-left text-sm text-amber-700 hover:bg-amber-50"
                          onClick={() => {
                            setOpenActionsId(null);
                            void handleRetireToggle(playlist, !playlist.isRetired, !playlist.isRetired ? 'Performed' : undefined);
                          }}
                        >
                          {playlist.isRetired ? 'Un-retire' : 'Retire'}
                        </button>
                        <button
                          data-testid={`playlist-delete-${playlist.id}`}
                          className="block w-full rounded px-3 py-2 text-left text-sm text-red-700 hover:bg-red-50"
                          onClick={() => {
                            setOpenActionsId(null);
                            setDeleteConfirmId(playlist.id);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>

                {deleteConfirmId === playlist.id ? (
                  <div data-testid={`playlist-delete-confirm-${playlist.id}`} className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm">
                    <p>Delete this playlist? Songs will not be deleted.</p>
                    <div className="mt-2 flex gap-2">
                      <button data-testid={`playlist-delete-confirm-yes-${playlist.id}`} className="rounded bg-red-600 px-3 py-1 text-white" onClick={() => void handleDelete(playlist.id)}>Confirm</button>
                      <button data-testid={`playlist-delete-confirm-no-${playlist.id}`} className="rounded border border-gray-300 px-3 py-1" onClick={() => setDeleteConfirmId(null)}>Cancel</button>
                    </div>
                  </div>
                ) : null}
                {playlist.isRetired ? (
                  <div className="mt-3 border-t border-gray-100 pt-3">
                    <label className="flex w-fit items-center gap-2 text-sm text-gray-700">
                      <span className="font-medium">Status</span>
                      <select
                        data-testid={`playlist-performance-status-${playlist.id}`}
                        value={playlist.performanceStatus ?? ''}
                        onChange={(event) => void handlePerformanceStatusChange(playlist, event.target.value as PlaylistPerformanceStatus)}
                        className="rounded border border-gray-300 bg-white px-2 py-1"
                      >
                        <option value="" disabled>Choose status</option>
                        {PLAYLIST_PERFORMANCE_STATUSES.map((status) => (
                          <option key={status} value={status}>{status}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
