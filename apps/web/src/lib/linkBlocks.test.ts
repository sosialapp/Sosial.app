import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BANNER_SLIDES_MAX, BLOCK_KINDS, BLOCKS, blockSpot, blockSummary, blockTab, cleanBlockData, cleanMapGo, clickTarget, countdownText, inkOn, mapGoLook, slideRepeats, type LinkBlockKind } from './linkBlocks';
import { cleanBlock } from './linkPageClient';
import type { LinkBlock } from './linkPage';

const migration = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8');

const block = (kind: LinkBlockKind, o: Partial<LinkBlock> = {}): LinkBlock => ({
  id: 'b', page_id: 'p', position: 0, kind, title: '', subtitle: '', url: null, price: '', media_id: null, media2_id: null,
  data: BLOCKS[kind].empty(), visible: true, ...o,
});

describe('block registry', () => {
  it('has the same kinds as the database', () => {
    const sql = migration('20261207180000_p209_link_countdown.sql');
    const db = [.../kind in \((.*?)\)/s.exec(sql)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
    expect([...BLOCK_KINDS].sort()).toEqual(db);
    expect(Object.keys(BLOCKS).sort()).toEqual([...BLOCK_KINDS].sort());
  });

  it('gives every kind a label, a zone and data that survives its own cleaner', () => {
    for (const kind of BLOCK_KINDS) {
      const def = BLOCKS[kind];
      expect(def.label, kind).toBeTruthy();
      expect(['icons', 'body']).toContain(def.zone);
      // Fresh empty data is already clean, except rows the user hasn't filled in yet.
      const cleaned = cleanBlockData(kind, def.empty());
      expect(Object.keys(cleaned).sort(), kind).toEqual(Object.keys(def.empty()).sort());
      // A cleaner never returns another kind's fields.
      expect(cleanBlockData(kind, { faq: [{ q: 'q', a: 'a' }], links: [{ title: 't', url: 'https://x.example' }], front: 'image', back: 'image' })).toEqual(
        kind === 'faq' ? { faq: [{ q: 'q', a: 'a' }] } : kind === 'dropdown' ? { links: [{ title: 't', url: 'https://x.example/' }] } : kind === 'flip' ? { front: 'image', back: 'image' } : kind === 'banner' ? { look: 'text' } : kind === 'video' ? { aspect: '16:9' } : kind === 'collection' ? { items: [], shop: 'grid' } : kind === 'form' ? { fields: [] } : kind === 'map' ? { place: '', zoom: 15, shape: '16:9' } : kind === 'countdown' ? { timer: 'cards' } : {},
      );
    }
  });

  it('a new, untouched block of each kind is refused with that kind’s own message', () => {
    const msgs = Object.fromEntries(BLOCK_KINDS.map((kind) => {
      const r = cleanBlock({ kind, title: '', data: BLOCKS[kind].empty() });
      return [kind, 'error' in r ? r.error : 'saved'];
    }));
    expect(msgs).toEqual({
      link: 'Add a link that starts with https://',
      product: 'Give the button a title.',
      embed: 'Add a link that starts with https://',
      social: 'Add a profile link or an email.',
      header: 'Give the header some text.',
      faq: 'Add at least one question with its answer.',
      dropdown: 'Give the button a title.',
      flip: 'Add the front of the card: a picture or some text.',
      banner: 'Give the banner some words.',
      video: 'Pick a video from your media.',
      collection: 'Add at least one item with its name and link.',
      image: 'Pick a photo from your device.',
      // A new form starts with name and email questions, so it's ready as it is.
      form: 'saved',
      map: 'Type an address or a place name.',
      // A new countdown starts a week ahead, so it's ready too.
      countdown: 'saved',
    });
  });

  it('only kinds that take a web address keep one', () => {
    for (const kind of BLOCK_KINDS) {
      const r = cleanBlock({
        kind, title: 'T', subtitle: 'S', url: 'https://x.example', media_id: kind === 'video' || kind === 'image' ? '14141414-1414-4414-8414-141414141414' : null,
        data: kind === 'faq' ? { faq: [{ q: 'q', a: 'a' }] } : kind === 'dropdown' ? { links: [{ title: 'A', url: 'a.example' }] } : kind === 'collection' ? { items: [{ title: 'A', price: '', url: 'a.example' }] } : kind === 'form' ? { fields: [{ id: 'abcd', type: 'short', label: 'Name' }] } : kind === 'map' ? { place: 'Kuala Lumpur' } : kind === 'countdown' ? { ends: new Date(Date.now() + 864e5).toISOString() } : { front: 'text', back: 'text' },
      });
      expect('row' in r, kind).toBe(true);
      if ('row' in r) expect(r.row.url, kind).toBe(BLOCKS[kind].url ? 'https://x.example/' : null);
    }
  });

  it('summarises the kinds that hold items, and only those', () => {
    expect(blockSummary(block('faq', { data: { faq: [{ q: 'a', a: 'b' }, { q: 'c', a: 'd' }] } }))).toBe('2 questions');
    expect(blockSummary(block('dropdown', { data: { links: [{ title: 'a', url: 'https://a.example' }] } }))).toBe('1 link');
    expect(blockSummary(block('flip', { data: { front: 'text', back: 'image' } }))).toBe('Text → picture');
    expect(blockSummary(block('banner', { data: { look: 'image', ends: '2030-01-01T00:00:00.000Z', pin: 'top' } }))).toBe('Picture · countdown · pinned to the top');
    expect(blockSummary(block('video', { data: { aspect: '9:16', loop: true } }))).toBe('Tall · silent loop');
    for (const kind of ['link', 'product', 'embed', 'social', 'header', 'image'] as const) expect(blockSummary(block(kind)), kind).toBe('');
  });

  it('shows click counts only for blocks visitors click through', () => {
    expect(BLOCK_KINDS.filter((k) => BLOCKS[k].clicks).sort()).toEqual(['banner', 'collection', 'countdown', 'dropdown', 'embed', 'image', 'link', 'product', 'social']);
    expect(BLOCK_KINDS.filter((k) => BLOCKS[k].zone === 'icons')).toEqual(['social']);
  });

  it('sorts blocks into Links and Shop, with its own choice winning', () => {
    expect(blockTab(block('product'))).toBe('shop');
    expect(blockTab(block('link'))).toBe('links');
    // A collection with a price is shop content; a links collection is not.
    expect(blockTab(block('collection', { data: { items: [{ title: 'Shirt', price: 'RM49', url: 'https://x.example' }], shop: 'grid' } }))).toBe('shop');
    expect(blockTab(block('collection', { data: { items: [{ title: 'Blog', price: '', url: 'https://x.example' }], shop: 'list' } }))).toBe('links');
    // Its own choice beats the auto rule either way.
    expect(blockTab(block('product', { layout: { tab: 'links' } }))).toBe('links');
    expect(blockTab(block('link', { layout: { tab: 'shop' } }))).toBe('shop');
  });

  it('cleans banners: a known look, short button words, a sensible countdown, and no old paid label', () => {
    expect(cleanBlockData('banner', { look: 'image', cta: '  Shop now  ', ends: '2028-06-01T10:00:00+08:00', tag: 'sponsored', pin: 'top', junk: 1 })).toEqual({
      look: 'image', cta: 'Shop now', ends: '2028-06-01T02:00:00.000Z', pin: 'top',
    });
    expect(cleanBlockData('banner', { look: 'video', cta: 'x'.repeat(80), ends: 'soon', tag: 'paid', pin: 'bottom' })).toEqual({ look: 'text', cta: 'x'.repeat(30) });
    // Too far ahead or long ago: no countdown.
    expect(cleanBlockData('banner', { ends: '2999-01-01T00:00:00Z' }).ends).toBeUndefined();
    expect(cleanBlockData('banner', { ends: '1999-01-01T00:00:00Z' }).ends).toBeUndefined();
  });

  it('lets a colour strip slide, never a picture', () => {
    expect(cleanBlockData('banner', { look: 'text', slide: true, pin: 'top' })).toEqual({ look: 'text', slide: true, pin: 'top' });
    expect(cleanBlockData('banner', { look: 'image', slide: true })).toEqual({ look: 'image' });
    expect(cleanBlockData('banner', { look: 'text', slide: 'yes' })).toEqual({ look: 'text' });
    expect(blockSummary(block('banner', { data: { look: 'text', slide: true, pin: 'top' } }))).toBe('Sliding text · pinned to the top');
    // Short words repeat to fill the strip; long ones don't need to.
    expect(slideRepeats(4)).toBe(8);
    expect(slideRepeats(25)).toBe(3);
    expect(slideRepeats(200)).toBe(1);
  });

  it('puts a countdown where it was placed: top, top banner, below the header, links or bottom', () => {
    for (const spot of ['top', 'banner', 'below', 'bottom'] as const) {
      expect(cleanBlockData('countdown', { timer: 'cards', spot }).spot).toBe(spot);
      expect(blockSpot(block('countdown', { data: { spot } }))).toBe(spot);
    }
    // In the links is the default and isn't stored; anything else falls back to it.
    expect(cleanBlockData('countdown', { timer: 'cards', spot: 'links' }).spot).toBeUndefined();
    expect(cleanBlockData('countdown', { timer: 'cards', spot: 'sideways' }).spot).toBeUndefined();
    expect(blockSpot(block('countdown', {}))).toBe('links');
    // Pinned banners sit in the top banners; other blocks can't take a spot.
    expect(blockSpot(block('banner', { data: { pin: 'top' } }))).toBe('banner');
    expect(blockSpot(block('link', { data: { spot: 'top' } }))).toBe('links');
    expect(blockSummary(block('countdown', { data: { timer: 'flip', spot: 'bottom' } }))).toBe('Flip clock · bottom of page');
  });

  it('counts down with days only when there are some, never below zero', () => {
    expect(countdownText(((2 * 24 + 4) * 3600 + 10 * 60 + 5) * 1000)).toBe('2d 04h 10m 05s');
    expect(countdownText(59 * 1000)).toBe('00h 00m 59s');
    expect(countdownText(-5000)).toBe('00h 00m 00s');
  });

  it('a banner needs its words or its picture, and its link is optional but real', () => {
    const pic = '12121212-1212-4212-8212-121212121212';
    expect(cleanBlock({ kind: 'banner', title: '', media_id: pic, data: { look: 'image' } })).toMatchObject({ row: { media_id: pic, url: null } });
    expect(cleanBlock({ kind: 'banner', title: 'Sale', data: { look: 'image' } })).toEqual({ error: 'Pick the banner’s picture.' });
    // A colour strip keeps no picture.
    expect(cleanBlock({ kind: 'banner', title: 'Sale', media_id: pic, data: { look: 'text' } })).toMatchObject({ row: { media_id: null } });
    expect(cleanBlock({ kind: 'banner', title: 'Sale', url: 'shop.example', data: {} })).toMatchObject({ row: { url: 'https://shop.example/' } });
    expect(cleanBlock({ kind: 'banner', title: 'Sale', url: 'javascript:alert(1)', data: {} })).toEqual({ error: 'Add a link that starts with https://, or leave it empty.' });
  });

  it('a sliding banner keeps its pictures, each with its own words and tracked link', () => {
    const a = '12121212-1212-4212-8212-121212121212';
    const b = '13131313-1313-4313-8313-131313131313';
    const slides = [{ media_id: a, title: ' Sale ', url: 'shop.example', junk: 1 }, { media_id: 'nope', title: 'No picture' }, { media_id: b }];
    const data = { look: 'slides' as const, slides: [{ media_id: a, title: 'Sale', url: 'https://shop.example/' }, { media_id: b }], auto: true as const, pin: 'top' as const };
    expect(cleanBlockData('banner', { look: 'slides', slides, auto: true, pin: 'top', ends: '2028-06-01T10:00:00Z', slide: true })).toEqual(data);
    expect(cleanBlockData('banner', { look: 'slides', slides: Array.from({ length: 30 }, () => ({ media_id: a })) }).slides).toHaveLength(BANNER_SLIDES_MAX);
    // Its words, link and picture live on the slides, not the block.
    expect(cleanBlock({ kind: 'banner', title: 'Old', url: 'https://old.example', media_id: a, data })).toMatchObject({ row: { title: '', url: null, media_id: null, data } });
    expect(cleanBlock({ kind: 'banner', title: 'Old', data: { look: 'slides', slides: [] } })).toEqual({ error: 'Add at least one picture to slide.' });
    expect(cleanBlock({ kind: 'banner', title: '', data: { look: 'slides', slides: [{ media_id: a }, { media_id: b, url: 'javascript:alert(1)' }] } })).toEqual({ error: 'Slide 2: add a link that starts with https://, or leave it empty.' });
    // A click names its slide; a slide without a link goes nowhere.
    const saved = block('banner', { url: 'https://old.example', data });
    expect(clickTarget(saved, 0)).toBe('https://shop.example/');
    expect(clickTarget(saved, 1)).toBeUndefined();
    expect(clickTarget(saved)).toBeUndefined();
    expect(blockSummary(saved)).toBe('2 slides · pinned to the top');
    // A picture or a strip keeps no slides.
    expect(cleanBlockData('banner', { look: 'image', slides, auto: true })).toEqual({ look: 'image' });
  });

  it('keeps a video clip’s shape and loop, and needs the clip', () => {
    expect(cleanBlockData('video', { aspect: '4:5', loop: true, look: 'image' })).toEqual({ aspect: '4:5', loop: true });
    expect(cleanBlockData('video', { aspect: '21:9', loop: 'yes' })).toEqual({ aspect: '16:9' });
    const clip = '13131313-1313-4313-8313-131313131313';
    expect(cleanBlock({ kind: 'video', title: ' My trip ', media_id: clip, url: 'https://x.example', data: { aspect: '9:16' } })).toMatchObject({ row: { title: 'My trip', media_id: clip, url: null } });
  });

  it('keeps a photo’s caption and optional link, and needs the picture', () => {
    const pic = '16161616-1616-4616-8616-161616161616';
    expect(cleanBlock({ kind: 'image', title: '  Our studio  ', media_id: pic, url: 'shop.example/studio', data: {} })).toMatchObject({
      row: { title: 'Our studio', media_id: pic, url: 'https://shop.example/studio' },
    });
    // A photo with no link is fine, but one with no picture is not.
    expect(cleanBlock({ kind: 'image', title: 'Our studio', media_id: pic, url: '' })).toMatchObject({ row: { url: null } });
    expect(cleanBlock({ kind: 'image', title: 'Our studio', media_id: null })).toEqual({ error: 'Pick a photo from your device.' });
    // Its intrinsic size is kept for a stable layout, and bad numbers go.
    expect(cleanBlockData('image', { media_width: 1200, media_height: 800, junk: 1 })).toEqual({ media_width: 1200, media_height: 800 });
    expect(cleanBlockData('image', { media_width: 0, media_height: 800 })).toEqual({});
  });

  it('cleans a product collection: named products with web links, photos by id', () => {
    const pic = '15151515-1515-4515-8515-151515151515';
    expect(cleanBlockData('collection', {
      shop: 'row', buy: '  Get it  ',
      items: [
        { title: ' Shirt ', price: 'RM49', was: 'RM69', url: 'shop.example/shirt', media_id: pic, sold: true, junk: 1 },
        { title: 'No link', price: 'RM1', url: '' },
        { title: 'Bad link', url: 'javascript:alert(1)' },
        { title: 'Scarf', url: 'https://shop.example/scarf', media_id: 'https://evil.example/x.png', sold: 'yes' },
      ],
    })).toEqual({
      shop: 'row', buy: 'Get it',
      items: [
        { title: 'Shirt', price: 'RM49', was: 'RM69', url: 'https://shop.example/shirt', media_id: pic, sold: true },
        { title: 'Scarf', price: '', url: 'https://shop.example/scarf' },
      ],
    });
    expect(cleanBlockData('collection', { shop: 'carousel' })).toEqual({ items: [], shop: 'grid' });
    expect(blockSummary(block('collection', { data: { items: [{ title: 'a', price: '', url: 'https://a.example' }], shop: 'row' } }))).toBe('1 item · carousel');
  });

  it('sends a click to the right place: an item by its index, or the block’s link', () => {
    const shop = { kind: 'collection' as const, url: null, data: { items: [{ title: 'A', price: '', url: 'https://a.example/' }] } };
    expect(clickTarget(shop, 0)).toBe('https://a.example/');
    expect(clickTarget(shop, 1)).toBeUndefined();
    expect(clickTarget(shop)).toBeUndefined();
    expect(clickTarget({ kind: 'dropdown', url: null, data: { links: [{ title: 'B', url: 'https://b.example/' }] } }, 0)).toBe('https://b.example/');
    expect(clickTarget({ kind: 'link', url: 'https://c.example/', data: {} })).toBe('https://c.example/');
  });
});

describe('shop prices', async () => {
  const { priceNumber, salePct } = await import('./linkBlocks');
  it('reads prices as written', () => {
    expect(priceNumber('RM49.90')).toBe(49.9);
    expect(priceNumber('1.299,00 €')).toBe(1299);
    expect(priceNumber('$1,299')).toBe(1299);
    expect(priceNumber('RM49')).toBe(49);
    expect(priceNumber('Free')).toBeNull();
  });
  it('works out the sale', () => {
    expect(salePct('RM39', 'RM49')).toBe(20);
    expect(salePct('RM49', 'RM39')).toBeNull();
    expect(salePct('RM49', '')).toBeNull();
  });
});

describe('map Directions button (p234)', () => {
  it('keeps words, a hex colour and 20-95% opacity, nothing else', () => {
    expect(cleanMapGo({ goText: '  Get   here  ', goColor: '#ff5c5c', goAlpha: 62 })).toEqual({ goText: 'Get here', goColor: '#FF5C5C', goAlpha: 60 });
    expect(cleanMapGo({ goText: 'x'.repeat(40), goColor: 'red', goAlpha: 100 })).toEqual({ goText: 'x'.repeat(24) });
    expect(cleanMapGo({ goAlpha: 5 })).toEqual({});
    expect(cleanMapGo(null)).toEqual({});
  });
  it('stores the button settings only while the button shows', () => {
    const on = cleanBlockData('map', { place: 'KL', directions: true, goText: 'Find us', goColor: '#111111', goAlpha: 70 });
    expect(on).toMatchObject({ directions: true, goText: 'Find us', goColor: '#111111', goAlpha: 70 });
    const off = cleanBlockData('map', { place: 'KL', goText: 'Find us', goColor: '#111111' });
    expect(off.goText).toBeUndefined();
    expect(off.goColor).toBeUndefined();
  });
  it('picks readable words on its colour, and falls back to the page accent', () => {
    expect(inkOn('#111111')).toBe('#FFFFFF');
    expect(inkOn('#FFE45E')).toBe('#111111');
    expect(mapGoLook({})).toEqual({ text: null, color: null, ink: null, alpha: 100 });
    expect(mapGoLook({ goColor: '#4D7CFE', goAlpha: 40 })).toEqual({ text: null, color: '#4D7CFE', ink: '#111111', alpha: 40 });
  });
});
