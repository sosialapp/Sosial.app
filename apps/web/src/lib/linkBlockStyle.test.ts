import { describe, expect, it } from 'vitest';
import { cleanBlockStyle, LUCIDE_ICONS, resolveIcon } from './linkBlockStyle';
import { overrideVars } from './linkDesign';
import { cleanBlock } from './linkPageClient';
import { readDoc } from './linkPageDoc';
import { cleanAppearance, resolveLook } from './linkPage';

const PIC = '77777777-7777-4777-8777-777777777777';

describe('a block’s own style', () => {
  it('keeps only known icons, alignments, materials and colours', () => {
    expect(cleanBlockStyle({ icon: { kind: 'lucide', name: 'Heart', side: 'right', size: 'lg' }, align: 'left', material: 'clay', color: '#112233', text: '#FFFFFF' }))
      .toEqual({ icon: { kind: 'lucide', name: 'Heart', side: 'right', size: 'lg' }, align: 'left', material: 'clay', color: '#112233', text: '#FFFFFF' });
    expect(cleanBlockStyle({ icon: { kind: 'lucide', name: 'Skull' }, align: 'justify', material: 'hologram', color: 'red', junk: 1 })).toEqual({});
    expect(cleanBlockStyle({ icon: { kind: 'image', media_id: 'nope' } })).toEqual({});
    expect(cleanBlockStyle({ icon: { kind: 'image', media_id: PIC, side: 'up' } })).toEqual({ icon: { kind: 'image', media_id: PIC } });
    expect(cleanBlockStyle({ icon: { kind: 'brand', name: 'myspace' } })).toEqual({});
    expect(cleanBlockStyle({ icon: { kind: 'brand', name: 'whatsapp' } })).toEqual({ icon: { kind: 'brand', name: 'whatsapp' } });
    expect(cleanBlockStyle({ brand: true })).toEqual({ brand: 'brand' });
    expect(cleanBlockStyle({ brand: 'white' })).toEqual({ brand: 'white' });
    expect(cleanBlockStyle({ brand: 'rainbow' })).toEqual({});
    expect(LUCIDE_ICONS.length).toBeGreaterThan(60);
  });

  it('resolves Auto to the link’s brand, or nothing for an unknown site', () => {
    expect(resolveIcon({ icon: { kind: 'auto' } }, 'https://instagram.com/batik')).toEqual({ kind: 'brand', name: 'instagram', side: 'left', size: 'md' });
    expect(cleanBlockStyle({ icon: { kind: 'auto', size: 'fill' } }).icon).toEqual({ kind: 'auto', size: 'fill' });
    expect(cleanBlockStyle({ icon: { kind: 'auto', size: 'xl' } }).icon).toEqual({ kind: 'auto', size: 'xl' });
    expect(cleanBlockStyle({ icon: { kind: 'auto', size: 'huge' } }).icon).toEqual({ kind: 'auto' });
    expect(resolveIcon({ icon: { kind: 'auto', side: 'right' } }, 'https://www.tiktok.com/@batik')?.side).toBe('right');
    expect(resolveIcon({ icon: { kind: 'auto' } }, 'https://shop.batik.example')).toBeNull();
    expect(resolveIcon({}, 'https://instagram.com/batik')).toBeNull();
  });

  it('only buttons, players and dropdowns keep a style', () => {
    const style = { icon: { kind: 'lucide', name: 'Star' }, align: 'right' } as const;
    const link = cleanBlock({ kind: 'link', title: 'Shop', url: 'shop.example', style });
    expect('row' in link && link.row.style).toEqual(style);
    const header = cleanBlock({ kind: 'header', title: 'More', style });
    expect('row' in header && header.row.style).toEqual({});
    // Social icons keep only the logo tone (and their motion).
    const social = cleanBlock({ kind: 'social', title: 'IG', url: 'instagram.com/batik', style: { brand: 'black' } });
    expect('row' in social && social.row.style).toEqual({ brand: 'black' });
  });

  it('an FAQ keeps its text alignment, card look and motion, never an icon', () => {
    const faq = { kind: 'faq' as const, title: 'Questions', data: { faq: [{ q: 'Ship abroad?', a: 'Yes.' }] } };
    const centred = cleanBlock({ ...faq, style: { align: 'center', icon: { kind: 'lucide', name: 'Star' }, material: 'clay', color: '#FFE14D', text: 'red', opacity: 62.4, brand: 'black', enter: 'rise', corners: 'semi' } as never });
    expect('row' in centred && centred.row.style).toEqual({ align: 'center', material: 'clay', color: '#FFE14D', opacity: 62, enter: 'rise', corners: 'semi' });
    const odd2 = cleanBlock({ ...faq, style: { corners: 'pill' } as never });
    expect('row' in odd2 && odd2.row.style).toEqual({});
    const odd = cleanBlock({ ...faq, style: { align: 'justify' } as never });
    expect('row' in odd && odd.row.style).toEqual({});
  });

  it('gives one button its own look as the page’s variables, set on that button', () => {
    const base = { material: 'fill' as const, color: '#FFFFFF', text: '#111111', radius: 14 };
    const v = overrideVars('btn', base, { material: 'hard', color: '#FFE14D' }, {});
    expect(v).toMatchObject({ '--lp-btn-bg': '#FFE14D', '--lp-btn-fg': '#111111', '--lp-btn-shadow': '4px 4px 0 #111111', '--lp-btn-border': '2px solid #111111' });
    // A hand-drawn one brings its corners; a dropdown sets the card variables.
    expect(overrideVars('btn', base, { material: 'sketch' }, {})['--lp-btn-r']).toContain('255px');
    expect(Object.keys(overrideVars('card', base, { color: '#000000' }, {})).every((k) => k.startsWith('--lp-card-'))).toBe(true);
  });
});

