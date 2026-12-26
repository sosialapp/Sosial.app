import { describe, expect, it } from 'vitest';
import { CAPTION_CATEGORIES, CAPTION_TEMPLATES, readyCaptions } from './captionTemplates';

describe('ready-made captions', () => {
  it('has at least 25, with every category filled', () => {
    expect(CAPTION_TEMPLATES.length).toBeGreaterThanOrEqual(25);
    for (const c of CAPTION_CATEGORIES) expect(CAPTION_TEMPLATES.filter((t) => t.cat === c).length).toBeGreaterThanOrEqual(4);
  });
  it('uses each id once and no long dashes', () => {
    expect(new Set(CAPTION_TEMPLATES.map((t) => t.id)).size).toBe(CAPTION_TEMPLATES.length);
    expect(JSON.stringify(CAPTION_TEMPLATES)).not.toMatch(/[\u2013\u2014]/);
  });
  it('fits a short network once filled in (Threads, 500)', () => {
    for (const t of CAPTION_TEMPLATES) expect(Math.max(t.en.body.length, t.ms.body.length)).toBeLessThan(400);
  });
  it('gives Malay to Malay readers and English to the rest', () => {
    expect(readyCaptions('ms')[0].name).toBe('Produk baru');
    expect(readyCaptions('fr')[0].name).toBe('New product');
  });
});
