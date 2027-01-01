import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanShopUrl, isShopKey, shopHost, shopProblem } from './crmShops';

vi.mock('@/lib/publicHost', () => ({ publicHostProblem: async (h: string) => (h.endsWith('.local') ? 'private' : null) }));
const { approvalUrl, findShop, signedBy, tryKeys } = await import('./crmShopsServer');

describe('cleanShopUrl', () => {
  it('takes an address however it is typed', () => {
    expect(cleanShopUrl(' Kedai.com ')).toBe('https://kedai.com');
    expect(cleanShopUrl('http://www.kedai.com/shop/')).toBe('https://www.kedai.com/shop');
    expect(cleanShopUrl('https://kedai.com/wp-admin/admin.php?page=wc-orders#a')).toBe('https://kedai.com');
    expect(cleanShopUrl('https://kedai.com/toko/wp-login.php')).toBe('https://kedai.com/toko');
  });
  it('refuses what is no shop address', () => {
    for (const t of ['', 'kedai', 'my shop.com', 'ftp://kedai.com', 'javascript:alert(1)', 'https://me:pw@kedai.com', `${'a'.repeat(300)}.com`]) expect(cleanShopUrl(t), t).toBeNull();
  });
  it('shows it short', () => expect(shopHost('https://www.kedai.com/shop')).toBe('kedai.com/shop'));
});

it('knows WooCommerce keys', () => {
  expect(isShopKey(`ck_${'a1'.repeat(20)}`, 'ck')).toBe(true);
  expect(isShopKey(`ck_${'a1'.repeat(20)}`, 'cs')).toBe(false);
  expect(isShopKey('ck_123', 'ck')).toBe(false);
});

it('says what is wrong, but not for a short break', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  expect(shopProblem({ error: null, synced_at: null }, now)).toBeNull();
  expect(shopProblem({ error: 'down', synced_at: '2026-12-30T10:00:00Z' }, now)).toBeNull();
  expect(shopProblem({ error: 'down', synced_at: '2026-12-30T02:00:00Z' }, now)?.again).toBe(false);
  expect(shopProblem({ error: 'key', synced_at: '2026-12-30T11:59:00Z' }, now)?.again).toBe(true);
});

describe('the shop itself', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answers = (...list: [number, unknown, string?][]) => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      seen.push(String(u));
      const [status, body, to] = list.shift()!;
      return new Response(body === null ? null : JSON.stringify(body), { status, headers: to ? { location: to } : {} });
    });
    return seen;
  };
  const woo = { name: 'Kedai &#038; Co', namespaces: ['wp/v2', 'wc/v3'] };

  it('follows the shop to its real address and reads its name', async () => {
    answers([301, null, 'https://www.kedai.com/wp-json/?_fields=name,namespaces'], [200, woo]);
    expect(await findShop('https://kedai.com')).toEqual({ url: 'https://www.kedai.com', name: 'Kedai & Co' });
  });
  it('never looks inside private networks, not even after a redirect', async () => {
    const seen = answers([302, null, 'https://box.local/wp-json/']);
    await expect(findShop('https://kedai.com')).rejects.toThrow('cannot find this address');
    expect(seen).toHaveLength(1);
  });
  it('gives a plain reason', async () => {
    answers([200, { name: 'Blog', namespaces: ['wp/v2'] }]);
    await expect(findShop('https://kedai.com')).rejects.toThrow('WooCommerce is not switched on');
    answers([403, {}]);
    await expect(findShop('https://kedai.com')).rejects.toThrow('blocks Sosial');
    answers([301, null, 'http://kedai.com/wp-json/']);
    await expect(findShop('https://kedai.com')).rejects.toThrow('no secure address');
  });
  it('tries the keys in the address when the header gets lost', async () => {
    const seen = answers([401, {}], [200, []]);
    await tryKeys('https://kedai.com', 'ck_1', 'cs_2');
    expect(seen[0]).not.toContain('cs_2');
    expect(seen[1]).toContain('consumer_secret=cs_2');
    answers([401, {}], [401, {}]);
    await expect(tryKeys('https://kedai.com', 'ck_1', 'cs_2')).rejects.toThrow('did not accept the keys');
  });
  it('sends the owner to the approval page of the shop', () => {
    const u = new URL(approvalUrl('https://kedai.com/shop', 'abc'));
    expect(u.origin + u.pathname).toBe('https://kedai.com/shop/wc-auth/v1/authorize');
    expect(u.searchParams.get('user_id')).toBe('abc');
    expect(u.searchParams.get('callback_url')).toMatch(/^https?:\/\/.+\/api\/shops\/woocommerce\/keys$/);
  });
});

it('believes only messages signed with the secret', () => {
  const raw = Buffer.from('{"id":1}');
  const good = createHmac('sha256', 's').update(raw).digest('base64');
  expect(signedBy('s', raw, good)).toBe(true);
  expect(signedBy('other', raw, good)).toBe(false);
  expect(signedBy('s', Buffer.from('{"id":2}'), good)).toBe(false);
  expect(signedBy('s', raw, null)).toBe(false);
});
