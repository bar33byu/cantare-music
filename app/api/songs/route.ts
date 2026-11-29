import { NextRequest, NextResponse } from 'next/server';
import { formatError } from "../_errors";
import { getAllSongs, createSong, getMemoryReviewFlags, getLastPerformedAtBySongIds, getLatestRatingTimeBySongIds, getSongKnowledgeBySongIds, getMidiContourStatusBySongIds, getSegmentsBySongIds } from '../../../db/queries';
import { resolveEffectiveRequestUserId } from '../_user';
import { privateDataHeaders } from '../../lib/clientCacheScope';

function toIsoString(value: unknown): string | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return null;
}

function isMissingDatabaseConfigError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('DATABASE_URL environment variable is not set');
}

export async function GET(request: NextRequest) {
  try {
    const userId = await resolveEffectiveRequestUserId(request);
    const songs = await getAllSongs(userId);
    const songIds = songs.map((song) => song.id);
    const [ratingFallbackBySongId, knowledgeBySongId, segmentsBySongId, midiContourBySongId] = await Promise.all([
      getLatestRatingTimeBySongIds(songIds, userId),
      getSongKnowledgeBySongIds(songIds, userId),
      getSegmentsBySongIds(songIds),
      getMidiContourStatusBySongIds(songIds, userId),
    ]);

    const performed = await getLastPerformedAtBySongIds(songIds, userId);
    const reviewBySong = await getMemoryReviewFlags(songs, userId, ratingFallbackBySongId, performed);

    return NextResponse.json(
      songs.map((song) => ({
        ...song,
        memoryReviewDue: reviewBySong[song.id],
        pitchContourNotes: [],
        createdAt: toIsoString(song.createdAt) ?? new Date(0).toISOString(),
        lastPracticedAt: toIsoString(song.lastPracticedAt ?? ratingFallbackBySongId[song.id] ?? null),
        masteryPercent: knowledgeBySongId[song.id] ?? 0,
        hasAudio: Boolean(song.audioKey || song.alternateAudioKey),
        hasPartAudio: Boolean(song.audioKey),
        hasBlendAudio: Boolean(song.alternateAudioKey),
        hasSegments: (segmentsBySongId[song.id]?.length ?? 0) > 0,
        hasTapKeys: midiContourBySongId[song.id] ?? false,
        hasMidiContour: midiContourBySongId[song.id] ?? false,
      })),
      {
        headers: privateDataHeaders(userId),
      }
    );
  } catch (error) {
    if (isMissingDatabaseConfigError(error)) {
      // Local/dev environments may intentionally run without DB while wiring UI.
      return NextResponse.json([]);
    }
    console.error('Error fetching songs:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await resolveEffectiveRequestUserId(request);
    const body = await request.json();
    const { title, artist } = body;

    if (!title || typeof title !== 'string') {
      return NextResponse.json({ error: 'Title is required and must be a string' }, { status: 400 });
    }

    if (artist !== undefined && typeof artist !== 'string') {
      return NextResponse.json({ error: 'Artist must be a string' }, { status: 400 });
    }

    const id = crypto.randomUUID();
    const song = await createSong({ id, userId, title, artist });

    return NextResponse.json(song, { status: 201 });
  } catch (error) {
    console.error('Error creating song:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}
