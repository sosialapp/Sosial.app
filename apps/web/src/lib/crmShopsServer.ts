import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { publicHostProblem } from '@/lib/publicHost';
import { SITE_URL } from '@/lib/seo';

/** Talking to someone's WooCommerce shop while they connect it (p381). The orders are read by the worker (crmShops.ts there). */

const CALL_MS = 15_000;
const MAX_BYTES = 2 * 1024 * 1024;

export const refHash = (ref: string): string => createHash('sha256').update(ref).digest('hex');

/** A plain reason for the person who is connecting. */
export class ShopRefusal extends Error {}

const NO_ANSWER = 'Your shop did not answer. Check the address and that the shop is online.';
const NO_WOO = 'We found no WooCommerce shop at this address.';
const BLOCKED = 'Your shop blocks Sosial. Allow the WordPress REST API in your security plugin, then try again.';

async function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; to: string | null; data: unknown }> {
  if (await publicHostProblem(new URL(url).hostname)) throw new ShopRefusal('We cannot find this address. Check how it is written.');
  try {
    const res = await fetch(url, {
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(CALL_MS),
      headers: { Accept: 'application/json', 'User-Agent': 'Sosial/1.0', ...headers },
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const c of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      size += c.length;
      if (size > MAX_BYTES) break;
      chunks.push(c);
    }
    let data: unknown = null;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
    } catch { /* a page instead of data */ }
    return { status: res.status, to: res.headers.get('location'), data };
  } catch {
    throw new ShopRefusal(NO_ANSWER);
  }
}

const NAMES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
const words = (v: unknown): string =>
  String(v ?? '').replace(/&(#\d+|[a-z]+);/gi, (all, e: string) => (e[0] === '#' ? String.fromCodePoint(Math.min(Number(e.slice(1)) || 32, 0x10ffff)) : NAMES[e.toLowerCase()] ?? all)).replace(/\s+/g, ' ').trim();

/** Where the shop really is (with or without www) and what it is called. */
export async function findShop(url: string): Promise<{ url: string; name: string }> {
  const tail = '/wp-json/';
  let at = `${url}${tail}`;
  for (let hop = 0; hop < 4; hop++) {
    const r = await get(`${at}?_fields=name,namespaces`);
    if (r.status >= 300 && r.status < 400 && r.to) {
      const next = new URL(r.to, at);
      if (next.protocol !== 'https:') throw new ShopRefusal('Your shop has no secure address (https). Turn on SSL at your web host first.');
      const path = next.pathname.replace(/\/*$/, '/');
      if (!path.endsWith(tail)) throw new ShopRefusal(NO_WOO);
      at = `https://${next.host}${path}`;
      continue;
    }
    const d = r.data as { name?: unknown; namespaces?: unknown } | null;
    if (r.status === 200 && Array.isArray(d?.namespaces)) {
      if (!d.namespaces.includes('wc/v3')) throw new ShopRefusal('This is a WordPress site, but WooCommerce is not switched on there.');
      const found = at.slice(0, -tail.length);
      return { url: found, name: words(d.name).slice(0, 80) || found.replace(/^https:\/\/(www\.)?/, '') };
    }
    if (r.status === 401 || r.status === 403 || r.status === 429) throw new ShopRefusal(BLOCKED);
    if (r.status >= 500) throw new ShopRefusal(NO_ANSWER);
    throw new ShopRefusal(`${NO_WOO} If it is one, open Settings, Permalinks in WordPress and choose "Post name".`);
  }
  throw new ShopRefusal(NO_WOO);
}

/** Reads one order's number with the keys. Throws the reason when that fails. */
export async function tryKeys(url: string, key: string, secret: string): Promise<void> {
  const at = `${url}/wp-json/wc/v3/orders?per_page=1&_fields=id`;
  let r = await get(at, { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` });
  // Some servers drop the header; WooCommerce then takes the keys in the address.
  if (r.status === 401) r = await get(`${at}&${new URLSearchParams({ consumer_key: key, consumer_secret: secret })}`);
  if (r.status === 200 && Array.isArray(r.data)) return;
  if (r.status === 401 || r.status === 403) throw new ShopRefusal('Your shop did not accept the keys. Connect again, as an administrator of the shop.');
  throw new ShopRefusal(NO_ANSWER);
}

/** WooCommerce's own page where the owner says yes. */
export function approvalUrl(shopUrl: string, ref: string): string {
  const q = new URLSearchParams({
    app_name: 'Sosial', scope: 'read_write', user_id: ref,
    return_url: `${SITE_URL}/crm/apps`, callback_url: `${SITE_URL}/api/shops/woocommerce/keys`,
  });
  return `${shopUrl}/wc-auth/v1/authorize?${q}`;
}

/** Is this really from the shop? Over the untouched body. */
export function signedBy(secret: string, raw: Buffer, given: string | null): boolean {
  const want = createHmac('sha256', secret).update(raw).digest();
  const got = Buffer.from(given ?? '', 'base64');
  return want.length === got.length && timingSafeEqual(want, got);
}
