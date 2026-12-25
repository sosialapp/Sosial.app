import { beforeEach, describe, expect, it, vi } from 'vitest';

/** One fake database and one fake TikTok for the login, refresh and callback. */
const db = vi.hoisted(() => ({
  user: null as { id: string; email?: string; email_confirmed_at?: string } | null,
  role: 'owner',
  state: null as Record<string, unknown> | null,
  login: null as Record<string, unknown> | null,
  channel: null as Record<string, unknown> | null,
  member: null as Record<string, unknown> | null,
  claim: true,
  rotated: true,
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  released: 0,
}));

vi.mock('server-only', () => ({}));
vi.mock('./connectEvents', () => ({ logConnect: vi.fn(async () => {}), deviceOf: () => 'desktop' }));
vi.mock('./channelAccess', () => ({ channelManageError: async () => (db.role === 'owner' ? null : 'no') }));

/** Chainable query: every filter returns itself; equality filters must match the row. */
function query(row: () => Record<string, unknown> | null, take?: () => void) {
  const eqs: [string, unknown][] = [];
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'neq', 'gt', 'lt']) q[m] = () => q;
  q.eq = (k: string, v: unknown) => (eqs.push([k, v]), q);
  q.maybeSingle = async () => {
    const r = row();
    const hit = r && eqs.every(([k, v]) => r[k] === v) ? r : null;
    if (hit) take?.();
    return { data: hit, error: null };
  };
  return q;
}

vi.mock('./supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: db.user } }) },
    rpc: async () => ({ data: true }),
    from: (table: string) => query(() => (table === 'workspace_members' ? db.member : db.channel)),
  }),
}));
vi.mock('./supabase/admin', () => ({
  supabaseAdmin: () => ({
    from: (table: string) =>
      table === 'tiktok_shop_auth_states'
        ? { delete: () => query(() => db.state, () => (db.state = null)) }
        : { ...query(() => db.login), update: () => ({ eq: async () => void db.released++ }) },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      db.calls.push({ fn, args });
      if (fn === 'vault_read_secret') return { data: `secret-${args.secret_id}`, error: null };
      if (fn === 'claim_tiktok_shop_refresh' || fn === 'claim_tiktok_shop_seller_refresh') return { data: db.claim, error: null };
      if (fn === 'rotate_tiktok_shop_login' || fn === 'rotate_tiktok_shop_seller') return { data: db.rotated, error: null };
      return { data: null, error: null };
    },
  }),
}));

import { sellerGetFor, shopGetFor, shopOpenTo, stateHash } from './tiktokShopServer';
import { GET as callback } from '../app/api/oauth/tiktok-shop/callback/route';
import { createClient } from './supabase/server';

const CH = '11111111-1111-4111-8111-111111111111';
const WS = '22222222-2222-4222-8222-222222222222';
const DAY = 86_400_000;
const ME = { id: 'u1', email: 'Tester@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' };
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const unix = (n: number) => Math.floor((Date.now() + n * DAY) / 1000);
const tokens = (over = {}) => ({
  code: 0,
  data: { access_token: 'NEW', refresh_token: 'NEWR', access_token_expire_in: unix(7), refresh_token_expire_in: unix(90), open_id: 'o', user_type: 1, granted_scopes: [], ...over },
});
let seen: { url: URL; token: string | undefined }[] = [];
function tiktok(answer: (path: string, token?: string) => unknown) {
  seen = [];
  vi.stubGlobal('fetch', async (u: string, init: RequestInit) => {
    const url = new URL(u);
    const token = (init.headers as Record<string, string> | undefined)?.['x-tts-access-token'];
    seen.push({ url, token });
    const a = answer(url.pathname, token);
    if (a instanceof Error) throw a;
    return Response.json(a);
  });
}
const saved = () => db.calls.find((c) => c.fn === 'save_tiktok_shop_login')?.args;

beforeEach(() => {
  vi.stubEnv('TIKTOK_SHOP_APP_KEY', 'key');
  vi.stubEnv('TIKTOK_SHOP_APP_SECRET', 'app-secret');
  vi.stubEnv('TIKTOK_SHOP_OPEN', '');
  vi.stubEnv('TIKTOK_SHOP_TESTERS', 'other@example.com, tester@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(db, {
    user: { ...ME }, role: 'owner', claim: true, rotated: true, calls: [], released: 0,
    state: { state_hash: stateHash('s1'), user_id: 'u1', channel_id: CH, workspace_id: null },
    member: { workspace_id: WS, user_id: 'u1', status: 'active' },
    channel: { id: CH, workspace_id: 'w', provider: 'tiktok_business', handle: 'me', metadata: { username: 'me' } },
    login: { channel_id: CH, permissions: [], access_token_secret_id: 'a', refresh_token_secret_id: 'r', expires_at: inDays(5), refresh_expires_at: inDays(90) },
  });
});

