import { describe, expect, it } from 'vitest';
import { cleanQr, cleanQrLook, inkOnWhite, qrItems, qrOrder, qrPaint, qrPath, qrShape, qrSoftLayers, sliceAngles, sliceAt, sliceLabel } from './linkQr';
import type { LinkBlock } from './linkPage';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const block = (n: number, extra: Partial<LinkBlock> = {}) =>
  ({ id: id(n), kind: 'link', title: `Link ${n}`, url: `https://x${n}.example/`, visible: true, position: n, subtitle: '', media_id: null, ...extra }) as unknown as LinkBlock;

describe('QR wheel', () => {
  it('keeps the page and block ids, once each, at most six', () => {
    expect(cleanQr(['page', id(1), id(1), 'nope', 3])).toEqual(['page', id(1)]);
    expect(cleanQr([])).toBeUndefined();
    expect(cleanQr('page')).toBeUndefined();
    expect(cleanQr(['page', id(1), id(2), id(3), id(4), id(5), id(6)])?.length).toBe(6);
  });

  it('draws the page first, then the picked links that still exist', () => {
    const blocks = [block(1), block(2, { kind: 'header', url: null }), block(3, { url: 'https://instagram.com/maya', title: '' })];
    expect(qrItems([id(1), id(2), id(3), id(9)], blocks, 'https://example.com/@maya').map((i) => [i.label, i.brand])).toEqual([
      ['My page', null],
      ['Link 1', null],
      ['Instagram', 'instagram'],
    ]);
    expect(qrItems(undefined, blocks, 'https://example.com/@maya', 'Maya')).toEqual([{ id: 'page', label: 'Maya', url: 'https://example.com/@maya', brand: null }]);
    // The page turned off: only the links, and nothing at all when none are picked.
    expect(qrItems([id(1)], blocks, 'https://example.com/@maya', 'Maya', { page: false }).map((i) => i.id)).toEqual([id(1)]);
    expect(qrItems(undefined, blocks, 'https://example.com/@maya', 'Maya', { page: false })).toEqual([]);
  });

  it('orders the slices: the page where it was placed, else first, at most six', () => {
    expect(qrOrder([id(1), 'page'], undefined)).toEqual([id(1), 'page']);
    expect(qrOrder([id(1)], {})).toEqual(['page', id(1)]);
    expect(qrOrder(['page', id(1)], { page: false })).toEqual([id(1)]);
    expect(qrOrder([id(1), id(2), id(3), id(4), id(5), id(6)], undefined)).toHaveLength(6);
  });

  it('keeps known look settings only', () => {
    expect(cleanQrLook({ color: 'brand', dots: true, caption: 'top', text: '  Scan\n to chat ', logo: true, page: false, junk: 1 })).toEqual({
      color: 'brand',
      dots: true,
      caption: 'top',
      text: 'Scan to chat',
      logo: true,
      page: false,
    });
    expect(cleanQrLook({ color: '#25d366' })).toEqual({ color: '#25D366' });
    expect(cleanQrLook({ color: 'red', caption: 'bottom', dots: 'yes', page: true, text: '   ' })).toBeUndefined();
    expect(cleanQrLook(null)).toBeUndefined();
    expect(cleanQrLook({ text: 'x'.repeat(80) })?.text).toHaveLength(40);
  });

  it('paints the chosen slice in the accent, the brand or a custom colour', () => {
    expect(qrPaint(undefined, '#25D366', '#FFC62E', '#17150F')).toEqual({ fill: '#FFC62E', ink: '#17150F', code: '#22201B' });
    const wa = qrPaint({ color: 'brand' }, '#25D366', '#FFC62E', '#17150F');
    expect(wa.fill).toBe('#25D366');
    expect(wa.code).toBe('#22201B');
    // A plain link has no brand: the accent stays.
    expect(qrPaint({ color: 'brand' }, null, '#FFC62E', '#17150F').fill).toBe('#FFC62E');
    expect(qrPaint({ color: '#0A2540' }, null, '#FFC62E', '#17150F')).toMatchObject({ fill: '#0A2540', ink: '#FFFFFF' });
    // Coloured dots are darkened until they scan on white.
    const dots = qrPaint({ color: 'brand', dots: true }, '#25D366', '#FFC62E', '#17150F').code;
    expect(dots).not.toBe('#25D366');
    expect(dots).toBe(inkOnWhite('#25D366'));
    expect(inkOnWhite('#0A2540')).toBe('#0A2540');
  });

  it('lets single slices take a colour of their own', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(cleanQrLook({ colors: { [id]: '#25d366', page: '#0a2540', other: '#FFFFFF', bad: 'red' } })).toEqual({ colors: { [id]: '#25D366', page: '#0A2540' } });
    expect(cleanQrLook({ colors: { page: 'blue' } })).toBeUndefined();
    expect(cleanQrLook({ colors: ['#FFFFFF'] })).toBeUndefined();
    const look = { color: 'brand', colors: { [id]: '#0A2540' } };
    // Its own colour wins over the brand; other slices keep the rule for all.
    expect(qrPaint(look, '#25D366', '#FFC62E', '#17150F', id)).toMatchObject({ fill: '#0A2540', ink: '#FFFFFF' });
    expect(qrPaint(look, '#25D366', '#FFC62E', '#17150F', 'page').fill).toBe('#25D366');
    expect(qrPaint({ colors: { page: '#FFE45E' } }, null, '#111111', '#FFFFFF', 'page')).toMatchObject({ fill: '#FFE45E', ink: '#17150F' });
    expect(qrPaint({ colors: { page: '#FFE45E' }, dots: true }, null, '#111111', '#FFFFFF', 'page').code).toBe(inkOnWhite('#FFE45E'));
  });

  it('clears a square in the middle for the logo, with the highest error correction', () => {
    const plain = qrSoftLayers('https://example.com/@maya');
    const withLogo = qrSoftLayers('https://example.com/@maya', 7, true);
    expect(plain.hole).toBe(0);
    expect(withLogo.hole % 2).toBe(1);
    expect(withLogo.hole).toBeGreaterThanOrEqual(5);
    // Level H needs more modules for the same text.
    expect(withLogo.n).toBeGreaterThanOrEqual(plain.n);
  });

  it('puts two slices left and right, more from the top, and finds the slice under a point', () => {
    expect([sliceAngles(0, 2).mid, sliceAngles(1, 2).mid]).toEqual([270, 90]);
    expect([0, 1, 2, 3].map((i) => sliceAngles(i, 4).mid)).toEqual([0, 90, 180, 270]);
    expect(sliceAt(-50, 0, 2)).toBe(0); // left
    expect(sliceAt(50, 0, 2)).toBe(1); // right
    expect(sliceAt(0, -50, 4)).toBe(0); // top
    expect(sliceAt(50, 0, 4)).toBe(1);
    expect(sliceAt(0, 50, 4)).toBe(2);
    expect(sliceAt(-50, 0, 4)).toBe(3);
    expect(sliceAt(10, 10, 1)).toBe(0);
  });

  it('shortens long names and draws a square code', () => {
    expect(sliceLabel('My online store front')).toBe('My online s…');
    const q = qrPath('https://example.com/@maya');
    expect(q.n).toBeGreaterThanOrEqual(21);
    expect(q.d.startsWith('M0 0h7')).toBe(true); // the top-left finder pattern
  });
});

