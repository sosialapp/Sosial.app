import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { isBot, liveContent, recordEvent, refHost, visitOf } from '@/lib/linkPageServer';
import { clickTarget } from '@/lib/linkBlocks';
import { checkoutFor } from '@/lib/linkSellingServer';
import { publicOrigin } from '@/lib/site';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A link page button: count the click, then send the visitor on. The target
 * comes from the page's live release (p186), the version visitors see, never
 * from the request or from unpublished edits, so this can't be used as an open
 * redirect. `?p=<page id>` names the page (links on pages rendered before p186
 * don't carry it; their block row names it instead). `?i=<n>` picks a link
 * inside a dropdown or a product inside a collection (lib/linkBlocks clickTarget).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const home = () => NextResponse.redirect(new URL('/', req.url), 302);
  if (!UUID.test(id)) return home();
  const q = new URL(req.url).searchParams;
  const admin = supabaseAdmin();

  let pageId = q.get('p');
  if (!pageId || !UUID.test(pageId)) {
    const { data } = await admin.from('link_blocks').select('page_id').eq('id', id).maybeSingle();
    pageId = (data as { page_id: string } | null)?.page_id ?? null;
  }
  if (!pageId) return home();
  const { data: p } = await admin.from('link_pages').select('id,workspace_id,handle').eq('id', pageId).eq('published', true).maybeSingle();
  const page = p as { id: string; workspace_id: string; handle: string } | null;
  if (!page) return home();
  const live = await liveContent(admin, page.id);
  const block = live?.blocks.find((b) => b.id === id && b.visible);
  if (!block) return home();

  const bot = isBot(req.headers.get('user-agent'));
  // A product sold on the page (p200): count the click, then Stripe Checkout
  // on the seller's account. Bots don't open checkouts.
  if (block.kind === 'product' && block.data?.sell) {
    const origin = publicOrigin(req);
    const pageUrl = `${origin}/@${page.handle}`;
    if (bot) return NextResponse.redirect(pageUrl, 302);
    await recordEvent(admin, {
      page_id: page.id, workspace_id: page.workspace_id, kind: 'click', block_id: block.id,
      referrer: refHost(req.headers.get('referer')),
      ...visitOf(req.headers),
    }).catch(() => {});
    const out = await checkoutFor(admin, page, block, origin).catch(() => ({ error: 'unavailable' }));
    const to = 'url' in out ? out.url : `${pageUrl}?sell=${out.error}`;
    return NextResponse.redirect(to, { status: 303, headers: { 'cache-control': 'no-store' } });
  }

  const i = q.get('i');
  const item = i === null || i === '' ? undefined : Number(i);
  const target = clickTarget(block, item);
  if (!target || !/^https?:\/\//i.test(target)) return home();
  if (!bot) {
    await recordEvent(admin, {
      page_id: page.id, workspace_id: page.workspace_id, kind: 'click', block_id: block.id,
      referrer: refHost(req.headers.get('referer')),
      item,
      ...visitOf(req.headers),
    }).catch(() => {});
  }
  return NextResponse.redirect(target, { status: 302, headers: { 'cache-control': 'no-store', 'referrer-policy': 'origin' } });
}
