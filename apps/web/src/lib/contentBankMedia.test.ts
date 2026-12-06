import { describe, expect, it } from 'vitest';
import { bankFileKind, fitWithin, formatBytes, shouldShrink, SHRINK_MAX_EDGE } from './contentBankMedia';
import { normItem } from './contentBank';

describe('content bank uploads', () => {
  it('routes files by type', () => {
    expect(bankFileKind({ name: 'a.jpg', type: 'image/jpeg' })).toBe('image');
    expect(bankFileKind({ name: 'a.mov', type: 'video/quicktime' })).toBe('video');
    expect(bankFileKind({ name: 'faq.md', type: '' })).toBe('text');
    expect(bankFileKind({ name: 'prices.CSV', type: '' })).toBe('text');
    expect(bankFileKind({ name: 'notes.txt', type: 'text/plain' })).toBe('text');
    expect(bankFileKind({ name: 'deck.pdf', type: 'application/pdf' })).toBe('unsupported');
    expect(bankFileKind({ name: 'brief.docx', type: '' })).toBe('unsupported');
  });

  it('fits images inside the max edge without upscaling', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: SHRINK_MAX_EDGE, height: 1536 });
    expect(fitWithin(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(fitWithin(3000, 6000)).toEqual({ width: 1024, height: SHRINK_MAX_EDGE });
    expect(fitWithin(0, 0)).toEqual({ width: 0, height: 0 });
  });

  it('only shrinks still images that are big', () => {
    expect(shouldShrink({ type: 'image/jpeg', size: 500_000 }, 4000, 3000)).toBe(true);
    expect(shouldShrink({ type: 'image/png', size: 3_000_000 }, 1200, 1200)).toBe(true);
    expect(shouldShrink({ type: 'image/jpeg', size: 700_000 }, 1080, 1350)).toBe(true);
    expect(shouldShrink({ type: 'image/jpeg', size: 400_000 }, 1080, 1350)).toBe(false);
    expect(shouldShrink({ type: 'image/gif', size: 9_000_000 }, 4000, 4000)).toBe(false);
    expect(shouldShrink({ type: 'image/svg+xml', size: 9_000_000 }, 4000, 4000)).toBe(false);
  });

  it('formats sizes', () => {
    expect(formatBytes(900)).toBe('900 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3.1 * 1024 * 1024)).toBe('3.1 MB');
  });

  it('accepts the media join as an object or an array', () => {
    const base = { id: 'i', kind: 'media', media_id: 'm' };
    const m = { id: 'm', kind: 'image', thumb_path: 't', storage_path: 's', storage_backend: 'r2', original_filename: 'a.jpg', byte_size: 1 };
    expect(normItem({ ...base, media: m }).media).toEqual(m);
    expect(normItem({ ...base, media: [m] }).media).toEqual(m);
    expect(normItem({ ...base, media: [] }).media).toBeNull();
    expect(normItem({ ...base }).media).toBeNull();
  });
});
