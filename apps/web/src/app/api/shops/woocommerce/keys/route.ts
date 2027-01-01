import { refHash } from '@/lib/crmShopsServer';
import { isShopKey } from '@/lib/crmShops';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

/**
 * WooCommerce hands over the keys here after the owner approved (p381), before
 * it sends them back to us. `user_id` is our one-time reference. Kept in the
 * Vault until that person is back and finishes (/api/crm/shops).
 */
export async function POST(req: Request) {
  if (Number(req.headers.get('content-length') ?? 0) > 10_000) return new Response(null, { status: 413 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const ref = String(b?.user_id ?? '');
  const key = String(b?.consumer_key ?? '');
  const secret = String(b?.consumer_secret ?? '');
  if (!/^[0-9a-f]{64}$/.test(ref) || !isShopKey(key, 'ck') || !isShopKey(secret, 'cs')) return new Response(null, { status: 400 });
  const { data, error } = await supabaseAdmin().rpc('crm_shop_keys', { p_ref_hash: refHash(ref), p_keys: JSON.stringify({ key, secret }) });
  if (error) return new Response(null, { status: 500 });
  return new Response(null, { status: data === true ? 200 : 404 });
}
