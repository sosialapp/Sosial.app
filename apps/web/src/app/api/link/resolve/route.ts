import { NextResponse } from 'next/server';
import { resolveMapsLink, resolveShortLink } from '@/lib/linkResolve';
import { isShortMapsLink } from '@/lib/linkBlocks';
import { tooMany } from '@/lib/linkFormsServer';
import { clientIp } from '@/lib/linkPageServer';
import { isShortSoundcloud } from '@/lib/linkUrls';
import { getWorkspaceContext } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * The link page editor's short-link lookup (SoundCloud: signed-in members; Maps: anyone, rate-limited): a short
 * SoundCloud share link (on.soundcloud.com/…) → the soundcloud.com page it
 * stands for, so the block saves as a player; and a short Google Maps link
 * (maps.app.goo.gl/…) → the place it names, for a map block. Nothing else
 * is followed.
 *   GET ?url=https://on.soundcloud.com/AbC123  →  { url: string | null }
 *   GET ?url=https://maps.app.goo.gl/AbC123    →  { place: string | null }
 */
export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get('url') ?? '';
  if (raw.length > 300) return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  // Maps links need no sign-in, so the phone app (which talks to the database,
  // not this site's session) can use it too. It only ever follows Google's own
  // hosts, and each caller gets a handful a minute.
  if (isShortMapsLink(raw)) {
    if (tooMany(`maps-resolve:${clientIp(req.headers) ?? 'unknown'}`, 20, 60_000)) return NextResponse.json({ error: 'Too many lookups. Try again in a minute.' }, { status: 429 });
    const place = await resolveMapsLink(raw);
    return NextResponse.json({ place }, { headers: { 'cache-control': 'private, max-age=3600', 'access-control-allow-origin': '*' } });
  }
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in again.' }, { status: 401 });
  if (!isShortSoundcloud(raw)) return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  const url = await resolveShortLink(raw);
  return NextResponse.json({ url }, { headers: { 'cache-control': 'private, max-age=3600' } });
}
