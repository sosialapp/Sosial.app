import { signedBy } from '@/lib/crmShopsServer';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX = 5 * 1024 * 1024;

/**
 * A shop says that an order changed (p381). What it says is not used: the
 * worker asks the shop itself, so an old or repeated message does no harm.
 * WooCommerce gives up after five answers that are not a 2xx.
 */
export async function POST(req: Request, { params }: { params: Promise<{ shop: string }> }) {
  const { shop } = await params;
  if (!UUID.test(shop)) return new Response(null, { status: 404 });
  if (Number(req.headers.get('content-length') ?? 0) > MAX) return new Response(null, { status: 413 });
  const raw = Buffer.from(await req.arrayBuffer());
  // "webhook_id=12": WooCommerce tries the address once when a webhook is made.
  if (raw.length < 40 && /^webhook_id=\d+$/.test(raw.toString('utf8'))) return new Response(null, { status: 200 });
  const admin = supabaseAdmin();
  const { data: secret, error } = await admin.rpc('crm_shop_hook', { p_shop: shop });
  if (error) return new Response(null, { status: 500 });
  if (typeof secret !== 'string') return new Response(null, { status: 410 });
  if (raw.length > MAX || !signedBy(secret, raw, req.headers.get('x-wc-webhook-signature'))) return new Response(null, { status: 401 });
  const { error: failed } = await admin.rpc('crm_shop_poke', { p_shop: shop });
  return new Response(null, { status: failed ? 500 : 200 });
}
