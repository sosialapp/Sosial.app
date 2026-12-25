import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { canManageShop, shopApp, shopChannel, shopLogin, shopOpenTo } from '@/lib/tiktokShopServer';
import type { ShopStatus } from '@/lib/tiktokShop';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const off: ShopStatus = { enabled: false, canManage: false, login: null };
const channelOf = (req: Request) => new URL(req.url).searchParams.get('channel_id');

/** GET ?channel_id=… : whether TikTok Shop shows for this person, and the channel's login. */
export async function GET(req: Request) {
  if (!shopApp()) return NextResponse.json(off);
  const sb = await createClient();
  if (!(await shopOpenTo(sb))) return NextResponse.json(off);
  const ch = await shopChannel(sb, channelOf(req));
  if (!ch) return NextResponse.json(off);
  try {
    const [canManage, login] = await Promise.all([canManageShop(sb, ch), shopLogin(ch.id)]);
    return NextResponse.json({ enabled: true, canManage, login } satisfies ShopStatus);
  } catch (e) {
    console.error(`[tiktok-shop] status: ${e instanceof Error ? e.message : 'unknown'}`);
    return NextResponse.json({ error: 'failed' }, { status: 502 });
  }
}

/** DELETE ?channel_id=… : disconnect. A trigger wipes the tokens with the row (p330). */
export async function DELETE(req: Request) {
  const sb = await createClient();
  const ch = await shopChannel(sb, channelOf(req));
  if (!ch) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (!(await canManageShop(sb, ch))) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { error } = await supabaseAdmin().from('tiktok_shop_logins').delete().eq('channel_id', ch.id);
  if (error) {
    console.error(`[tiktok-shop] disconnect: ${error.message}`);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
