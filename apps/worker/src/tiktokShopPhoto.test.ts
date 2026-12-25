import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { shopPhoto } from './tiktokShopPhoto.js';

const make = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#ff0000' } });
const size = async (b: Buffer) => {
  const m = await sharp(b).metadata();
  return { w: m.width!, h: m.height!, format: m.format };
};

describe('a photo for TikTok Shop', () => {
  it('leaves a photo that already fits untouched', async () => {
    for (const [w, h] of [[1080, 1920], [1000, 1000], [1920, 1080]]) {
      const src = await make(w, h).png().toBuffer();
      const out = await shopPhoto(src);
      expect(out.buf).toBe(src);
      expect(out.type).toBe('image/png');
    }
  });

  it('adds bars to a tall screenshot and a wide banner, cutting nothing', async () => {
    const tall = await size((await shopPhoto(await make(1170, 2532).jpeg().toBuffer())).buf);
    expect(tall.h).toBe(2532);
    expect(tall.w / tall.h).toBeGreaterThanOrEqual(9 / 16);
    expect(tall.w / tall.h).toBeLessThan(0.57);
    const wide = await size((await shopPhoto(await make(3000, 700).jpeg().toBuffer())).buf);
    expect(wide.w).toBe(3000);
    expect(wide.w / wide.h).toBeLessThanOrEqual(16 / 9);
    expect(wide.w / wide.h).toBeGreaterThan(1.77);
  });

  it('turns a phone photo the right way up and makes a GIF a JPEG', async () => {
    const turned = await size((await shopPhoto(await make(1600, 1200).withMetadata({ orientation: 6 }).jpeg().toBuffer())).buf);
    expect([turned.w, turned.h]).toEqual([1200, 1600]);
    const gif = await shopPhoto(await make(300, 300).gif().toBuffer());
    expect(gif.type).toBe('image/jpeg');
    expect((await size(gif.buf)).format).toBe('jpeg');
  });

  it('brings a photo over 10 MB under it', { timeout: 60_000 }, async () => {
    const noise = await sharp({ create: { width: 2600, height: 2600, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
    expect(noise.length).toBeGreaterThan(10 * 1024 * 1024);
    expect((await shopPhoto(noise)).buf.length).toBeLessThanOrEqual(10 * 1024 * 1024);
  });

  it('refuses a file that is no photo', async () => {
    await expect(shopPhoto(Buffer.from('hello'))).rejects.toThrow();
  });
});
