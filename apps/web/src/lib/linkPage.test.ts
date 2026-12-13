import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BG_ALIVE, bgCss, cleanBlockData, ctr, detectLink, embedFor, moveTo, handleProblem, LINK_PAGE_LIMITS, linkWriteError, normalizeHandle, normalizeUrl, RESERVED_HANDLES, socialOf,
} from './linkPage';
import { cleanBlock, moved } from './linkPageClient';
import { PLANS } from './billing/plans';
import { checkValues, functionSql } from './testSchema';

const limitsSql = readFileSync(
  fileURLToPath(new URL('../../../../supabase/migrations/20261211140000_p224_link_limits.sql', import.meta.url)),
  'utf8',
);

describe('link pages', () => {
  it('plan limits and reserved names mirror the database', () => {
    const block = /link_pages = case plan(.*?)end/s.exec(limitsSql)?.[1] ?? '';
    const caps = Object.fromEntries([...block.matchAll(/when '(\w+)' then (\d+)/g)].map((m) => [m[1], Number(m[2])]));
    for (const plan of Object.keys(PLANS) as (keyof typeof PLANS)[]) expect(LINK_PAGE_LIMITS[plan], plan).toBe(caps[plan] ?? null);
    const reserved = /handle = any \(array\[(.*?)\]\)/s.exec(functionSql('link_page_check'))?.[1] ?? '';
    const dbList = [...reserved.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort();
    expect(dbList).toEqual([...RESERVED_HANDLES].sort());
    // The migration carries the same Ultimate-only rule the editor shows.
    expect(limitsSql).toContain("char_length(new.handle) = 3");
    expect(limitsSql).toContain("handle_ultimate");
  });

  it('checks handles', () => {
    expect(handleProblem('batik.co')).toBeNull();
    expect(handleProblem('@Batik_Co')).toBeNull();
    expect(handleProblem('ab')).toMatch(/at least 3/);
    expect(handleProblem('a'.repeat(31))).toMatch(/30/);
    expect(handleProblem('.batik')).toMatch(/Start with/);
    expect(handleProblem('bad name')).toMatch(/letters/);
    expect(handleProblem('admin')).toMatch(/reserved/);
    expect(handleProblem('abc', 'solo')).toMatch(/Ultimate/);
    expect(handleProblem('999', 'free')).toMatch(/Ultimate/);
    expect(handleProblem('abc', 'ultimate')).toBeNull();
    expect(handleProblem('abcd', 'free')).toBeNull();
    expect(normalizeHandle(' @Batik Co ')).toBe('batikco');
  });

  it('cleans links', () => {
    expect(normalizeUrl('batik.example/shop')).toBe('https://batik.example/shop');
    expect(normalizeUrl('http://x.com')).toBe('http://x.com/');
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('mailto:a@b.co')).toBeNull();
    expect(normalizeUrl('localhost')).toBeNull();
    expect(normalizeUrl('  ')).toBeNull();
  });

  it('turns music and video links into players', () => {
    expect(embedFor('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toEqual({ provider: 'spotify', src: 'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC', height: 152 });
    expect(embedFor('https://open.spotify.com/intl-de/album/1ATL5GLyefJaxhQzSPVrLX?si=x')?.height).toBe(352);
    // TikTok and Instagram posts play on the page, tall; their profiles don't.
    expect(embedFor('https://www.tiktok.com/@batik.co/video/7312345678901234567?is_from_webapp=1')).toEqual({ provider: 'tiktok', src: 'https://www.tiktok.com/player/v1/7312345678901234567', height: 0, aspect: '9 / 16' });
    expect(embedFor('https://www.tiktok.com/@batik.co')).toBeNull();
    expect(embedFor('https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=x')).toEqual({ provider: 'instagram', src: 'https://www.instagram.com/reel/C1a2B3c4D5e/embed', height: 0, aspect: '4 / 6' });
    expect(embedFor('https://instagram.com/p/C1a2B3c4D5e')?.src).toBe('https://www.instagram.com/p/C1a2B3c4D5e/embed');
    expect(embedFor('https://instagram.com/batikco')).toBeNull();
    expect(embedFor('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(embedFor('https://youtu.be/dQw4w9WgXcQ')?.provider).toBe('youtube');
    expect(embedFor('https://youtube.com/shorts/abcDEF12345')?.src).toContain('abcDEF12345');
    expect(embedFor('https://soundcloud.com/artist/track')?.src).toContain(encodeURIComponent('https://soundcloud.com/artist/track'));
    expect(embedFor('https://music.apple.com/us/album/x/123?i=456')?.src).toBe('https://embed.music.apple.com/us/album/x/123?i=456');
    expect(embedFor('https://vimeo.com/123456789')?.src).toBe('https://player.vimeo.com/video/123456789');
    expect(embedFor('https://example.com/song')).toBeNull();
    expect(embedFor('https://www.youtube.com/watch?v=<script>')).toBeNull();
    expect(embedFor('not a url')).toBeNull();
  });

  it('recognises social profiles', () => {
    expect(socialOf('https://www.instagram.com/batik')).toBe('instagram');
    expect(socialOf('https://x.com/batik')).toBe('x');
    expect(socialOf('https://wa.me/60123456789')).toBe('whatsapp');
    expect(socialOf('mailto:hi@example.com')).toBe('email');
    expect(socialOf('https://example.com')).toBeNull();
  });

  it('recognises the wider set of networks, subdomains included', () => {
    expect(socialOf('https://www.twitch.tv/batik')).toBe('twitch');
    expect(socialOf('https://snapchat.com/add/batik')).toBe('snapchat');
    expect(socialOf('https://kick.com/batik')).toBe('kick');
    expect(socialOf('https://batik.substack.com')).toBe('substack');
    expect(socialOf('https://m.blog.naver.com/batik')).toBe('naver');
    expect(socialOf('https://space.bilibili.com/123')).toBe('bilibili');
    expect(socialOf('https://weixin.qq.com/r/abc')).toBe('wechat');
    expect(socialOf('https://qm.qq.com/q/abc')).toBe('qq');
    expect(socialOf('https://xhslink.com/abc')).toBe('rednote');
    expect(socialOf('https://open.kakao.com/o/abc')).toBe('kakaotalk');
    expect(socialOf('https://lin.ee/abc')).toBe('line');
    // A track still plays as a player; the artist page becomes an icon.
    expect(detectLink('https://soundcloud.com/batik/song')?.kind).toBe('embed');
    expect(detectLink('https://www.twitch.tv/batik')).toMatchObject({ kind: 'social', title: 'Twitch' });
    // Look-alike hosts are not the network.
    expect(socialOf('https://notsubstack.com/x')).toBeNull();
  });

  it('validates buttons before saving', () => {
    expect(cleanBlock({ kind: 'link', title: 'Shop', url: 'batik.example' })).toEqual({
      row: { kind: 'link', title: 'Shop', subtitle: '', url: 'https://batik.example/', price: '', media_id: null, media2_id: null, data: {}, layout: {}, style: {} },
    });
    expect('error' in cleanBlock({ kind: 'link', title: '', url: 'batik.example' })).toBe(true);
    expect('error' in cleanBlock({ kind: 'product', title: 'Shirt', url: 'javascript:x' })).toBe(true);
    expect(cleanBlock({ kind: 'header', title: 'Shop', url: 'ignored.com' })).toEqual({
      row: { kind: 'header', title: 'Shop', subtitle: '', url: null, price: '', media_id: null, media2_id: null, data: {}, layout: {}, style: {} },
    });
    expect('error' in cleanBlock({ kind: 'social', title: '', url: 'instagram.com/batik' })).toBe(false);
    // A social icon can point at an email instead of a profile.
    expect('error' in cleanBlock({ kind: 'social', title: '', url: '', data: { email: 'hi@example.com' } })).toBe(false);
    expect('error' in cleanBlock({ kind: 'social', title: '', url: '' })).toBe(true);
  });

  it('block kinds mirror the database check', () => {
    const kinds = checkValues('link_blocks_kind_check').sort();
    expect(kinds).toEqual(['banner', 'collection', 'dropdown', 'embed', 'faq', 'flip', 'header', 'image', 'link', 'product', 'social', 'video']);
  });

  it('cleans FAQ, dropdown and flip card data', () => {
    // Empty rows go; text is trimmed and capped.
    expect(cleanBlockData('faq', { faq: [{ q: ' Ship? ', a: ' Yes ' }, { q: 'No answer', a: '' }, { q: 'x'.repeat(300), a: 'y' }] })).toEqual({
      faq: [{ q: 'Ship?', a: 'Yes' }, { q: 'x'.repeat(200), a: 'y' }],
    });
    expect(cleanBlockData('faq', { faq: Array.from({ length: 30 }, () => ({ q: 'q', a: 'a' })) }).faq).toHaveLength(20);
    // Dropdown links: bare domains get https, non-web links are dropped, a missing title comes from the site.
    expect(cleanBlockData('dropdown', { links: [{ title: '', url: 'shop.batik.example' }, { title: 'Bad', url: 'javascript:alert(1)' }, { title: 'Blog', url: 'https://batik.example/blog' }] })).toEqual({
      links: [{ title: 'Batik', url: 'https://shop.batik.example/' }, { title: 'Blog', url: 'https://batik.example/blog' }],
    });
    expect(cleanBlockData('flip', { front: 'image', back: 'weird' })).toEqual({ front: 'image', back: 'text' });
    // Other kinds keep nothing.
    expect(cleanBlockData('link', { faq: [{ q: 'q', a: 'a' }] })).toEqual({});
    expect(cleanBlockData('faq', 'nonsense')).toEqual({ faq: [] });
  });

  it('validates the new blocks before saving', () => {
    expect(cleanBlock({ kind: 'faq', title: '', data: { faq: [{ q: '', a: '' }] } })).toEqual({ error: 'Add at least one question with its answer.' });
    expect('row' in cleanBlock({ kind: 'faq', title: '', data: { faq: [{ q: 'Ship?', a: 'Yes' }] } })).toBe(true);
    expect('error' in cleanBlock({ kind: 'dropdown', title: '', data: { links: [{ title: 'A', url: 'a.example' }] } })).toBe(true);
    expect('error' in cleanBlock({ kind: 'dropdown', title: 'Shop', data: { links: [{ title: 'A', url: 'nope' }] } })).toBe(true);
    const dd = cleanBlock({ kind: 'dropdown', title: 'Shop', url: 'ignored.example', data: { links: [{ title: 'A', url: 'a.example' }] } });
    expect('row' in dd && dd.row.url).toBe(null);
    const pic = '11111111-1111-4111-8111-111111111111';
    // Picture front needs a picture; text back needs text.
    expect('error' in cleanBlock({ kind: 'flip', title: '', data: { front: 'image', back: 'text' }, subtitle: 'Back' })).toBe(true);
    expect('error' in cleanBlock({ kind: 'flip', title: '', media_id: pic, data: { front: 'image', back: 'text' } })).toBe(true);
    // Each side keeps only what it shows.
    const flip = cleanBlock({ kind: 'flip', title: 'stale', subtitle: 'Back text', media_id: pic, media2_id: pic, data: { front: 'image', back: 'text' } });
    expect('row' in flip && { title: flip.row.title, subtitle: flip.row.subtitle, media_id: flip.row.media_id, media2_id: flip.row.media2_id }).toEqual({
      title: '', subtitle: 'Back text', media_id: pic, media2_id: null,
    });
    const both = cleanBlock({ kind: 'flip', title: 'Front', subtitle: 'Back', media_id: pic, data: { front: 'text', back: 'text' } });
    expect('row' in both && both.row.media_id).toBe(null);
  });

  it('reorders and reports', () => {
    expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moved(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(ctr(0, 0)).toBe('—');
    expect(ctr(200, 30)).toBe('15%');
    expect(linkWriteError('link_page_limit: your plan includes 1 link pages', 1)).toMatch(/1 link page\./);
    expect(linkWriteError('duplicate key value violates unique constraint "link_pages_handle_key"')).toMatch(/taken/);
    expect(linkWriteError('handle_reserved')).toMatch(/reserved/);
  });

  it("works out what a pasted link should be", () => {
    expect(detectLink("open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")).toEqual({ kind: "embed", url: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", title: "Spotify" });
    expect(detectLink("https://youtu.be/dQw4w9WgXcQ")?.kind).toBe("embed");
    expect(detectLink("instagram.com/batikco")).toEqual({ kind: "social", url: "https://instagram.com/batikco", title: "Instagram" });
    expect(detectLink("https://www.youtube.com/@batikco")?.kind).toBe("social");
    expect(detectLink("https://wa.me/60123456789")?.title).toBe("WhatsApp");
    expect(detectLink("shop.batik.example/new")).toEqual({ kind: "link", url: "https://shop.batik.example/new", title: "Batik" });
    expect(detectLink("www.batik.example")?.title).toBe("Batik");
    expect(detectLink("not a link")).toBeNull();
  });

  it("moves an item to a new place", () => {
    expect(moveTo(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveTo(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });
});

import { cleanAppearance, resolveLook, THEMES } from './linkPage';

describe('link page appearance', () => {
  it('uses the theme preset when there are no overrides', () => {
    const l = resolveLook('mono', {});
    expect(l.background).toBe(THEMES.mono.bg);
    expect(l.radius).toBe('0px');
    expect(l.btnShadow).toBe('4px 4px 0 #111111');
    expect(l.font).toBe('Space Grotesk');
    expect(l.fontHref).toContain('family=Space+Grotesk');
    expect(resolveLook('sky', {}).background).toContain('linear-gradient');
    expect(resolveLook('nope', {}).background).toBe(THEMES.light.bg);
    expect(resolveLook('light', {}).fontHref).toBeNull();
  });

  it('applies overrides on top', () => {
    const l = resolveLook('light', { bg: { kind: 'gradient', color: '#112233', color2: '#445566' }, button: { style: 'outline', shape: 'pill', color: '#FF0000' }, font: 'Poppins', text: '#ABCDEF' });
    expect(l.background).toBe('linear-gradient(180deg, #112233 0%, #445566 100%)');
    expect(l.btnBg).toBe('transparent');
    expect(l.btnBorder).toBe('2px solid #FF0000');
    expect(l.radius).toBe('999px');
    expect(l.font).toBe('Poppins');
    expect(l.fg).toBe('#ABCDEF');
    // A flat override turns a gradient theme flat.
    expect(resolveLook('sky', { bg: { kind: 'flat', color: '#000000' } }).background).toBe('#000000');
  });

  it('ignores bad values', () => {
    const l = resolveLook('light', { bg: { kind: 'flat', color: 'red;background:url(x)' }, button: { style: 'weird' as never, color: 'javascript:' }, font: 'Comic Sans' });
    expect(l.background).toBe(THEMES.light.bg);
    expect(l.font).toBe('Plus Jakarta Sans');
    expect(cleanAppearance({ bg: { kind: 'flat', color: 'red' }, button: { style: 'fill', color: '#12' }, font: 'Comic Sans', text: '#123456' })).toEqual({ button: { style: 'fill' }, text: '#123456' });
  });
});

describe('backgrounds', () => {
  it('draws patterns in CSS with both colours', () => {
    for (const kind of ['polka', 'stripe', 'zigzag'] as const) {
      const css = bgCss(kind, '#111111', '#EEEEEE');
      expect(css).toContain('#111111');
      expect(css).toContain('#EEEEEE');
    }
    expect(bgCss('waves', '#111111', '#EEEEEE')).toContain(encodeURIComponent('#EEEEEE'));
    expect(bgCss('flat', '#111111', '#EEEEEE')).toBe('#111111');
  });
  it('draws the grid wallpaper as graph paper in both colours', () => {
    const css = bgCss('grid', '#111111', '#EEEEEE');
    expect(css).toContain('#111111');
    expect(css).toContain('#EEEEEE');
    expect(css).toContain('120px 120px');
    expect(cleanAppearance({ bg: { kind: 'grid', color: '#101010', color2: '#FF00AA' } }).bg).toEqual({
      kind: 'grid', color: '#101010', color2: '#FF00AA',
    });
  });
  it('adds the live wallpapers, alive by default, with a still frame in both colours', () => {
    for (const kind of ['topo', 'pixel', 'tunnel'] as const) {
      expect(BG_ALIVE).toContain(kind);
      expect(resolveLook('light', { bg: { kind, color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(true);
      const css = bgCss(kind, '#101010', '#FF00AA');
      expect(css).toContain('#101010');
      expect(css).toMatch(/#FF00AA|%23FF00AA/i);
    }
  });
  it('draws the theme scenes in both colours', () => {
    for (const kind of ['meadow', 'cyber', 'quest'] as const) {
      const css = bgCss(kind, '#101010', '#FF00AA');
      expect(css).toContain('#101010');
      expect(css).toMatch(/#FF00AA|%23FF00AA/i);
      expect(cleanAppearance({ bg: { kind, color: '#101010', color2: '#FF00AA', motion: true } }).bg).toEqual({
        kind, color: '#101010', color2: '#FF00AA', motion: true,
      });
    }
  });
  it('draws the pixel parallax scenes and marks them alive', () => {
    for (const kind of ['deep_space', 'haunted_forest', 'neon_city', 'sakura', 'sunny_meadow'] as const) {
      expect(BG_ALIVE).toContain(kind);
      const css = bgCss(kind, '#101010', '#FF00AA');
      expect(css).toContain('/link-bg/');
      expect(css).toContain('composite.png');
      expect(resolveLook('light', { bg: { kind, color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(true);
    }
  });
  it('uses a theme pattern, and the user can swap it', () => {
    expect(resolveLook('dots', {}).bgKind).toBe('polka');
    const l = resolveLook('dots', { bg: { kind: 'stripe', color: '#000000', color2: '#FFFFFF' } });
    expect(l.bgKind).toBe('stripe');
    expect(l.background).toContain('repeating-linear-gradient');
  });
  it('keeps an image background only with a real media id', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    expect(resolveLook('light', { bg: { kind: 'image', color: '#000000', media_id: id } }).bgImageId).toBe(id);
    expect(resolveLook('light', { bg: { kind: 'image', color: '#000000', media_id: 'x);alert(1' } }).bgImageId).toBeNull();
    expect(cleanAppearance({ bg: { kind: 'image', color: '#000000', media_id: id, color2: '#FFFFFF' } })).toEqual({ bg: { kind: 'image', color: '#000000', media_id: id } });
    expect(cleanAppearance({ bg: { kind: 'weird' as never, color: '#000000' } })).toEqual({});
  });

  it('animates the living backgrounds by default and others only when asked', () => {
    expect(resolveLook('light', { bg: { kind: 'silk', color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(true);
    expect(resolveLook('light', { bg: { kind: 'silk', color: '#101010', color2: '#FF00AA', motion: false } }).bgMotion).toBe(false);
    // Waves roll by default now that they move; the other patterns stay still.
    expect(resolveLook('light', { bg: { kind: 'waves', color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(true);
    expect(resolveLook('light', { bg: { kind: 'stripe', color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(false);
    // The legacy Dots theme keeps its pattern, but it does not move unless asked.
    expect(resolveLook('dots', {}).bgMotion).toBe(false);
    expect(resolveLook('dots', { bg: { kind: 'stripe', color: '#101010', motion: true } }).bgMotion).toBe(true);
    // Nothing to move on a flat colour, so the flag is dropped.
    expect(resolveLook('light', { bg: { kind: 'flat', color: '#101010', motion: true } }).bgMotion).toBe(false);
    expect(cleanAppearance({ bg: { kind: 'flat', color: '#101010', motion: true } }).bg).toEqual({ kind: 'flat', color: '#101010' });
    expect(cleanAppearance({ bg: { kind: 'silk', color: '#101010', color2: '#FF00AA', motion: false } }).bg).toEqual({ kind: 'silk', color: '#101010', color2: '#FF00AA', motion: false });
    expect(cleanAppearance({ bg: { kind: 'stripe', color: '#101010', motion: 'yes' as unknown as boolean } }).bg).toEqual({ kind: 'stripe', color: '#101010' });
    expect(bgCss('silk', '#101010', '#FF00AA')).toContain('#FF00AA');
  });

  it('adds the Silk wallpaper with a still frame', () => {
    const kind = 'silk' as const;
    const look = resolveLook('light', { bg: { kind, color: '#101010', color2: '#FF00AA' } });
    expect(look.bgMotion).toBe(true);
    expect(resolveLook('light', { bg: { kind, color: '#101010', color2: '#FF00AA', motion: false } }).bgMotion).toBe(false);
    const css = bgCss(kind, '#101010', '#FF00AA');
    expect(css).toMatch(/#FF00AA|%23FF00AA/i);
    expect(cleanAppearance({ bg: { kind, color: '#101010', color2: '#FF00AA' } }).bg).toEqual({ kind, color: '#101010', color2: '#FF00AA' });
  });

  it('moves a liquid background by default, with a still frame of both colours', () => {
    expect(resolveLook('light', { bg: { kind: 'liquid', color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(true);
    expect(resolveLook('light', { bg: { kind: 'liquid', color: '#101010', color2: '#FF00AA', motion: false } }).bgMotion).toBe(false);
    expect(cleanAppearance({ bg: { kind: 'liquid', color: '#101010', color2: '#FF00AA' } }).bg).toEqual({ kind: 'liquid', color: '#101010', color2: '#FF00AA' });
    const still = bgCss('liquid', '#101010', '#FF00AA');
    expect(still).toContain('#FF00AA');
    expect(still.endsWith('#101010')).toBe(true);
  });

  it('moves sand by default, printed as grainy colour', () => {
    expect(resolveLook('light', { bg: { kind: 'sand', color: '#101010', color2: '#FF00AA' } }).bgMotion).toBe(true);
    expect(cleanAppearance({ bg: { kind: 'sand', color: '#101010', color2: '#FF00AA' } }).bg).toEqual({ kind: 'sand', color: '#101010', color2: '#FF00AA' });
    // The still frame keeps the grain texture under the colours.
    expect(bgCss('sand', '#101010', '#FF00AA')).toContain('feTurbulence');
  });
});

describe('video backgrounds and glass buttons', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  it('keeps the clip for a video background and never tilts it', () => {
    const look = resolveLook('dark', { bg: { kind: 'video', color: '#000000', media_id: id, motion: true } });
    expect(look.bgVideoId).toBe(id);
    expect(look.bgImageId).toBeNull();
    expect(look.bgMotion).toBe(false);
    expect(cleanAppearance({ bg: { kind: 'video', color: '#000000', media_id: id, color2: '#FFFFFF', motion: true } })).toEqual({
      bg: { kind: 'video', color: '#000000', media_id: id },
    });
    expect(resolveLook('dark', { bg: { kind: 'video', color: '#000000', media_id: 'nope' } }).bgVideoId).toBeNull();
    // A picture id isn't read as a clip, and the other way round.
    expect(resolveLook('dark', { bg: { kind: 'image', color: '#000000', media_id: id } }).bgVideoId).toBeNull();
  });

  it('draws glass buttons see-through with a blur', () => {
    const glass = resolveLook('dark', { button: { style: 'glass', color: '#FFFFFF' } });
    expect(glass.btnBg).toBe('#FFFFFF38');
    expect(glass.btnBackdrop).toMatch(/blur/);
    expect(resolveLook('dark', {}).btnBackdrop).toBe('none');
    expect(cleanAppearance({ button: { style: 'glass' } })).toEqual({ button: { style: 'glass' } });
  });
});
