import { isMemoryReviewDue } from "../../../../../shared/memoryReview";
import { NextRequest, NextResponse } from 'next/server';
import { formatError } from "../../../_errors";
import { getRatingsForSong, getSongById, getSegmentsBySongId, saveRatings, markSongPracticed, updateMemoryReview } from '../../../../../db/queries';
import { resolveEffectiveRequestUserId } from '../../../_user';
import { matchesProgressUser, privateDataHeaders } from '../../../../lib/clientCacheScope';

function isValidRating(value: unknown): value is 1 | 2 | 3 | 4 | 5 {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
}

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

    const ratings = await getRatingsForSong(id, userId);
    return NextResponse.json({ ratings }, { headers: privateDataHeaders(userId) });
  } catch (error) {
    console.error('Error fetching ratings:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await resolveEffectiveRequestUserId(request);
    if (!matchesProgressUser(request, userId)) return NextResponse.json({ error: "Account changed" }, { status: 409 });
    const { id } = await params;
    const song = await getSongById(id, userId);

    if (!song) {
      return NextResponse.json({ error: 'Song not found' }, { status: 404 });
    }

    const body = await request.json();
    const ratings = body?.ratings;

    if (!Array.isArray(ratings)) {
      return NextResponse.json({ error: 'ratings must be an array' }, { status: 400 });
    }

    const songSegments = await getSegmentsBySongId(id);
    const segmentIdSet = new Set(songSegments.map((segment) => segment.id));

    for (const item of ratings) {
      if (!item || typeof item !== 'object') {
        return NextResponse.json({ error: 'Each rating must be an object' }, { status: 400 });
      }

      if (typeof item.segmentId !== 'string' || !segmentIdSet.has(item.segmentId)) {
        return NextResponse.json(
          { error: 'Each rating segmentId must belong to this song' },
          { status: 400 }
        );
      }

      if (!isValidRating(item.rating)) {
        return NextResponse.json({ error: 'Each rating must be an integer between 1 and 5' }, { status: 400 });
      }

      if (typeof item.ratedAt !== 'string' || Number.isNaN(Date.parse(item.ratedAt))) {
        return NextResponse.json({ error: 'Each ratedAt must be a valid ISO date string' }, { status: 400 });
      }
    }

    // Offline edits may arrive before a practice-start request. Apply any overdue
    // reset before recording that rehearsal so it cannot erase the inactivity gap.
    const review = !song.lastPracticedAt || isMemoryReviewDue([song.lastPracticedAt], song.memoryReview)
      ? await updateMemoryReview(id, userId) : null;
    const reviewState = review?.state ?? song.memoryReview;

    await saveRatings(
      id,
      userId,
      ratings.map((item) => ({
        segmentId: item.segmentId,
        rating: item.rating === 5 && reviewState && !reviewState.undone
          && reviewState.segments.some(segment => segment.segmentId === item.segmentId
            && Date.parse(segment.ratedAt) === Date.parse(item.ratedAt)) ? 4 : item.rating,
        ratedAt: new Date(item.ratedAt),
      }))
    );

    if (ratings.length > 0) {
      await markSongPracticed(id, userId, new Date());
    }

    return new NextResponse(null, { status: 204, headers: privateDataHeaders(userId) });
  } catch (error) {
    console.error('Error saving ratings:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}