describe('card colours', () => {
  it('cards can have their own colours; unset they follow the buttons', () => {
    const own = resolveLook('light', { button: { color: '#111111', text: '#FFFFFF' }, card: { color: '#FFFFFF', text: '#111111' } });
    expect(own.tokens.card).toMatchObject({ color: '#FFFFFF', text: '#111111' });
    expect(own.tokens.button).toMatchObject({ color: '#111111', text: '#FFFFFF' });
    const follow = resolveLook('light', { button: { color: '#111111', text: '#FFFFFF' } });
    expect(follow.tokens.card).toMatchObject({ color: '#111111', text: '#FFFFFF' });
    expect(cleanAppearance({ card: { color: 'blue', text: '#000000', style: 'clay' } })).toEqual({ card: { text: '#000000', style: 'clay' } });
  });
});

describe('page document v3', () => {
  const block = { id: '44444444-4444-4444-8444-444444444444', position: 0, kind: 'link', title: 'Shop', subtitle: '', url: 'https://shop.example', price: '', media_id: null, media2_id: null, data: {}, visible: true };
  const page = { title: 'T', bio: '', avatar_media_id: null, theme: 'light', appearance: {}, show_latest_posts: false };
  it('reads v3 styles and upgrades v1 and v2 to no style', () => {
    const v3 = readDoc({ v: 3, page: { ...page, layout: {} }, blocks: [{ ...block, layout: {}, style: { icon: { kind: 'auto' }, align: 'left', junk: 1 } }] }, 'p', 3)!;
    expect(v3.docVersion).toBe(3);
    expect(v3.blocks[0].style).toEqual({ icon: { kind: 'auto' }, align: 'left' });
    const v2 = readDoc({ v: 2, page: { ...page, layout: {} }, blocks: [{ ...block, layout: { w: 1 } }] }, 'p', 2)!;
    expect(v2.blocks[0]).toMatchObject({ layout: { w: 1 }, style: {} });
    const v1 = readDoc({ v: 1, page, blocks: [block] }, 'p', 1)!;
    expect(v1.blocks[0]).toMatchObject({ layout: {}, style: {} });
  });
});
