import { describe, expect, it, vi } from 'vitest';
import { coverMessages } from './i18n/covers';
import { LOCALES } from './i18n/locales';
import { coversOfTargets, coverTargetOptions } from './webCovers';

const file = { name: 'c.jpg' } as File;
const upload = () => vi.fn(async (_f: File) => 'ws/new.jpg');
const all = new Set(['tiktok', 'tiktok_business', 'youtube', 'instagram']);

describe('saving covers from the web composer', () => {
  it('saves nothing when nothing was picked', async () => {
    expect(await coverTargetOptions({}, all, upload())).toEqual({});
  });
  it('sends an own picture to Business connections and the moment to the others', async () => {
    const up = upload();
    expect(await coverTargetOptions({ tiktok: { url: 'blob:x', file }, tiktokAtMs: 1500.4 }, all, up)).toEqual({
      tiktok: { ttCoverMs: 1500 },
      tiktok_business: { ttCoverPath: 'ws/new.jpg' },
    });
    expect(up).toHaveBeenCalledTimes(1);
  });
  it('only touches networks on the post', async () => {
    const up = upload();
    expect(await coverTargetOptions({ tiktok: { url: '', file }, youtube: { url: '', file }, tiktokAtMs: 0 }, new Set(['tiktok']), up)).toEqual({ tiktok: { ttCoverMs: 0 } });
    expect(up).not.toHaveBeenCalled();
  });
  it('keeps a failed upload an error', async () => {
    await expect(coverTargetOptions({ youtube: { url: '', file } }, all, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  });
});

describe('editing a saved post', () => {
  it('starts from the saved covers and saves the same ones again, without a new upload', async () => {
    const saved = {
      tiktok: { ttCoverMs: 2000 }, tiktok_business: { ttCoverPath: 'ws/a.jpg' },
      youtube: { cover_path: 'ws/y.jpg' }, instagram: { cover_url: 'https://x.test/i.jpg' },
    };
    const covers = coversOfTargets(Object.entries(saved).map(([provider, options]) => ({ provider, options })));
    expect(covers).toEqual({
      tiktokAtMs: 2000, tiktok: { url: '', path: 'ws/a.jpg' },
      youtube: { url: '', path: 'ws/y.jpg' }, instagram: { url: 'https://x.test/i.jpg', link: 'https://x.test/i.jpg' },
    });
    const up = upload();
    expect(await coverTargetOptions(covers, all, up)).toEqual(saved);
    expect(up).not.toHaveBeenCalled();
  });
  it('reads a post without covers as none', () => {
    expect(coversOfTargets([{ provider: 'tiktok', options: null }, { provider: 'x', options: { ttCoverMs: 4 } }])).toEqual({});
  });
});

it('has every cover text in every language, without em dashes', () => {
  const keys = Object.keys(coverMessages.en);
  for (const l of LOCALES) {
    expect(Object.keys(coverMessages[l])).toEqual(keys);
    for (const k of keys) {
      expect(coverMessages[l][k], `${l}.${k}`).toBeTruthy();
      expect(coverMessages[l][k]).not.toMatch(/—/);
      expect(coverMessages[l][k].includes('{name}')).toBe(coverMessages.en[k].includes('{name}'));
    }
  }
});