describe('who sees TikTok Shop', () => {
  it('listed accounts only until it is opened, nobody without the app keys', async () => {
    const sb = await createClient();
    expect(await shopOpenTo(sb)).toBe(true);
    for (const user of [null, { ...ME, email: 'admin@example.com' }, { ...ME, email: 'xtester@example.com' }, { ...ME, email: undefined }, { ...ME, email_confirmed_at: undefined }]) {
      db.user = user;
      expect(await shopOpenTo(sb)).toBe(false);
    }
    db.user = { ...ME };
    vi.stubEnv('TIKTOK_SHOP_TESTERS', '');
    expect(await shopOpenTo(sb)).toBe(false);
    vi.stubEnv('TIKTOK_SHOP_OPEN', '1');
    expect(await shopOpenTo(sb)).toBe(true);
    vi.stubEnv('TIKTOK_SHOP_APP_SECRET', '');
    expect(await shopOpenTo(sb)).toBe(false);
  });
});

describe('tokens', () => {
  const ok = { code: 0, data: { products: [] } };
  it('uses a fresh token as it is, signed, with the token out of the URL', async () => {
    tiktok(() => ok);
    await shopGetFor(CH, '/p', { page_size: '20' });
    expect(seen).toHaveLength(1);
    expect(seen[0].token).toBe('secret-a');
    expect(seen[0].url.searchParams.get('sign')).toMatch(/^[0-9a-f]{64}$/);
    expect(seen[0].url.href).not.toMatch(/secret/);
  });
  it('refreshes within a day of the end and stores the new pair', async () => {
    db.login!.expires_at = inDays(0.5);
    tiktok((p) => (p.endsWith('/refresh') ? tokens() : ok));
    await shopGetFor(CH, '/p', {});
    expect(seen[1].token).toBe('NEW');
    expect(db.calls.find((c) => c.fn === 'rotate_tiktok_shop_login')?.args).toMatchObject({ p_access_secret_id: 'a', p_access: 'NEW', p_refresh: 'NEWR' });
  });
  it('keeps working with the current token when an early refresh fails', async () => {
    db.login!.expires_at = inDays(0.5);
    tiktok((p) => (p.endsWith('/refresh') ? new Error('down') : ok));
    await shopGetFor(CH, '/p', {});
    expect(seen[1].token).toBe('secret-a');
    expect(db.released).toBe(1);
  });
  it('refreshes once when TikTok says the token ran out', async () => {
    tiktok((p, tok) => (p.endsWith('/refresh') ? tokens() : tok === 'NEW' ? ok : { code: 105002, message: 'Expired credentials' }));
    await shopGetFor(CH, '/p', {});
    expect(seen.map((s) => s.token)).toEqual(['secret-a', undefined, 'NEW']);
  });
  it('asks to reconnect when the refresh is refused, and frees the lease', async () => {
    db.login!.expires_at = inDays(-1);
    tiktok(() => ({ code: 1, message: 'bad' }));
    await expect(shopGetFor(CH, '/p', {})).rejects.toMatchObject({ code: 'reconnect' });
    expect(db.released).toBe(1);
  });
  it('waits when another request is refreshing an ended token', async () => {
    db.login!.expires_at = inDays(-1);
    db.claim = false;
    tiktok(() => ok);
    await expect(shopGetFor(CH, '/p', {})).rejects.toMatchObject({ code: 'busy' });
    expect(seen).toHaveLength(0);
  });
  it('drops a refreshed token when the login changed meanwhile', async () => {
    db.login!.expires_at = inDays(-1);
    db.rotated = false;
    tiktok(() => tokens());
    await expect(shopGetFor(CH, '/p', {})).rejects.toMatchObject({ code: 'busy' });
  });
  it('never lets the app secret into an error', async () => {
    db.login!.expires_at = inDays(-1);
    tiktok(() => new Error('https://x?app_secret=app-secret'));
    await expect(shopGetFor(CH, '/p', {})).rejects.toSatisfy((e: Error) => !e.message.includes('app-secret'));
  });
});

