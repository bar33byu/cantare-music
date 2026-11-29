import { NextRequest, NextResponse } from 'next/server';
import { formatError } from "../../_errors";
import {
  getSongById,
  deleteSong,
  updateSong,
  getSegmentsBySongId,
  getDraftRecordingsForSong,
  getArchivedDraftRecordingsForSong,
  isStorageKeyReferenced,
} from '../../../../db/queries';
import { deleteObject, getPublicUrl } from '../../../../lib/r2';
import type { SongRow } from '../../../../db/schema';
import { resolveEffectiveRequestUserId } from '../../_user';
import { deleteSongStorageAssets } from '../../../lib/accountDeletion';
import { privateDataHeaders } from '../../../lib/clientCacheScope';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await resolveEffectiveRequestUserId(request);
    const { id } = await params;
    const song = await getSongById(id, userId);
    if (!song) {
      return NextResponse.json({ error: 'Song not found' }, { status: 404 });
    }

    const [segments, draftRecordings, archivedDraftRecordings] = await Promise.all([
      getSegmentsBySongId(id),
      getDraftRecordingsForSong(id, userId),
      getArchivedDraftRecordingsForSong(id, userId),
    ]);

    // Construct full song object with segments
    const fullSong = {
      id: song.id,
      title: song.title,
      artist: song.artist,
      audioUrl: song.audioKey ? getPublicUrl(song.audioKey) : '',
      alternateAudioUrl: song.alternateAudioKey ? getPublicUrl(song.alternateAudioKey) : undefined,
      audioTrimStartMs: song.audioTrimStartMs ?? null,
      audioTrimEndMs: song.audioTrimEndMs ?? null,
      pitchContourNotes: [],
      draftRecordings: draftRecordings.map((draft) => ({
        ...draft,
        audioUrl: getPublicUrl(draft.audioKey),
      })),
      archivedDraftRecordings: archivedDraftRecordings.map((draft) => ({
        ...draft,
        audioUrl: getPublicUrl(draft.audioKey),
      })),
      segments: segments.map(segment => ({
        id: segment.id,
        songId: segment.songId,
        order: segment.order,
        label: segment.label,
        lyricText: segment.lyricText,
        startMs: segment.startMs,
        endMs: segment.endMs,
        pitchContourNotes: [],
      })),
      createdAt: song.createdAt,
      lastPracticedAt: song.lastPracticedAt,
      updatedAt: song.createdAt, // No updatedAt in schema, using createdAt
    };

    return NextResponse.json(fullSong, { headers: privateDataHeaders(userId) });
  } catch (error) {
    console.error('Error fetching song:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
  ) {
  try {
    const userId = await resolveEffectiveRequestUserId(request);
    const { id } = await params;
    const song = await getSongById(id, userId);
    if (!song) {
      return NextResponse.json({ error: 'Song not found' }, { status: 404 });
    }

    const failedStorageKeys = await deleteSongStorageAssets(id, userId);
    await deleteSong(id, userId);
    return new NextResponse(null, {
      status: 204,
      headers: failedStorageKeys.length > 0 ? { 'x-audio-cleanup-warning': 'true' } : undefined,
    });
  } catch (error) {
    console.error('Error deleting song:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await resolveEffectiveRequestUserId(request);
    const { id } = await params;
    const body = await request.json();
    const { audioKey, alternateAudioKey, title, artist } = body;

    const existingSong = await getSongById(id, userId);
    if (!existingSong) {
      return NextResponse.json({ error: 'Song not found' }, { status: 404 });
    }

    if (audioKey !== undefined && typeof audioKey !== 'string') {
      return NextResponse.json({ error: 'Audio key must be a string' }, { status: 400 });
    }
    if (alternateAudioKey !== undefined && typeof alternateAudioKey !== 'string') {
      return NextResponse.json({ error: 'Alternate audio key must be a string' }, { status: 400 });
    }

    const updates: Partial<Pick<SongRow, 'audioKey' | 'alternateAudioKey' | 'title' | 'artist'>> = {};
    if (audioKey !== undefined) updates.audioKey = audioKey;
    if (alternateAudioKey !== undefined) updates.alternateAudioKey = alternateAudioKey;
    if (title !== undefined) updates.title = title;
    if (artist !== undefined) updates.artist = artist;

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
    }

    await updateSong(id, updates, userId);

    const replacedKeys = [
      updates.audioKey !== undefined && existingSong.audioKey !== updates.audioKey
        ? existingSong.audioKey
        : null,
      updates.alternateAudioKey !== undefined && existingSong.alternateAudioKey !== updates.alternateAudioKey
        ? existingSong.alternateAudioKey
        : null,
    ].filter((key): key is string => Boolean(key));

    for (const key of new Set(replacedKeys)) {
      if (!(await isStorageKeyReferenced(key))) {
        await deleteObject(key);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    const errorCode = (error as { code?: string })?.code;
    if (errorCode === 'SONG_PITCH_CONTOUR_MIGRATION_REQUIRED') {
      return NextResponse.json(
        { error: 'Song pitch contour saving is unavailable until migration 0008_song_timeline_contour.sql is applied.' },
        { status: 409 }
      );
    }
    if (errorCode === 'SONG_ALTERNATE_AUDIO_MIGRATION_REQUIRED') {
      return NextResponse.json(
        { error: 'Alternate audio saving is unavailable until migration 0009_alternate_audio_key.sql is applied.' },
        { status: 409 }
      );
    }
    console.error('Error updating song:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}
