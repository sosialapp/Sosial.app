import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ target: {} as any, login: {} as any, refreshes: 0, secrets: {} as Record<string, string> }));

vi.mock('sharp', () => ({ default: () => ({}) }));
vi.mock('./tiktokShopPhoto', () => ({ shopPhoto: vi.fn(async (buf: Buffer) => ({ buf, type: 'image/jpeg' })) }));
vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn() }));
vi.mock('./env', () => ({
  env: (k: string, d = '') => (k === 'TIKTOK_SHOP_APP_KEY' ? 'key' : k === 'TIKTOK_SHOP_APP_SECRET' ? 'shh' : d),
  required: () => 'x',
}));
vi.mock('./db', () => ({
  readSecret: vi.fn(async (id: string) => db.secrets[id] ?? null),
  updateSecret: vi.fn(),
  callRpc: vi.fn(async (fn: string, a: any) => {
    if (fn === 'rotate_tiktok_shop_login') {
      db.refreshes++;
      db.secrets.acc = a.p_access;
      db.login.expires_at = a.p_expires_at;
    }
    return true;
  }),
  rest: vi.fn(async (path: string) => structuredClone(path.includes('tiktok_shop_logins') ? [db.login] : [db.target])),
}));
vi.mock('./rest', () => ({
  storageSign: vi.fn(),
  storageDownload: vi.fn(),
  storageChunks: vi.fn(),
  storageHeadSize: vi.fn(async () => file.size),
  storageStream: vi.fn(async (_b: string, _p: string, r: { start: number; end: number }) => ({
    body: new Blob([new Uint8Array(r.end - r.start + 1)]).stream(),
  })),
  restPatch: vi.fn(async (_t: string, _id: string, body: any) => Object.assign(db.target, structuredClone(body))),
}));

import { isShopPost, publishShopPost, readCheck, shopLinkOf, shopRefusal, shopRunOf, ShopWait } from './tiktokShopPublish.js';
import { ShopPostError, shopChunks, shopVideoType, signShopRequest } from './tiktokShop.js';

const MB = 1024 * 1024;
const file = { size: 1000 };
const ID = 't1';
const link = { channelId: 'c1', productId: '1729', linkTitle: 'Blue mug' };
const bundle = () => ({
  target: { id: ID, provider: 'tiktok_business', caption: 'My mug', options: db.target.options },
  post: { body: 'body' },
  media: [{ storage_path: 'a/v.mp4', kind: 'video', mime_type: 'video/mp4', position: 0 }],
  channel: { id: 'c1' },
});

type Reply = Record<string, unknown> | 'drop' | (() => Record<string, unknown>);
let replies: Record<string, Reply>;
let calls: { what: string; url: URL; init: any }[];
const ok = (data: unknown) => ({ code: 0, message: 'Success', data });
const check = (status: string, issues: unknown[] = []) => ok({ precheck_task: { violation_check_result: { status, issues } } });
const count = (what: string) => calls.filter((c) => c.what === what).length;

