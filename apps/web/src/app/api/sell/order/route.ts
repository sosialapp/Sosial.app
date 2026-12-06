import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { stripe, stripeConfigured } from '@/lib/billing/stripe';
import { cleanSell } from '@/lib/linkSelling';
import { liveContent } from '@/lib/linkPageServer';
import { recordOrder, sellerRow } from '@/lib/linkSellingServer';
import { downloadLinks } from '@/lib/linkFilesServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

/**
 * GET /api/sell/order?s=<checkout session>&p=<page>: the thank-you card on a
 * link page after paying. Answers what was bought and, for digital goods,
 * where to get it: the private link and short download links for the files
 * (they expire in an hour; opening the page again makes new ones). The delivery link is only given for a Checkout that Stripe
 * says is paid, on this page's seller account; the session id itself is the
 * buyer's proof (unguessable, in their return address).
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const sessionId = q.get('s') ?? '';
  const pageId = q.get('p') ?? '';
  if (!SESSION.test(sessionId) || !UUID.test(pageId) || !stripeConfigured()) return NextResponse.json({ paid: false }, { status: 400 });

  const admin = supabaseAdmin();
  const { data: p } = await admin.from('link_pages').select('id,workspace_id').eq('id', pageId).maybeSingle();
  const page = p as { id: string; workspace_id: string } | null;
  const seller = page ? await sellerRow(admin, page.workspace_id) : null;
  if (!page || !seller) return NextResponse.json({ paid: false }, { status: 404 });

  const session = await stripe().checkout.sessions.retrieve(sessionId, {}, { stripeAccount: seller.stripe_account_id }).catch(() => null);
  if (!session || session.metadata?.kind !== 'link_order' || session.metadata.page_id !== page.id) return NextResponse.json({ paid: false }, { status: 404 });
  if (session.payment_status !== 'paid') return NextResponse.json({ paid: false, pending: session.status === 'complete' });

  // The webhook records it too; this makes sure the seller sees it even if that's late.
  await recordOrder(admin, seller.stripe_account_id, session).catch(() => {});

  const live = await liveContent(admin, page.id);
  const block = live?.blocks.find((b) => b.id === session.metadata?.block_id);
  const sell = block ? cleanSell(block.data?.sell) : undefined;
  const delivery = sell?.delivery;
  const files = sell?.files?.length ? await downloadLinks(admin, page.workspace_id, sell.files.map((f) => f.id)) : [];
  return NextResponse.json(
    {
      paid: true,
      title: session.metadata.title ?? '',
      email: session.customer_details?.email ?? null,
      ...(delivery ? { delivery } : {}),
      ...(files.length ? { files } : {}),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
