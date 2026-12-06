import { supabaseAdmin } from '@/lib/supabase/admin';
import { isBot, recordEvent, refHost, visitOf } from '@/lib/linkPageServer';

export const dynamic = 'force-dynamic';

/** POST { page_id, referrer? } from the public page's view beacon. Always 204. */
export async function POST(req: Request) {
  if (isBot(req.headers.get('user-agent'))) return new Response(null, { status: 204 });
  let body: { page_id?: unknown; referrer?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return new Response(null, { status: 204 });
  }
  const pageId = typeof body.page_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.page_id) ? body.page_id : null;
  if (!pageId) return new Response(null, { status: 204 });
  const admin = supabaseAdmin();
  const { data } = await admin.from('link_pages').select('id,workspace_id').eq('id', pageId).eq('published', true).maybeSingle();
  const page = data as { id: string; workspace_id: string } | null;
  if (page) {
    await recordEvent(admin, {
      page_id: page.id, workspace_id: page.workspace_id, kind: 'view',
      referrer: refHost(typeof body.referrer === 'string' ? body.referrer : null),
      ...visitOf(req.headers),
    }).catch(() => {});
  }
  return new Response(null, { status: 204 });
}