const nameOf = (u: URL): string =>
  u.pathname.includes('token/refresh') ? 'refresh'
  : u.pathname.endsWith('video_files') ? 'upload'
  : u.pathname.endsWith('photo_files') ? 'photo'
  : u.pathname.endsWith('/photos') ? 'postPhotos'
  : /photos\/[^/]+\/status$/.test(u.pathname) ? 'photoStatus'
  : u.pathname.endsWith('file/init') ? 'init'
  : u.pathname.endsWith('/upload') ? 'chunk'
  : u.pathname.endsWith('precheck_task') ? 'check'
  : u.pathname.includes('precheck_tasks/') ? 'checkResult'
  : u.pathname.endsWith('/status') ? 'status'
  : 'post';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T00:00:00Z') });
  file.size = 1000;
  calls = [];
  db.refreshes = 0;
  db.secrets = { acc: 'tok', ref: 'r' };
  db.target = { status: 'queued', options: { ttPrivacy: 'PUBLIC_TO_EVERYONE', ttShop: link }, remote_id: null, remote_url: null };
  db.login = {
    username: 'shopper', access_token_secret_id: 'acc', refresh_token_secret_id: 'ref',
    expires_at: '2027-01-01T00:00:00Z', refresh_expires_at: '2027-12-01T00:00:00Z',
  };
  replies = {
    upload: ok({ video_file: { id: 'f1' } }),
    photo: () => ok({ photo_file: { photo_uri: `p${count('photo')}` } }),
    postPhotos: ok({ photo: { photo_post_id: 'ph1' }, quota: '3/day' }),
    photoStatus: ok({ photo: { photo_post_id: 'ph1', post_status: 'SUCCESS' } }),
    init: ok({ upload_url: 'https://open-api.tiktokglobalshop.com/file/v1/upload?r=1', upload_token: 'ut' }),
    chunk: ok({ resource_id: 'f2' }),
    check: ok({ precheck: { task_id: 'k1' } }),
    checkResult: check('SUCCESS'),
    post: ok({ video: { id: 'v1' } }),
    status: ok({ video: { post_status: 'SUCCESS' } }),
    refresh: ok({ access_token: 'tok2', refresh_token: 'r2', access_token_expire_in: 1_900_000_000 }),
  };
  vi.stubGlobal('fetch', vi.fn(async (raw: string, init: any) => {
    const url = new URL(raw);
    const what = nameOf(url);
    calls.push({ what, url, init });
    const r = replies[what];
    if (r === 'drop') throw new Error('socket hang up');
    return { status: 200, json: async () => (typeof r === 'function' ? r() : r) };
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const run = async (b = bundle()) => {
  const p = publishShopPost(b).then((v) => ({ v, e: null as any }), (e) => ({ v: null, e }));
  await vi.runAllTimersAsync();
  return p;
};

describe('shop video, start to finish', () => {
  it('uploads, checks, posts and returns the live link', async () => {
    const { v, e } = await run();
    expect(e).toBeNull();
    expect(v).toEqual({ remoteId: 'v1', remoteUrl: 'https://www.tiktok.com/@shopper/video/v1' });
    expect(calls.map((c) => c.what)).toEqual(['upload', 'check', 'checkResult', 'post', 'status']);
    const post = calls[3];
    expect(JSON.parse(post.init.body)).toEqual({
      video_info: { file_id: 'f1', title: 'My mug' },
      product_link_info: { product_id: '1729', title: 'Blue mug' },
    });
    const q = Object.fromEntries(post.url.searchParams);
    expect(q.sign).toBe(signShopRequest('shh', post.url.pathname, q, post.init.body));
    // TikTok leaves a multipart body out of the signature.
    const up = calls[0];
    const uq = Object.fromEntries(up.url.searchParams);
    expect(uq.sign).toBe(signShopRequest('shh', up.url.pathname, uq));
    expect(up.init.headers['content-type']).toBeUndefined();
  });

  it('sends the chosen cover moment', async () => {
    db.target.options.ttCoverMs = 1500;
    await run();
    expect(JSON.parse(calls.find((c) => c.what === 'post')!.init.body).video_info.cover_timestamp_ms).toBe(1500);
  });

  it('sends files over 10 MB in pieces', async () => {
    file.size = 45 * MB;
    expect((await run()).v?.remoteId).toBe('v1');
    expect(count('upload')).toBe(0);
    const pieces = calls.filter((c) => c.what === 'chunk');
    expect(pieces.map((c) => c.init.body.length / MB)).toEqual([20, 20, 5]);
    expect(pieces.map((c) => c.url.searchParams.get('chunk_num'))).toEqual(['1', '2', '3']);
    expect(pieces[0].url.searchParams.get('r')).toBe('1');
    expect(JSON.parse(calls.find((c) => c.what === 'post')!.init.body).video_info.file_id).toBe('f2');
  });
});

const photoBundle = (n = 3) => ({
  ...bundle(),
  // Stored out of order on purpose.
  media: Array.from({ length: n }, (_, i) => ({ storage_path: `a/${n - i}.jpg`, kind: 'image', mime_type: 'image/jpeg', position: n - 1 - i })),
});

describe('photos with a shop link', () => {
  it('uploads each photo, posts them with the product and returns the link', async () => {
    db.target.options.aiGenerated = true;
    const { v, e } = await run(photoBundle());
    expect(e).toBeNull();
    expect(v).toEqual({ remoteId: 'ph1', remoteUrl: 'https://www.tiktok.com/@shopper/photo/ph1' });
    expect(calls.map((c) => c.what)).toEqual(['photo', 'photo', 'photo', 'postPhotos', 'photoStatus']);
    expect(calls[3].url.pathname).toBe('/affiliate_creator/202610/photos');
    expect(JSON.parse(calls[3].init.body)).toEqual({
      photos_info: [{ photo_file_uris: 'p1' }, { photo_file_uris: 'p2' }, { photo_file_uris: 'p3' }],
      title: 'My mug',
      link_info: { post_type: '1', links: [{ product_id: '1729', link_title: 'Blue mug' }] },
      is_ai_generated: true,
    });
  });

  it('carries on after a lost upload without sending the first photos again', async () => {
    replies.photo = () => {
      if (count('photo') === 3) throw new Error('socket hang up');
      return ok({ photo_file: { photo_uri: `p${count('photo')}` } });
    };
    expect((await run(photoBundle())).e.kind).toBe('transient');
    expect(shopRunOf(db.target.options, ID)?.photoUris).toEqual(['p1', 'p2']);
    expect((await run(photoBundle())).v?.remoteId).toBe('ph1');
    expect(count('photo')).toBe(4);
    expect(JSON.parse(calls.find((c) => c.what === 'postPhotos')!.init.body).photos_info).toHaveLength(3);
  });

  it('never sends the post twice when the answer is lost', async () => {
    replies.postPhotos = 'drop';
    const { e } = await run(photoBundle());
    expect(e.message).toMatch(/may be live already/);
    expect(count('postPhotos')).toBe(1);
  });

  it('says when TikTok did not publish them', async () => {
    replies.photoStatus = ok({ photo: { post_status: 'FAIL' } });
    expect((await run(photoBundle())).e.message).toMatch(/Check the photos and product/);
    expect(db.target.options.ttShopRun).toBeUndefined();
  });
});

describe('never posts twice', () => {
  it('parks while TikTok checks, then carries on without a new upload', async () => {
    replies.checkResult = check('PROCESSING');
    const first = await run();
    expect(first.e).toBeInstanceOf(ShopWait);
    expect(shopRunOf(db.target.options, ID)?.taskId).toBe('k1');
    replies.checkResult = check('SUCCESS');
    expect((await run()).v?.remoteId).toBe('v1');
    expect([count('upload'), count('check'), count('post')]).toEqual([1, 1, 1]);
  });

  it('asks again when TikTok has no check result yet', async () => {
    let n = 0;
    replies.checkResult = () => (n++ ? check('SUCCESS') : { code: 36009003, message: 'Internal error' });
    const { v, e } = await run();
    expect(e).toBeNull();
    expect(v?.remoteId).toBe('v1');
    expect(count('checkResult')).toBe(2);
    expect(count('upload')).toBe(1);
    expect(count('post')).toBe(1);
  });

  it('keeps asking about a posted video instead of posting again', async () => {
    replies.status = ok({ video: { post_status: 'PROCESSING' } });
    expect((await run()).e).toBeInstanceOf(ShopWait);
    replies.status = 'drop';
    expect((await run()).e).toBeInstanceOf(ShopWait);
    replies.status = ok({ video: { post_status: 'SUCCESS' } });
    expect((await run()).v?.remoteId).toBe('v1');
    expect(count('post')).toBe(1);
  });

  it('counts a video TikTok still processes after 15 minutes as sent', async () => {
    replies.status = ok({ video: { post_status: 'PROCESSING' } });
    await run();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await run()).v?.remoteId).toBe('v1');
    expect(count('post')).toBe(1);
  });

  it('a second job joins the run that is still going', async () => {
    const b = bundle();
    const a = publishShopPost(b);
    const c = publishShopPost(b);
    await vi.runAllTimersAsync();
    expect(await c).toEqual(await a);
    expect(count('post')).toBe(1);
  });

  it.each<[string, Reply]>([
    ['the answer is lost', 'drop'],
    ['TikTok has an internal error', { code: 170001050, message: 'workflow' }],
    ['no video id comes back', ok({})],
  ])('stops and says so when %s', async (_n, reply) => {
    replies.post = reply;
    const { e } = await run();
    expect(e).toBeInstanceOf(ShopPostError);
    expect(e.kind).toBe('permanent');
    expect(e.message).toMatch(/may be live already/);
    expect(count('post')).toBe(1);
  });

  it('stops when the worker died right after sending the post', async () => {
    db.target.options.ttShopRun = { targetId: ID, fileId: 'f1', taskId: 'k1', checked: true, postingAt: '2026-12-23T23:59:00Z' };
    const { e } = await run();
    expect(e.message).toMatch(/may be live already/);
    expect(calls).toHaveLength(0);
  });

  it('returns the saved result for a post that is already sent', async () => {
    Object.assign(db.target, { status: 'sent', remote_id: 'v9', remote_url: 'u' });
    expect((await run()).v).toEqual({ remoteId: 'v9', remoteUrl: 'u' });
    expect(calls).toHaveLength(0);
  });

  it('a copied post does not reuse the original post’s run', async () => {
    db.target.options.ttShopRun = { targetId: 'other', videoId: 'old', postedAt: '2026-12-23T00:00:00Z' };
    expect((await run()).v?.remoteId).toBe('v1');
    expect(count('post')).toBe(1);
  });
});

describe('refusals', () => {
  it('a failed check blocks the post, gives the reason and lets Retry start over', async () => {
    replies.checkResult = check('FAIL', [{ risk: 'Pirated Content', suggestions: 'Use your own video.' }]);
    const { e } = await run();
    expect(e.kind).toBe('permanent');
    expect(e.message).toContain('Pirated Content: Use your own video.');
    expect(count('post')).toBe(0);
    expect(db.target.options.ttShopRun).toBeUndefined();
    expect(db.target.options.ttShop).toEqual(link);
  });

  it('quality tips do not block', () => {
    expect(readCheck({ precheck_task: { violation_check_result: { status: 'SUCCESS' }, good_quality_check_result: { status: 'FAIL' } } }).state).toBe('ok');
    expect(readCheck({}).state).toBe('wait');
  });

  it('retries a lost upload, keeps a known refusal final', async () => {
    replies.upload = 'drop';
    expect((await run()).e.kind).toBe('transient');
    replies.upload = ok({ video_file: { id: 'f1' } });
    replies.post = { code: 170001012, message: 'x' };
    const { e } = await run();
    expect(e.kind).toBe('permanent');
    expect(e.message).toMatch(/no longer available/);
  });

  it('says when TikTok could not publish after accepting', async () => {
    replies.status = ok({ video: { post_status: 'FAIL' } });
    const { e } = await run();
    expect(e.message).toMatch(/did not publish/);
    expect(db.target.options.ttShopRun).toBeUndefined();
  });

  it('refuses the wrong account, one photo, a mix and huge files before any call', async () => {
    expect(() => shopLinkOf({ ttShop: { ...link, channelId: 'c2' } }, 'c1')).toThrow(/another TikTok account/);
    expect(() => shopLinkOf({ ttShop: { ...link, linkTitle: 'x'.repeat(30) } }, 'c1')).toThrow(/1 to 29/);
    const b = bundle();
    b.media[0].kind = 'image';
    expect((await run(b)).e.message).toMatch(/2 to 35 photos/);
    b.media.push({ ...b.media[0], kind: 'video', position: 1 });
    expect((await run(b)).e.message).toMatch(/one video, or only photos/);
    file.size = 501 * MB;
    expect((await run()).e.message).toMatch(/500 MB/);
    expect(calls).toHaveLength(0);
    expect(shopRefusal(1, '')).toContain('error 1');
  });
});

describe('login and files', () => {
  it('refreshes a login close to its end, and one TikTok calls expired', async () => {
    db.login.expires_at = '2026-12-24T00:05:00Z';
    expect((await run()).v?.remoteId).toBe('v1');
    expect(db.refreshes).toBe(1);
    expect(calls.find((c) => c.what === 'post')!.init.headers['x-tts-access-token']).toBe('tok2');

    db.target.options.ttShopRun = undefined;
    db.secrets.acc = 'tok';
    let first = true;
    replies.check = () => {
      if (!first) return ok({ precheck: { task_id: 'k1' } }) as any;
      first = false;
      return { code: 105002, message: 'expired' };
    };
    expect((await run()).v?.remoteId).toBe('v1');
    expect(db.refreshes).toBe(2);
  });

  it('asks to connect again when the login is over', async () => {
    db.login.refresh_expires_at = '2026-12-01T00:00:00Z';
    expect((await run()).e.message).toMatch(/Connect TikTok Shop again/);
  });

  it('cuts files the way TikTok wants', () => {
    const sizes = (n: number) => shopChunks(n).map((c) => c.end - c.start + 1);
    expect(sizes(11 * MB)).toEqual([11 * MB]);
    expect(sizes(24 * MB)).toEqual([24 * MB]);
    expect(sizes(40 * MB)).toEqual([20 * MB, 20 * MB]);
    expect(sizes(500 * MB).reduce((a, b) => a + b)).toBe(500 * MB);
    expect(shopVideoType(null, 'x/clip.MOV')).toBe('video/quicktime');
    expect(shopVideoType('video/x-msvideo', 'a.avi')).toBeNull();
    expect(isShopPost('youtube', { ttShop: link })).toBe(false);
  });
});
