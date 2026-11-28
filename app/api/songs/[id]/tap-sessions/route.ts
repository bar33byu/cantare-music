import { NextRequest, NextResponse } from 'next/server';
import { formatError } from "../../../_errors";
import {
  createTapPracticeSession,
  deleteExpiredTapPracticeData,
  getSongById,
  listTapPracticeSessionsForSong,
} from '../../../../../db/queries';
import type { TapAudioVersion } from '../../../../lib/enhancedTapPractice';
import { resolveEffectiveRequestUserId } from '../../../_user';
import { privateDataHeaders } from '../../../../lib/clientCacheScope';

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

    const sessions = await listTapPracticeSessionsForSong(id, userId);
    return NextResponse.json({ sessions }, { headers: privateDataHeaders(userId) });
  } catch (error) {
    console.error('Error listing tap practice sessions:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}

export async function POST(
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

    const body = await request.json().catch(() => null) as {
      segmentId?: unknown;
      audioVersion?: unknown;
      mode?: unknown;
    } | null;
    const segmentId = typeof body?.segmentId === 'string' && body.segmentId.length > 0 ? body.segmentId : undefined;
    const audioVersion: TapAudioVersion = body?.audioVersion === 'blend' ? 'blend' : 'straight';
    const mode = 'practice';

    await deleteExpiredTapPracticeData(userId);
    const session = await createTapPracticeSession(id, userId, new Date(), {
      segmentId,
      audioVersion,
      mode,
    });

    return NextResponse.json({ session }, { status: 201 });
  } catch (error) {
    console.error('Error creating tap practice session:', error);
    return NextResponse.json(formatError(error), { status: 500 });
  }
}
