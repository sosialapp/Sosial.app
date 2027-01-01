import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const files = new Map<string, Buffer>();
const removed: string[] = [];
vi.mock('./rest', () => ({
  storageHeadSize: vi.fn(async (_b: string, p: string) => files.get(p)?.length ?? null),
  storageStream: vi.fn(async (_b: string, p: string, r?: { start: number; end?: number }) => {
    const f = files.get(p);
    if (!f) return null;
    return { body: new Response(new Uint8Array(f.subarray(r?.start ?? 0, r?.end === undefined ? undefined : r.end + 1))).body, contentLength: 0 };
  }),
  storageSign: vi.fn(async (_b: string, p: string) => p),
  storageDownload: vi.fn(async (p: string) => {
    if (!files.has(p)) throw new Error('missing');
    return files.get(p)!;
  }),
  storageUpload: vi.fn(async (_b: string, p: string, body: Buffer) => void files.set(p, body)),
  storageRemove: vi.fn(async (_b: string, p: string) => void removed.push(p)),
  storageChunks: vi.fn(),
}));
// The size check signs its own link and needs ffprobe; tiktokVideo.test.ts covers it.
vi.mock('./tiktokVideo', () => ({ fitTikTokVideo: async () => null }));
const business = vi.hoisted(() => ({ calls: [] as any[], status: { status: 'PUBLISH_COMPLETE', post_ids: ['73'] } as any }));
vi.mock('./tiktokBusiness', async (orig) => ({
  ...(await orig<typeof import('./tiktokBusiness')>()),
  ensureToken: async () => 'tok',
  businessRequest: async (r: any) => {
    business.calls.push(r);
    return r.method === 'POST' ? { share_id: 'pub1' } : business.status;
  },
}));

import { coverMoment, coverWithin, fitCover } from './tiktokCover';
import { storageSign } from './rest';
import { publishTikTokBusinessTarget } from './tiktokBusinessPublish';
import { publishWith } from './tiktok';
import { mp4LengthMs } from './videoLength';

const box = (type: string, body: Buffer) => {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(body.length + 8, 0);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, body]);
};
const mvhd = (scale: number, units: number, long = false) => {
  const b = Buffer.alloc(long ? 112 : 100);
  if (long) {
    b[0] = 1;
    b.writeUInt32BE(scale, 20);
    b.writeBigUInt64BE(BigInt(units), 24);
  } else {
    b.writeUInt32BE(scale, 12);
    b.writeUInt32BE(units, 16);
  }
  return box('mvhd', b);
};
/** The moov box after the picture data, the way phones save it. */
const mp4 = (ms: number, long = false) =>
  Buffer.concat([box('ftyp', Buffer.alloc(16)), box('mdat', Buffer.alloc(5000)), box('moov', mvhd(1000, ms, long))]);
const lengthOf = (f: Buffer) => mp4LengthMs(async (s, n) => f.subarray(s, s + n), f.length);

const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#cc3355' } }).png().toBuffer();