describe('seller tokens', () => {
  it('refreshes with the seller functions and never touches a creator login', async () => {
    db.login = { ...db.login, id: 'S1', expires_at: inDays(0.5) };
    tiktok((p) => (p.endsWith('/refresh') ? tokens() : { code: 0, data: {} }));
    await sellerGetFor('S1', '/p', {});
    expect(seen[1].token).toBe('NEW');
    expect(db.calls.map((c) => c.fn).filter((f) => f !== 'vault_read_secret')).toEqual(['claim_tiktok_shop_seller_refresh', 'rotate_tiktok_shop_seller']);
    expect(db.calls.find((c) => c.fn === 'rotate_tiktok_shop_seller')?.args).toMatchObject({ p_seller: 'S1', p_access: 'NEW', p_refresh: 'NEWR' });
  });
  it('asks to reconnect when the login is gone', async () => {
    db.login = null;
    await expect(sellerGetFor('S1', '/p', {})).rejects.toMatchObject({ code: 'reconnect' });
  });
});

describe('seller callback', () => {
  const go = async () => (await callback(new Request('https://social.example.com/api/oauth/tiktok-shop/callback?code=c&state=s1'))).text();
  const seller = (shops: unknown[] = [{ id: '7', name: 'Shop', region: 'MY', cipher: 'C' }], over = {}) =>
    tiktok((p) => (p.endsWith('/get') ? tokens({ user_type: 0, ...over }) : { code: 0, data: { shops } }));
  const savedSeller = () => db.calls.find((c) => c.fn === 'save_tiktok_shop_seller')?.args;
  beforeEach(() => {
    db.state = { state_hash: stateHash('s1'), user_id: 'u1', channel_id: null, workspace_id: WS };
  });

  it('saves the shops for the team that started it', async () => {
    seller();
    expect(await go()).toContain('Your shop is connected');
    expect(savedSeller()).toMatchObject({ p_workspace: WS, p_user: 'u1', p_access: 'NEW', p_shops: [{ id: '7', name: 'Shop', region: 'MY', cipher: 'C' }] });
    expect(saved()).toBeUndefined();
  });
  it('refuses a creator login and a login without shops', async () => {
    const state = db.state;
    seller(undefined, { user_type: 1 });
    expect(await go()).toContain('not a seller login');
    db.state = state;
    seller([]);
    expect(await go()).toContain('No shop on this login');
    expect(savedSeller()).toBeUndefined();
  });
  it('refuses someone who left the team or may not manage it, without calling TikTok', async () => {
    const state = db.state;
    seller();
    db.role = 'member';
    expect(await go()).toContain('Ask an owner or admin');
    db.state = state;
    db.member = null;
    expect(await go()).toContain('That login expired');
    expect(seen).toHaveLength(0);
  });
});

describe('callback', () => {
  const go = async (qs = 'code=c&state=s1') => {
    const r = await callback(new Request(`https://social.example.com/api/oauth/tiktok-shop/callback?${qs}`));
    return { status: r.status, html: await r.text() };
  };
  const profile = (username = 'me', code = 0) => tiktok((p) => (p.endsWith('/get') ? tokens() : { code, data: { username, selection_region: 'MY' } }));

  it('saves the login for the channel that started it, once', async () => {
    profile();
    expect((await go()).status).toBe(200);
    expect(saved()).toMatchObject({ p_channel: CH, p_user: 'u1', p_access: 'NEW', p_username: 'me', p_region: 'MY' });
    db.calls = [];
    expect((await go()).html).toContain('That login expired');
    expect(saved()).toBeUndefined();
  });
  it('refuses a wrong state, another person, and someone signed out, without calling TikTok', async () => {
    profile();
    expect((await go('code=c&state=other')).status).toBe(400);
    db.user = { ...ME, id: 'u2' };
    expect((await go()).status).toBe(400);
    db.user = null;
    expect((await go()).html).toContain('Sign in first');
    expect(seen).toHaveLength(0);
  });
  it('refuses a member who may not manage channels', async () => {
    profile();
    db.role = 'member';
    expect((await go()).html).toContain('Ask an owner or admin');
    expect(seen).toHaveLength(0);
  });
  it('treats the word null as a no', async () => {
    profile();
    expect((await go('code=null&error=auth_denied&state=s1')).html).toContain('not connected');
    expect(seen).toHaveLength(0);
  });
  it('refuses another TikTok account and shows its name as text', async () => {
    profile('<b>x</b>');
    const r = await go();
    expect(r.html).toContain('another TikTok account');
    expect(r.html).not.toContain('<b>x');
    expect(saved()).toBeUndefined();
  });
  it('refuses a seller login', async () => {
    tiktok(() => tokens({ user_type: 0 }));
    expect((await go()).html).toContain('seller login');
    expect(saved()).toBeUndefined();
  });
  it('explains an account that has not joined TikTok Shop', async () => {
    profile('me', 16015007);
    expect((await go()).html).toContain('No TikTok Shop on this account');
    expect(saved()).toBeUndefined();
  });
});
