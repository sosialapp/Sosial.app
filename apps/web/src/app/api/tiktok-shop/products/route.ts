import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { readShopProducts, readShowcase } from '@/lib/tiktokShop';
import { ShopError, shopChannel, shopGetFor, shopLogin, shopOpenTo, type ShopErrorCode } from '@/lib/tiktokShopServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUS: Record<ShopErrorCode, number> = { reconnect: 409, no_shop: 409, no_permission: 403, busy: 503, failed: 502 };

/**
 * GET ?channel_id=…&source=showcase|shop&q=…&page=…
 * The products this channel's TikTok Shop login can link, live from TikTok.
 * Nothing is stored. TikTok searches only a shop's own products.
 */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const sb = await createClient();
  const fail = (code: ShopErrorCode) => NextResponse.json({ error: code }, { status: STATUS[code] });
  if (!(await shopOpenTo(sb))) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const ch = await shopChannel(sb, p.get('channel_id'));
  if (!ch) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const page = p.get('page');
  const paging: Record<string, string> = { page_size: '20', ...(page ? { page_token: page.slice(0, 2000) } : {}) };
  try {
    if (p.get('source') !== 'shop') {
      return NextResponse.json(
        readShowcase(await shopGetFor(ch.id, '/affiliate_creator/202405/showcases/products', { ...paging, origin: 'SHOWCASE' })),
      );
    }
    if (!(await shopLogin(ch.id))?.ownShop) return fail('no_permission');
    const words = (p.get('q') ?? '').trim().slice(0, 100);
    return NextResponse.json(
      readShopProducts(
        await shopGetFor(ch.id, '/affiliate_creator/202509/shop_products', {
          ...paging,
          ...(words ? { title_keyword: words } : {}),
        }),
      ),
    );
  } catch (e) {
    console.error(`[tiktok-shop] products: ${e instanceof Error ? e.message : 'unknown'}`);
    return fail(e instanceof ShopError ? e.code : 'failed');
  }
}
