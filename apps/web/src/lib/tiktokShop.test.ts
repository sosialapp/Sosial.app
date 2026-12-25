import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isPhotoPost, linkTitleProblem, priceLabel, readProfile, readShopProducts, readShowcase, shopMediaProblem, suggestLinkTitle } from './tiktokShop';
import { creatorAuthUrl, readTokens, sameShopAccount, signShopRequest } from './tiktokShopSign';

describe('signShopRequest', () => {
  it('sorts the query, leaves out sign and access_token, and wraps with the secret', () => {
    const want = createHmac('sha256', 'sec').update('sec/p/xapp_keykpage_size20timestamp1{"a":1}sec').digest('hex');
    expect(
      signShopRequest('sec', '/p/x', { timestamp: '1', page_size: '20', sign: 'no', access_token: 'no', app_key: 'k' }, '{"a":1}'),
    ).toBe(want);
  });
});

describe('readTokens', () => {
  const ok = {
    access_token: 'a', refresh_token: 'r', access_token_expire_in: 1766500000, refresh_token_expire_in: 1798000000,
    open_id: 'o', user_type: 1, granted_scopes: ['creator.showcase.read'],
  };
  it('reads the expiry as a moment, not a duration', () => {
    expect(readTokens(ok)).toMatchObject({ expiresAt: new Date(1766500000000).toISOString(), userType: 1, openId: 'o' });
  });
  it('refuses an answer without a token or expiry', () => {
    expect(readTokens({ ...ok, access_token: '' })).toBeNull();
    expect(readTokens({ ...ok, access_token_expire_in: undefined })).toBeNull();
    expect(readTokens(null)).toBeNull();
  });
  it('does not take a missing user type for a seller', () => {
    expect(readTokens({ ...ok, user_type: undefined })?.userType).toBe(-1);
  });
});

describe('accounts', () => {
  it('matches the username, ignoring @ and case', () => {
    expect(sameShopAccount('Sosial', '@sosial')).toBe(true);
    expect(sameShopAccount('other', 'sosial')).toBe(false);
    expect(sameShopAccount('', 'sosial')).toBe(false);
    expect(sameShopAccount('any', undefined)).toBe(true);
  });
  it('escapes the state in the approval link', () => {
    expect(creatorAuthUrl('k', 'a&b')).toBe('https://shop.tiktok.com/alliance/creator/auth?app_key=k&state=a%26b');
  });
  it('reads the profile', () => {
    expect(readProfile({ username: 'me', selection_region: 'MY', user_type: 'TIKTOK_SHOP_CREATOR', permissions: ['X'], avatar: { url: 'http://x' } }))
      .toEqual({ username: 'me', avatar: '', accountType: 'TIKTOK_SHOP_CREATOR', region: 'MY', permissions: ['X'] });
  });
});

describe('link titles', () => {
  it('allows under 30 letters, numbers and spaces in any language', () => {
    expect(linkTitleProblem('Kasut sukan 2026')).toBeNull();
    expect(linkTitleProblem('รองเท้าผ้าใบ')).toBeNull();
    expect(linkTitleProblem('a'.repeat(29))).toBeNull();
    expect(linkTitleProblem('a'.repeat(30))).toBe('long');
    expect(linkTitleProblem('Buy now!')).toBe('chars');
    expect(linkTitleProblem('Shoes 👟')).toBe('chars');
    expect(linkTitleProblem('  ')).toBe('empty');
  });
  it('suggests a title that always passes, or nothing', () => {
    for (const n of ["Women's Running-Shoes, size 38 (new) best offer", '超轻便携式家用无线充电宝大容量快充手机通用迷你移动电源学生男女', '𠮷'.repeat(40), 'x'.repeat(80)]) {
      expect(linkTitleProblem(suggestLinkTitle(n))).toBeNull();
    }
    expect(suggestLinkTitle("Women's Running-Shoes, size 38 (new)")).toBe('Womens Running Shoes size 38');
    expect(suggestLinkTitle('🔥🔥')).toBe('');
  });
});

describe('products', () => {
  const p = (over: object = {}) => ({
    id: '1', title: 'Shirt', shop: { name: 'S' }, main_images: [{ url: 'https://x/a.webp' }],
    price: { original_price: { minimum_amount: '20.00', maximum_amount: '30.00', currency: 'MYR' }, seller_discount_price: { minimum_amount: '10.00', maximum_amount: '10.00', currency: 'MYR' } },
    status: { inventory_status: 'IN_STOCK', review_status: 'APPROVED', is_hidden: false, added_status: 'ADDED', ...over },
  });
  const problem = (over: object) => readShowcase({ products: [p(over)] }).products[0].problem;
  it('reads a showcase page with the price a buyer pays', () => {
    expect(readShowcase({ products: [p(), {}], next_page_token: 'n' })).toEqual({
      products: [{ id: '1', title: 'Shirt', image: 'https://x/a.webp', shop: 'S', min: '10.00', max: '10.00', currency: 'MYR', problem: null }],
      next: 'n',
    });
  });
  it('says why a product cannot be linked', () => {
    expect(problem({ inventory_status: 'SOLD_OUT' })).toBe('sold_out');
    expect(problem({ is_hidden: true })).toBe('hidden');
    expect(problem({ review_status: 'UNDER_REVIEW' })).toBe('not_approved');
    expect(problem({ added_status: 'REJECTED' })).toBe('not_approved');
    expect(problem({ review_status: undefined })).toBe('not_approved');
  });
  it('reads own shop products and survives an empty answer', () => {
    expect(readShopProducts({ products: [{ id: 2, title: 'T', images: [{ url: 'https://x/b' }], price: { amount: '5', currency: 'MYR' }, brand_name: 'B', added_status: 'ADDABLE' }] }).products[0])
      .toEqual({ id: '2', title: 'T', image: 'https://x/b', shop: 'B', min: '5', max: '5', currency: 'MYR', problem: null });
    expect(readShopProducts(undefined)).toEqual({ products: [], next: null });
  });
  it('shows one price or a range', () => {
    expect(priceLabel({ min: '10.00', max: '10.0', currency: 'USD' }, 'en')).toBe('$10.00');
    expect(priceLabel({ min: '10', max: '12', currency: 'USD' }, 'en')).toBe('$10.00 - $12.00');
    expect(priceLabel({ min: '', max: '', currency: '' }, 'en')).toBe('');
  });
});

describe('photos behind a shop link', () => {
  const photos = (n: number) => Array.from({ length: n }, () => 'image');
  it('takes 2 to 35 photos, and leaves videos alone', () => {
    expect(shopMediaProblem(photos(2), true)).toBeNull();
    expect(shopMediaProblem(photos(35), null)).toBeNull();
    expect(shopMediaProblem(['video'], false)).toBeNull();
    expect(shopMediaProblem([], false)).toBeNull();
    for (const kinds of [photos(1), photos(36), ['image', 'image', 'video']]) expect(shopMediaProblem(kinds, true)).toBe('photoCount');
  });
  it('says so when TikTok has not opened photos for the account', () => {
    expect(shopMediaProblem(photos(3), false)).toBe('photoOff');
  });
  it('knows a photo post by its address', () => {
    expect(isPhotoPost('https://www.tiktok.com/@a/photo/1')).toBe(true);
    expect(isPhotoPost('https://www.tiktok.com/@a/video/1')).toBe(false);
    expect(isPhotoPost(null)).toBe(false);
  });
});
