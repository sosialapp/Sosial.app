import { NextResponse } from 'next/server';
import { createClientFor } from '@/lib/supabase/request';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { shopOpenTo } from '@/lib/tiktokShopServer';
import { NO_SHOP_SALES, readSales, type ShopSales } from '@/lib/tiktokShopSales';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const split = (v: string | null, ok: RegExp, max: number) => (v ?? '').split(',').filter((x) => ok.test(x)).slice(0, max);
const when = (v: string | null) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

/** GET ?channels=a,b[&from=…&to=…][&videos=1,2] : what those accounts' TikTok content sold. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const asked = split(q.get('channels'), UUID, 100);
  const sb = await createClientFor(req);
  if (!asked.length || !(await shopOpenTo(sb))) return NextResponse.json(NO_SHOP_SALES);
  // Read as the signed-in person: only channels they have in their teams (p345).
  const [mine, usable] = await Promise.all([
    sb.from('connected_channels').select('id').in('id', asked).neq('status', 'revoked'),
    sb.rpc('my_channel_ids'),
  ]);
  if (mine.error || usable.error) return failed((mine.error ?? usable.error)!.message);
  const theirs = new Set((usable.data ?? []) as string[]);
  const ids = ((mine.data ?? []) as { id: string }[]).map((c) => c.id).filter((id) => theirs.has(id));
  if (!ids.length) return NextResponse.json(NO_SHOP_SALES);

  const admin = supabaseAdmin();
  const videos = q.has('videos') ? split(q.get('videos'), /^\d{1,32}$/, 100) : null;
  const [logins, sales] = await Promise.all([
    admin.from('tiktok_shop_logins').select('channel_id, username, orders_synced_at, orders_error, orders_partial').in('channel_id', ids),
    admin.rpc('tiktok_shop_sales', { p_channels: ids, p_from: when(q.get('from')), p_to: when(q.get('to')), p_videos: videos }),
  ]);
  if (logins.error || sales.error) return failed((logins.error ?? sales.error)!.message);
  return NextResponse.json({
    logins: (logins.data as { channel_id: string; username: string | null; orders_synced_at: string | null; orders_error: string | null; orders_partial: boolean }[]).map((l) => ({
      channelId: l.channel_id,
      username: l.username ?? '',
      syncedAt: l.orders_synced_at,
      problem: l.orders_error === 'reconnect' || l.orders_error === 'refused' ? l.orders_error : null,
      partial: l.orders_partial,
    })),
    ...readSales(sales.data as Record<string, unknown>[]),
  } satisfies ShopSales);
}

function failed(why: string) {
  console.error(`[tiktok-shop] sales: ${why}`);
  return NextResponse.json({ error: 'failed' }, { status: 500 });
}