describe('soft QR', () => {
  it('draws the three eyes as rings and the rest as dots', async () => {
    const { qrSoftPath, qrPath } = await import('./linkQr');
    const soft = qrSoftPath('https://example.com/@maya');
    expect(soft.n).toBe(qrPath('https://example.com/@maya').n);
    // 3 eyes × 3 rounded rects, then one per remaining dark module
    expect(soft.d.match(/z/g)!.length).toBeGreaterThan(9);
    expect(soft.d.startsWith('M2.2 0')).toBe(true);
  });
});

describe('soft QR layers', () => {
  it('splits the dots into rings from the middle out, same picture as the flat path', async () => {
    const { qrSoftLayers, qrSoftPath } = await import('./linkQr');
    const l = qrSoftLayers('https://example.com/@maya');
    expect(l.rings).toHaveLength(7);
    expect(l.rings.every((r) => r.length > 0)).toBe(true);
    expect(l.eyes + l.rings.join('')).toBe(qrSoftPath('https://example.com/@maya').d);
  });
});

describe('qrShape', () => {
  const poly = { shape: 'polygon' as const };

  it('keeps the shape field and drops junk', () => {
    expect(cleanQrLook({ shape: 'polygon' })).toEqual({ shape: 'polygon' });
    expect(cleanQrLook({ shape: 'star' })).toBeUndefined();
  });

  it('is the ring for the wheel, and for up to three links', () => {
    expect(qrShape(4, undefined, 150, 98, 148).polygon).toBe(false);
    expect(qrShape(1, poly, 150, 98, 148).polygon).toBe(false);
    expect(qrShape(2, poly, 150, 98, 148).polygon).toBe(false);
    expect(qrShape(3, poly, 150, 98, 148).polygon).toBe(false);
    expect(qrShape(4, undefined, 150, 98, 148).vb).toEqual([0, 0, 300, 300]);
    expect(qrShape(4, undefined, 150, 98, 148).disc).toBeNull();
    expect(qrShape(4, undefined, 150, 98, 148).qr).toEqual([0, 0]);
  });

  it('gives 4 to 6 links a corner each: odd counts point up, even ones sit flat', () => {
    for (let n = 4; n <= 6; n++) {
      const s = qrShape(n, poly, 150, 98, 148);
      expect(s.polygon).toBe(true);
      expect(s.path(0)).toMatch(/^M.*Q.*Q.*Z$/);
      // The middle is the same shape, and holds the whole code (118 wide).
      expect(s.disc).toMatch(/^M.*Z$/);
      for (const [x, y] of [[-59, -59], [59, -59], [59, 59], [-59, 59]]) expect(s.inside(x + s.qr[0], y + s.qr[1])).toBe(true);
      expect(s.inside(0, -s.reach + 5)).toBe(false);
      // Every corner's own direction lands on its own slice.
      for (let i = 0; i < n; i++) {
        const rad = (s.angles(i).mid * Math.PI) / 180;
        expect(s.at(Math.sin(rad), -Math.cos(rad))).toBe(i);
      }

    }
    expect(qrShape(5, poly, 150, 98, 148).angles(0).mid).toBe(0);
    expect(qrShape(4, poly, 150, 98, 148).angles(0).mid).toBe(45);
    // A pentagon holds the code a little low, where it is wide; even shapes keep it centred.
    expect(qrShape(5, poly, 150, 98, 148).qr[1]).toBeGreaterThan(0);
    expect(qrShape(4, poly, 150, 98, 148).qr).toEqual([0, 0]);
    const [, , w, h] = qrShape(4, poly, 150, 98, 148).vb;
    expect(Math.abs(w - h)).toBeLessThan(0.01);
  });
});
