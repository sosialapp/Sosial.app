import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { publicOrigin } from '@/lib/site';
import { deviceOf, logConnect } from '@/lib/connectEvents';
import { channelManageError } from '@/lib/channelAccess';
import { creatorAuthUrl, sellerAuthUrl } from '@/lib/tiktokShopSign';
import { shopApp, shopChannel, shopOpenTo, shopServiceId, shopTeam, stateHash } from '@/lib/tiktokShopServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/oauth/tiktok-shop/start?channel_id=… (creator)
 * GET /api/oauth/tiktok-shop/start?workspace_id=… (seller)
 * Sends an owner or admin to TikTok to approve the Shop side of a TikTok
 * channel, or a shop for the whole team. The state is random, kept only as a hash, and works once.
 */
export async function GET(req: Request) {
  const back = (msg: string) =>
    NextResponse.redirect(`${publicOrigin(req)}/channels?error=${encodeURIComponent(msg)}`);
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return back('Sign in first.');
  const app = shopApp();
  if (!app || !(await shopOpenTo(sb))) return back('TikTok Shop is not available yet.');
  const q = new URL(req.url).searchParams;
  const seller = q.has('workspace_id');
  if (seller && !shopServiceId()) return back('TikTok Shop is not available yet.');
  const ch = seller ? null : await shopChannel(sb, q.get('channel_id'));
  const team = seller ? await shopTeam(sb, q.get('workspace_id')) : (ch?.workspace_id ?? null);
  if (!team) return back(seller ? 'That team was not found.' : 'Connect TikTok first, then its Shop.');
  if ((await channelManageError(sb, team)) !== null) return back('Only owners and admins can connect channels.');

  const state = randomBytes(32).toString('base64url');
  const admin = supabaseAdmin();
  await admin.from('tiktok_shop_auth_states').delete().lt('expires_at', new Date().toISOString());
  const { error } = await admin.from('tiktok_shop_auth_states').insert({
    state_hash: stateHash(state),
    user_id: user.id,
    channel_id: ch?.id ?? null,
    workspace_id: ch ? null : team,
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  if (error) {
    console.error(`[tiktok-shop] state save: ${error.message}`);
    return back('Could not start the TikTok Shop login, try again.');
  }
  await logConnect(sb, 'tiktok_shop', 'start', {
    workspaceId: team,
    detail: `${seller ? 'seller ' : ''}${deviceOf(req.headers.get('user-agent'))}`,
  });
  return NextResponse.redirect(seller ? sellerAuthUrl(shopServiceId(), state) : creatorAuthUrl(app.key, state));
}
