import { NextResponse } from 'next/server';
import { channelManageError } from '@/lib/channelAccess';
import { createClient } from '@/lib/supabase/server';
import { createClientFor } from '@/lib/supabase/request';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { sellerExpired, shopOpenTo, shopServiceId, shopTeam, visibleSellerRows } from '@/lib/tiktokShopServer';
import type { SellerStatus } from '@/lib/tiktokShopSeller';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const off: SellerStatus = { enabled: false, canManage: false, shops: [] };

/** GET ?workspace_id=… : the shops this team connected. */
export async function GET(req: Request) {
  if (!shopServiceId()) return NextResponse.json(off);
  const sb = await createClientFor(req);
  if (!(await shopOpenTo(sb))) return NextResponse.json(off);
  const team = await shopTeam(sb, new URL(req.url).searchParams.get('workspace_id'));
  if (!team) return NextResponse.json(off);
  try {
    const [cannot, sellers] = await Promise.all([channelManageError(sb, team), visibleSellerRows(sb, team)]);
    return NextResponse.json({
      enabled: true,
      canManage: cannot === null,
      shops: sellers.flatMap((s) =>
        s.shops.map(({ id, name, region }) => ({ sellerId: s.id, id, name, region, expired: sellerExpired(s) })),
      ),
    } satisfies SellerStatus);
  } catch (e) {
    console.error(`[tiktok-shop] seller status: ${e instanceof Error ? e.message : 'unknown'}`);
    return NextResponse.json({ error: 'failed' }, { status: 502 });
  }
}

/** DELETE ?workspace_id=…&seller=… : disconnect. A trigger wipes the tokens with the row (p332). */
export async function DELETE(req: Request) {
  const q = new URL(req.url).searchParams;
  const sb = await createClient();
  const team = await shopTeam(sb, q.get('workspace_id'));
  const seller = q.get('seller') ?? '';
  if (!team || !/^[0-9a-f-]{36}$/i.test(seller)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if ((await channelManageError(sb, team)) !== null) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { error } = await supabaseAdmin().from('tiktok_shop_sellers').delete().eq('id', seller).eq('workspace_id', team);
  if (error) {
    console.error(`[tiktok-shop] seller disconnect: ${error.message}`);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