beforeEach(() => {
  files.clear();
  removed.length = 0;
  business.calls.length = 0;
  business.status = { status: 'PUBLISH_COMPLETE', post_ids: ['73'] };
  vi.stubEnv('WORKER_SERVICE_ROLE_KEY', 'k');
  vi.stubEnv('WORKER_SITE_URL', 'https://example.com');
  vi.stubEnv('TT_PULL_HOSTS', 'store.test');
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('video length from the file itself', () => {
  it('reads both header versions, wherever the header sits', async () => {
    expect(await lengthOf(mp4(12_345))).toBe(12_345);
    expect(await lengthOf(mp4(7_000, true))).toBe(7_000);
    expect(await lengthOf(Buffer.concat([box('moov', mvhd(600, 1200)), box('mdat', Buffer.alloc(50))]))).toBe(2_000);
  });
  it('answers null when the file does not say', async () => {
    expect(await lengthOf(mp4(0))).toBeNull();
    expect(await lengthOf(Buffer.from('not a video at all, just some text in a file'))).toBeNull();
    expect(await lengthOf(Buffer.alloc(200))).toBeNull();
    expect(await lengthOf(Buffer.alloc(0))).toBeNull();
  });
});

describe('the picked moment', () => {
  it('never lies past the last frame', () => {
    expect(coverWithin(1500, 10_000)).toBe(1500);
    expect(coverWithin(99_000, 10_000)).toBe(9_750);
    expect(coverWithin(500, 100)).toBe(0);
    expect(coverWithin(1500, null)).toBe(1500);
  });
  it('uses the saved length first, then the file, and sends nothing when nothing was picked', async () => {
    files.set('v.mp4', mp4(4_000));
    expect(await coverMoment(undefined, { storage_path: 'v.mp4' })).toBeUndefined();
    expect(await coverMoment(0, { storage_path: 'v.mp4' })).toBe(0);
    expect(await coverMoment(9_000, { storage_path: 'v.mp4', duration_ms: 6_000 })).toBe(5_750);
    expect(await coverMoment(9_000, { storage_path: 'v.mp4', duration_ms: null })).toBe(3_750);
    expect(await coverMoment(9_000, { storage_path: 'gone.mp4' })).toBe(9_000);
  });
});

describe('own picture', () => {
  it('is fitted into TikTok’s box without cropping', async () => {
    const size = async (w: number, h: number) => {
      const m = await sharp(await fitCover(await picture(w, h))).metadata();
      return [m.format, m.width, m.height];
    };
    expect(await size(2160, 3840)).toEqual(['jpeg', 1080, 1920]);
    expect(await size(3840, 2160)).toEqual(['jpeg', 1920, 1080]);
    expect(await size(600, 600)).toEqual(['jpeg', 600, 600]);
  });
  it('refuses a picture under 360 pixels', async () => {
    await expect(fitCover(await picture(300, 900))).rejects.toThrow(/at least 360/);
  });
});

const bundle = (provider: string, options: any, duration_ms: number | null = 10_000): any => ({
  target: { id: 't1', provider, caption: null, options: { ttPrivacy: 'SELF_ONLY', ...options }, status: 'queued' },
  post: { id: 'p1', title: '', body: 'Hello' },
  media: [{ storage_path: 'v.mp4', kind: 'video', mime_type: 'video/mp4', position: 0, byte_size: 6_000, duration_ms }],
  channel: { id: 'c1', external_id: 'biz1', instance_url: null, metadata: { username: 'sosial' } },
  secrets: { access_secret_id: null, refresh_secret_id: null, expires_at: null },
});
const settle = async <T,>(p: Promise<T>) => {
  let done: { v: T | null; e: any } | null = null;
  void p.then((v) => (done = { v, e: null }), (e) => (done = { v: null, e }));
  // The picture work runs outside the fake clock, so give it real turns too.
  while (!done) {
    await vi.advanceTimersByTimeAsync(2_000);
    await new Promise((r) => setImmediate(r));
  }
  return done as { v: T | null; e: any };
};

describe('what TikTok Business is sent', () => {
  const send = async (options: any, duration?: number | null) => {
    const r = await settle(publishTikTokBusinessTarget(bundle('tiktok_business', options, duration)));
    return { ...r, body: business.calls.find((c) => c.method === 'POST')?.body };
  };
  it('sends no cover field when nothing was picked', async () => {
    const { v, body } = await send({});
    expect(v?.remoteId).toBe('73,pub1');
    expect(body.post_info).not.toHaveProperty('thumbnail_offset');
    expect(body).not.toHaveProperty('custom_thumbnail_url');
  });
  it('sends the picked moment, kept inside the video', async () => {
    expect((await send({ ttCoverMs: 1500 })).body.post_info.thumbnail_offset).toBe(1500);
    business.calls.length = 0;
    expect((await send({ ttCoverMs: 60_000 })).body.post_info.thumbnail_offset).toBe(9_750);
  });
  it('sends an own picture on our domain, drops the moment, and deletes the copy after', async () => {
    files.set('ws/cover.png', await picture(1080, 1920));
    const { e, body } = await send({ ttCoverPath: 'ws/cover.png', ttCoverMs: 1500 });
    expect(e).toBeNull();
    expect(body.custom_thumbnail_url).toMatch(/^https:\/\/example\.com\/api\/media\/pull\/.+\/cover\.jpg$/);
    expect(body.post_info).not.toHaveProperty('thumbnail_offset');
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^converted\/ttcover-/);
    expect(files.has('ws/cover.png')).toBe(true);
  });
  it('keeps the copy while TikTok is still working on the post', async () => {
    business.status = { status: 'PROCESSING_DOWNLOAD' };
    files.set('ws/cover.png', await picture(1080, 1920));
    expect((await send({ ttCoverPath: 'ws/cover.png' })).v?.remoteId).toBe('pub1');
    expect(removed).toHaveLength(0);
  });
  it('posts nothing when the picture can’t be used', async () => {
    files.set('ws/cover.png', Buffer.from('this is no picture'));
    const { e, body } = await send({ ttCoverPath: 'ws/cover.png' });
    expect(e.message).toMatch(/^Cover image: must be/);
    expect(body).toBeUndefined();
  });
});

describe('what the regular TikTok API is sent', () => {
  const send = async (options: any, duration?: number | null) => {
    let init: any;
    vi.stubGlobal('fetch', vi.fn(async (url: string, o: any) => {
      const data = /creator_info/.test(url)
        ? { privacy_level_options: ['SELF_ONLY'] }
        : /video\/init/.test(url)
          ? ((init = JSON.parse(o.body)), { publish_id: 'pub2', upload_url: 'https://up.test/x' })
          : { status: 'PUBLISH_COMPLETE' };
      return { ok: true, status: 200, json: async () => ({ error: { code: 'ok' }, data }), arrayBuffer: async () => new ArrayBuffer(0) };
    }));
    vi.mocked(storageSign).mockResolvedValueOnce('https://store.test/v.mp4');
    const r = await settle(publishWith(bundle('tiktok', options, duration), 'tok'));
    expect(r.e).toBeNull();
    return init.post_info;
  };
  it('sends no cover field when nothing was picked', async () => {
    expect(await send({})).not.toHaveProperty('video_cover_timestamp_ms');
  });
  it('sends the picked moment, kept inside the video', async () => {
    expect((await send({ ttCoverMs: 2_000 })).video_cover_timestamp_ms).toBe(2_000);
    files.set('v.mp4', mp4(3_000));
    expect((await send({ ttCoverMs: 60_000 }, null)).video_cover_timestamp_ms).toBe(2_750);
  });
  it('never sends an own picture, this API has no field for it', async () => {
    expect(JSON.stringify(await send({ ttCoverPath: 'ws/cover.png', ttCoverMs: 2_000 }))).not.toMatch(/cover\.png|thumbnail/);
  });
});
