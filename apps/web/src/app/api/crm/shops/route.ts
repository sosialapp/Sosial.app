import { randomBytes } from 'node:crypto';
import { cleanShopUrl, isShopKey } from '@/lib/crmShops';
import { ShopRefusal, approvalUrl, findShop, refHash, tryKeys } from '@/lib/crmShopsServer';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { getWorkspaceContext } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const no = (error: string, status = 400) => Response.json({ error }, { status });

/** The database says who may do what; its own words are for people (42501, 22023). */
function told(e: { code?: string; message: string }): never {
  if (e.code === '42501' || e.code === '22023') throw new ShopRefusal(e.message);
  throw new Error(e.message);
}

/**
 * Connecting a shop to the CRM (p381). Owners and admins, Ultimate.
 *   { action: 'start', url }               the shop's own page to approve on
 *   { action: 'finish', ref }              back from there: try the keys, save
 *   { action: 'keys', url, key, secret }   keys made in WooCommerce by hand
 *   { action: 'off', shop }                disconnect; sales stay
 */
export async function POST(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return no('Sign in first.', 401);
  const b = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const admin = supabaseAdmin();
  const user = ctx.user.id;
  const workspace = ctx.workspace.id;
  const withHook = (key: string, secret: string) => JSON.stringify({ key, secret, hook: randomBytes(24).toString('hex') });
  try {
    if (b.action === 'off') {
      const { error } = await admin.rpc('crm_shop_off', { p_workspace: workspace, p_user: user, p_shop: String(b.shop ?? '') });
      if (error) told(error);
      return Response.json({ ok: true });
    }

    if (b.action === 'finish') {
      const ref = String(b.ref ?? '');
      if (!/^[0-9a-f]{64}$/.test(ref)) return no('This connection is no longer open. Start again.');
      const { data, error } = await admin.rpc('crm_shop_waiting', { p_ref_hash: refHash(ref), p_user: user });
      if (error) told(error);
      const w = data as { workspace: string; url: string; name: string; keys: string | null } | null;
      if (!w) return no('This connection is no longer open. Start again.');
      if (!w.keys) return no('Your shop did not send its keys. Start again, or connect with a key.');
      const { key, secret } = JSON.parse(w.keys) as { key: string; secret: string };
      await tryKeys(w.url, key, secret);
      const saved = await admin.rpc('crm_shop_connect', { p_workspace: w.workspace, p_user: user, p_url: w.url, p_name: w.name, p_keys: withHook(key, secret), p_ref_hash: refHash(ref) });
      if (saved.error) told(saved.error);
      return Response.json({ ok: true, name: w.name });
    }

    if (b.action !== 'start' && b.action !== 'keys') return no('Unknown action.');
    // Before we call an address for someone: may they do this at all?
    const { error: refused } = await admin.rpc('crm_shop_manager', { p_workspace: workspace, p_user: user });
    if (refused) told(refused);
    const typed = cleanShopUrl(String(b.url ?? ''));
    if (!typed) return no('Type the address of your shop, like myshop.com.');
    const key = String(b.key ?? '').trim();
    const secret = String(b.secret ?? '').trim();
    if (b.action === 'keys' && (!isShopKey(key, 'ck') || !isShopKey(secret, 'cs'))) return no('Copy both keys whole. The first starts with ck_, the second with cs_.');
    const shop = await findShop(typed);

    if (b.action === 'keys') {
      await tryKeys(shop.url, key, secret);
      const { error } = await admin.rpc('crm_shop_connect', { p_workspace: workspace, p_user: user, p_url: shop.url, p_name: shop.name, p_keys: withHook(key, secret) });
      if (error) told(error);
      return Response.json({ ok: true, name: shop.name });
    }

    const ref = randomBytes(32).toString('hex');
    const { error } = await admin.rpc('crm_shop_start', { p_workspace: workspace, p_user: user, p_url: shop.url, p_name: shop.name, p_ref_hash: refHash(ref) });
    if (error) told(error);
    return Response.json({ url: approvalUrl(shop.url, ref) });
  } catch (e) {
    if (e instanceof ShopRefusal) return no(e.message);
    console.error('crm shops', String(b.action), e instanceof Error ? e.message : e);
    return no('Something went wrong here. Try again.', 500);
  }
}
