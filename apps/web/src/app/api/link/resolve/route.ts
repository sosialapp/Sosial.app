import { NextResponse } from 'next/server';
import { resolveShortLink } from '@/lib/linkResolve';
import { isShortSoundcloud } from '@/lib/linkUrls';
import { getWorkspaceContext } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * The link page editor's short-link lookup, for a signed-in member: a short
 * SoundCloud share link (on.soundcloud.com/…) → the soundcloud.com page it
 * stands for, so the block saves as a player. Nothing else is followed.
 *   GET ?url=https://on.soundcloud.com/AbC123  →  { url: string | null }
 */
export async function GET(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in again.' }, { status: 401 });
  const raw = new URL(req.url).searchParams.get('url') ?? '';
  if (raw.length > 300 || !isShortSoundcloud(raw)) return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  const url = await resolveShortLink(raw);
  return NextResponse.json({ url }, { headers: { 'cache-control': 'private, max-age=3600' } });
}
