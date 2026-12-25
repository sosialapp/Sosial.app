import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { logConnect, type ConnectKind } from '@/lib/connectEvents';
import { readProfile } from '@/lib/tiktokShop';
import { readShops } from '@/lib/tiktokShopSeller';
import { sameShopAccount } from '@/lib/tiktokShopSign';
import { channelManageError } from '@/lib/channelAccess';
import { ShopError, exchangeShopCode, shopChannel, shopGet, shopOpenTo, shopTeam, stateHash } from '@/lib/tiktokShopServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The approval runs in its own tab. Success tells the Sosial tab to refresh
 * and closes this one; a problem stays on screen so it can be read.
 */
function page(ok: boolean, title: string, body: string): Response {
  const script = ok
    ? '<script>try{var b=new BroadcastChannel("sosial-tiktok-shop");b.postMessage("changed");b.close()}catch(e){}setTimeout(function(){window.close()},900)</script>'
    : '';
  return new Response(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sosial</title></head>' +
      '<body style="font-family:system-ui,sans-serif;padding:32px 24px;max-width:460px;margin:0 auto;color:#0b1220">' +
      `<h1 style="font-size:24px;margin:0 0 10px">${esc(title)}</h1><p style="font-size:16px;line-height:1.5">${esc(body)}</p>` +
      `<p><a href="/channels">Back to Sosial</a></p>${script}</body></html>`,
    { status: ok ? 200 : 400, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } },
  );
}

/**
 * GET /api/oauth/tiktok-shop/callback?code=…&state=… (TikTok's registered
 * return address). Creators and sellers both land here: the started login
 * says which, with a channel for a creator and a team for a seller.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) {
    return page(false, 'Sign in first', 'Open Sosial in this browser, sign in, then connect TikTok Shop again.');
  }
  const again = 'Go back to Sosial and connect TikTok Shop again.';
  if (!(await shopOpenTo(sb))) return page(false, 'Not available yet', 'TikTok Shop is not open in Sosial yet.');

  // Deleting is the check: the row can be claimed once, only by who started it.
  const { data: started } = await supabaseAdmin()
    .from('tiktok_shop_auth_states')
    .delete()
    .eq('state_hash', stateHash(q.get('state') ?? ''))
    .eq('user_id', user.id)
    .gt('expires_at', new Date().toISOString())
    .select('channel_id, workspace_id')
    .maybeSingle();
  const began = started as { channel_id: string | null; workspace_id: string | null } | null;
  const ch = await shopChannel(sb, began?.channel_id ?? null);
  const team = ch?.workspace_id ?? (await shopTeam(sb, began?.workspace_id ?? null));
  if (!team) return page(false, 'That login expired', again);

  const log = (kind: ConnectKind, detail?: string) =>
    logConnect(sb, 'tiktok_shop', kind, { detail: ch ? detail : `seller ${detail ?? ''}`.trim(), workspaceId: team });
  if ((await channelManageError(sb, team)) !== null) {
    await log('blocked', 'not an owner or admin');
    return page(false, 'Ask an owner or admin', 'Only owners and admins can connect channels.');
  }

  const code = q.get('code');
  const refused = q.get('error');
  // TikTok sends the word "null" as the code when the person says no.
  if (refused || !code || code === 'null') {
    await log(refused === 'auth_denied' ? 'cancel' : 'error', refused ?? 'no code');
    return page(false, 'TikTok Shop was not connected', again);
  }

  try {
    const tokens = await exchangeShopCode(code);
    if (!ch) {
      if (tokens.userType !== 0) {
        await log('error', `user type ${tokens.userType}`);
        return page(false, 'That is not a seller login', 'Sign in with the Seller Center account that owns the shop.');
      }
      const shops = readShops(await shopGet(tokens.access, '/authorization/202309/shops', {}));
      if (!shops.length) {
        await log('error', 'no shops');
        return page(false, 'No shop on this login', 'Sign in with the Seller Center account that owns the shop, then connect again.');
      }
      const { error } = await supabaseAdmin().rpc('save_tiktok_shop_seller', {
        p_workspace: team,
        p_user: user.id,
        p_open_id: tokens.openId,
        p_shops: shops,
        p_scopes: tokens.scopes,
        p_access: tokens.access,
        p_refresh: tokens.refresh,
        p_expires_at: tokens.expiresAt,
        p_refresh_expires_at: tokens.refreshExpiresAt,
      });
      if (error) throw new ShopError('failed', `seller save: ${error.message}`);
      await log('ok');
      return page(true, 'Your shop is connected', 'You can close this tab and go back to Sosial.');
    }
    if (tokens.userType !== 1) {
      await log('error', `user type ${tokens.userType}`);
      return page(false, 'That is a seller login', 'Sign in with the TikTok account that posts the videos, not with Seller Center.');
    }
    const profile = readProfile(await shopGet(tokens.access, '/affiliate_creator/202508/profiles', {}));
    if (!sameShopAccount(profile.username, ch.metadata?.username ?? ch.handle)) {
      await log('blocked', 'account mismatch');
      const want = String(ch.metadata?.username ?? ch.handle).replace(/^@+/, '');
      return page(false, 'That is another TikTok account', `You signed in as @${profile.username || 'unknown'}, but this channel is @${want}. Switch to @${want} in TikTok, then connect again.`);
    }
    const { error } = await supabaseAdmin().rpc('save_tiktok_shop_login', {
      p_channel: ch.id,
      p_user: user.id,
      p_open_id: tokens.openId,
      p_username: profile.username || null,
      p_avatar_url: profile.avatar || null,
      p_account_type: profile.accountType || null,
      p_region: profile.region || null,
      p_permissions: profile.permissions,
      p_scopes: tokens.scopes,
      p_access: tokens.access,
      p_refresh: tokens.refresh,
      p_expires_at: tokens.expiresAt,
      p_refresh_expires_at: tokens.refreshExpiresAt,
    });
    if (error) throw new ShopError('failed', `save: ${error.message}`);
    await log('ok');
    return page(true, 'TikTok Shop connected', 'You can close this tab and go back to Sosial.');
  } catch (e) {
    const err = e instanceof ShopError ? e : new ShopError('failed', e instanceof Error ? e.message : 'unknown');
    console.error(`[tiktok-shop] connect: ${err.message}`);
    await log('error', err.message);
    if (err.code === 'no_shop') {
      return page(false, 'No TikTok Shop on this account', 'Join TikTok Shop as a creator in the TikTok app first, then connect again.');
    }
    if (err.code === 'no_permission') {
      return page(false, 'TikTok did not give access', 'Connect again and allow everything TikTok asks for.');
    }
    return page(false, 'TikTok Shop did not answer', again);
  }
}
