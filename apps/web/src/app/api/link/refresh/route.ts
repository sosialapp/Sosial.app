import { NextResponse } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { createClient } from '@supabase/supabase-js';
import { HANDLE_RE } from '@/lib/linkPage';
import { linkPageTag } from '@/lib/linkPageServer';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The phone app publishes a link page straight to the database (it has no
 * site cookies for api/link/release), so the cached public page would keep
 * the old version for up to a minute. Afterwards it calls this with its own
 * session token: the page is read under that session (RLS, so only members
 * of the page's workspace get a handle back), and its cache is cleared. A
 * renamed page also clears its previous address. Nothing is written.
 */
export async function POST(req: Request) {
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token) return NextResponse.json({ error: 'Sign in again.' }, { status: 401 });
  let body: { pageId?: unknown; previousHandle?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  }
  const pageId = typeof body.pageId === 'string' && UUID.test(body.pageId) ? body.pageId : null;
  if (!pageId) return NextResponse.json({ error: 'Bad request.' }, { status: 400 });

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await sb.from('link_pages').select('handle').eq('id', pageId).maybeSingle();
  const handle = (data as { handle: string } | null)?.handle;
  const previous = typeof body.previousHandle === 'string' ? body.previousHandle.toLowerCase() : '';
  if (!handle) {
    // A page just deleted: clear its old address so it stops showing now.
    // Clearing a cache only makes the next visit read the database again.
    const { data: auth } = await sb.auth.getUser(token);
    if (!error && auth.user && previous && HANDLE_RE.test(previous)) {
      revalidateTag(linkPageTag(previous));
      revalidatePath(`/u/${previous}`);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Page not found.' }, { status: 404 });
  }

  for (const h of new Set([handle.toLowerCase(), ...(previous && HANDLE_RE.test(previous) ? [previous] : [])])) {
    revalidateTag(linkPageTag(h));
    revalidatePath(`/u/${h}`);
  }
  return NextResponse.json({ ok: true });
}
