import { NextResponse } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { linkPageTag } from '@/lib/linkPageServer';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Link page releases (p186), for a signed-in member:
 *   publish  the draft becomes the next version and goes live
 *   discard  the draft goes back to the live version
 *   restore  an older version goes live again (as a new version) and
 *            becomes the draft
 * The database functions check membership under the caller's session (RLS);
 * this route then refreshes the cached public page so the change shows at once.
 */
export async function POST(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in again.' }, { status: 401 });
  let body: { pageId?: unknown; action?: unknown; version?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  }
  const pageId = typeof body.pageId === 'string' && UUID.test(body.pageId) ? body.pageId : null;
  const action = body.action;
  if (!pageId || (action !== 'publish' && action !== 'discard' && action !== 'restore')) {
    return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  }
  const sb = await createClient();
  const { data: page } = await sb.from('link_pages').select('handle').eq('id', pageId).eq('workspace_id', ctx.workspace.id).maybeSingle();
  const handle = (page as { handle: string } | null)?.handle;
  if (!handle) return NextResponse.json({ error: 'Page not found.' }, { status: 404 });

  const fail = (message: string | undefined) =>
    NextResponse.json({ error: message?.includes('release_not_found') ? 'That version no longer exists.' : 'Couldn’t update the page. Try again.' }, { status: 400 });

  let version: number | null = null;
  if (action === 'publish') {
    const { data, error } = await sb.rpc('link_page_publish', { p_page_id: pageId });
    if (error) return fail(error.message);
    version = data as number;
  } else {
    let target = typeof body.version === 'number' && Number.isInteger(body.version) && body.version > 0 ? body.version : null;
    if (action === 'discard') {
      const { data } = await sb.from('link_page_releases').select('version').eq('page_id', pageId).order('version', { ascending: false }).limit(1).maybeSingle();
      target = (data as { version: number } | null)?.version ?? null;
    }
    if (!target) return NextResponse.json({ error: 'Pick a version.' }, { status: 400 });
    const { error } = await sb.rpc('link_page_load_release', { p_page_id: pageId, p_version: target });
    if (error) return fail(error.message);
    if (action === 'restore') {
      const { data, error: pubErr } = await sb.rpc('link_page_publish', { p_page_id: pageId });
      if (pubErr) return fail(pubErr.message);
      version = data as number;
    } else {
      version = target;
    }
  }
  if (action !== 'discard') {
    revalidateTag(linkPageTag(handle));
    revalidatePath(`/u/${handle}`);
  }
  return NextResponse.json({ version });
}
