import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coverImage, imageTypeOf } from './coverImage.js';
import { fbLabelledReel, igAiLabel } from './meta.js';
import { createVideoPin } from './pinterest.js';
import { publishErrorKind } from './publishErrors.js';
import { optionsOf } from './tiktok.js';
import { businessOptionsOf, businessVideoPostInfo } from './tiktokBusinessPublish.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const cover = { blob: new Blob([JPEG], { type: 'image/jpeg' }), name: 'cover.jpg' };

const saveId = vi.fn(async (_id: string | null) => {});
beforeEach(() => saveId.mockClear());

function stubFacebook(over: { thumbnails?: Response; status?: unknown } = {}) {
  const calls: { url: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url, body });
    if (url.endsWith('/video_reels')) {
      return Response.json(body.upload_phase === 'start' ? { video_id: 'v1', upload_url: 'https://rupload.example/v1' } : { success: true });
    }
    if (url === 'https://rupload.example/v1') return Response.json({ success: true });
    if (url.endsWith('/v1/thumbnails')) return over.thumbnails ?? Response.json({ success: true });
    return Response.json({ status: over.status ?? { publishing_phase: { status: 'complete' } } });
  }));
  const finished = () => calls.some((c) => c.body?.upload_phase === 'finish');
  return { calls, finished };
}

describe('Facebook reel with the AI label', () => {
  it('sets the cover before it publishes with the label', async () => {
    const { calls } = stubFacebook();
    expect(await fbLabelledReel('page', 'tok', 'https://x/v.mp4', 'Hi', cover, saveId, 0)).toBe('v1');
    const thumb = calls.findIndex((c) => c.url.endsWith('/thumbnails'));
    const finish = calls.findIndex((c) => c.body?.upload_phase === 'finish');
    expect(thumb).toBeGreaterThan(-1);
    expect(finish).toBeGreaterThan(thumb);
    expect(saveId.mock.calls).toEqual([['v1']]);
    expect(calls[finish].body).toMatchObject({ is_ai_generated: 'true', video_state: 'PUBLISHED', description: 'Hi' });
  });

  it('publishes nothing when the cover is refused', async () => {
    const { finished } = stubFacebook({ thumbnails: Response.json({ error: { message: 'bad image' } }, { status: 400 }) });
    await expect(fbLabelledReel('page', 'tok', 'u', '', cover, saveId, 0)).rejects.toThrow(/refused the cover: bad image/);
    expect(finished()).toBe(false);
    expect(saveId).not.toHaveBeenCalled();
  });

  it('saves the id before it waits, and stops waiting after a minute', async () => {
    const { calls } = stubFacebook({ status: { processing_phase: { status: 'in_progress' } } });
    let savedAt = -1;
    saveId.mockImplementationOnce(async () => { savedAt = calls.length; });
    expect(await fbLabelledReel('page', 'tok', 'u', '', null, saveId, 0)).toBe('v1');
    const polls = calls.filter((c) => c.url.includes('fields=status'));
    expect(polls).toHaveLength(12);
    expect(savedAt).toBe(calls.length - polls.length);
  });

  it('publishes nothing when the upload outlasts the job', async () => {
    const { finished } = stubFacebook();
    const t0 = Date.now();
    vi.spyOn(Date, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 91_000);
    const error = await fbLabelledReel('page', 'tok', 'u', '', null, saveId, 0).catch((e) => e);
    expect(finished()).toBe(false);
    expect(publishErrorKind(error.message)).toBe('transient');
  });

  it('fails when Facebook cannot process the video', async () => {
    stubFacebook({ status: { processing_phase: { status: 'error', error: { message: 'too long' } } } });
    await expect(fbLabelledReel('page', 'tok', 'u', '', null, saveId, 0)).rejects.toThrow('could not process the video: too long');
    expect(saveId.mock.calls).toEqual([['v1'], [null]]);
  });
});

describe('AI label on the other networks', () => {
  it('Instagram and TikTok send it only when asked', () => {
    expect(igAiLabel({ aiGenerated: true })).toEqual({ is_ai_generated: 'true' });
    expect(igAiLabel({})).toEqual({});
    expect(businessVideoPostInfo(businessOptionsOf({ aiGenerated: true }, null), 'x').is_ai_generated).toBe(true);
    expect(businessVideoPostInfo(businessOptionsOf({}, null), 'x')).not.toHaveProperty('is_ai_generated');
    // Also when the audience comes from the account's saved settings.
    expect(optionsOf({ aiGenerated: true }, { privacy: 'SELF_ONLY' }).aiGenerated).toBe(true);
  });

  it('Pinterest gets the disclosure on the Pin', async () => {
    let pin: any;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/media')) return Response.json({ media_id: 'm1', upload_url: 'https://s3.example/u', upload_parameters: {} });
      if (url.includes('/media/m1')) return Response.json({ status: 'succeeded' });
      if (url.endsWith('/pins')) { pin = JSON.parse(String(init.body)); return Response.json({ id: 'p1' }); }
      return new Response(null, { status: 204 });
    }));
    await createVideoPin('b', 't', 'T', 'D', Buffer.from('v'), 'video/mp4', { aiDisclosures: ['AI_MODIFIED'] });
    expect(pin.ai_disclosures).toEqual({ values: ['AI_MODIFIED'] });
  });
});

describe('coverImage', () => {
  it('reads the type from the bytes', () => {
    expect(imageTypeOf(JPEG)).toBe('jpeg');
    expect(imageTypeOf(new TextEncoder().encode('<html>'))).toBeNull();
  });

  it('refuses private addresses, also behind a redirect, and non-images', async () => {
    await expect(coverImage({ cover_url: 'http://169.254.169.254/x.jpg' })).rejects.toThrow('private address');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/x' } })));
    await expect(coverImage({ cover_url: 'https://8.8.8.8/x.jpg' })).rejects.toThrow('private address');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>')));
    await expect(coverImage({ cover_url: 'https://8.8.8.8/x.jpg' })).rejects.toThrow('JPEG, PNG or WebP');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JPEG)));
    expect((await coverImage({ cover_url: 'https://8.8.8.8/x.jpg' }))?.name).toBe('cover.jpg');
    expect(await coverImage({})).toBeNull();
  });
});
