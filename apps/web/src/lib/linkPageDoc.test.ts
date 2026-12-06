import { describe, expect, it } from 'vitest';
import { DOC_VERSION, draftKey, readDoc } from './linkPageDoc';
import { functionSql, schemaSql } from './testSchema';

const PAGE = '33333333-3333-4333-8333-333333333333';
const B1 = '44444444-4444-4444-8444-444444444444';
const B2 = '55555555-5555-4555-8555-555555555555';

const doc = (over: Record<string, unknown> = {}) => ({
  v: 1,
  page: { title: 'Batik', bio: 'Hi', avatar_media_id: null, theme: 'dark', appearance: { font: 'Inter' }, show_latest_posts: false },
  blocks: [
    { id: B2, position: 1, kind: 'link', title: 'Blog', subtitle: '', url: 'https://batik.example/blog', price: '', media_id: null, media2_id: null, data: {}, visible: false },
    { id: B1, position: 0, kind: 'dropdown', title: 'Shop', subtitle: '', url: null, price: '', media_id: null, media2_id: null, data: { links: [{ title: 'A', url: 'a.example' }] }, visible: true },
  ],
  ...over,
});

describe('page documents (p186)', () => {
  it('the SQL builder writes the fields the schema reads', () => {
    const builder = functionSql('link_page_doc');
    const loader = functionSql('link_page_load_release');
    for (const key of ['title', 'bio', 'avatar_media_id', 'theme', 'appearance', 'show_latest_posts', 'layout', 'profile']) expect(builder).toContain(`'${key}'`);
    for (const key of ['id', 'position', 'kind', 'title', 'subtitle', 'url', 'price', 'media_id', 'media2_id', 'data', 'visible', 'layout', 'style']) expect(builder).toContain(`'${key}', b.${key}`);
    expect(builder).toContain(`'v', ${DOC_VERSION}`);
    // Loading into the draft accepts every version the app reads.
    expect(loader).toMatch(/not in \(1, 2, 3, 4\)/);
    // ...and puts each version's profile back (none before v4).
    expect(loader).toContain("profile = coalesce(v_page -> 'profile', '{}'::jsonb)");
    expect(schemaSql).toContain('CREATE FUNCTION public.link_page_publish(');
    // Deleted-in-draft blocks never reach a release.
    expect(builder).toContain('b.deleted_at is null');
  });

  it('reads a release: sorted blocks, hidden ones kept, data cleaned', () => {
    const out = readDoc(doc(), PAGE, 7)!;
    // The release's number comes from the row; the document's own format is separate.
    expect(out.version).toBe(7);
    expect(out.docVersion).toBe(1);
    expect(out.blocks.map((b) => b.id)).toEqual([B1, B2]);
    expect(out.blocks[0].page_id).toBe(PAGE);
    expect(out.blocks[0].data).toEqual({ links: [{ title: 'A', url: 'https://a.example/' }] });
    expect(out.blocks[1].visible).toBe(false);
    expect(out.page.appearance).toEqual({ font: 'Inter' });
  });

  it('upgrades a v1 release to the single column, and reads v2 layouts', () => {
    const v1 = readDoc(doc(), PAGE, 1)!;
    expect(v1.page.layout).toEqual({});
    expect(v1.blocks.every((b) => JSON.stringify(b.layout) === '{}')).toBe(true);
    const d2 = doc({ v: 2 });
    (d2.page as Record<string, unknown>).layout = { mode: 'grid', cols: 3, row: 100, junk: 1 };
    d2.blocks.forEach((b, i) => Object.assign(b, { layout: i ? { w: 2, h: 9 } : { w: 'full' } }));
    const v2 = readDoc(d2, PAGE, 2)!;
    expect(v2.docVersion).toBe(2);
    expect(v2.page.layout).toEqual({ mode: 'grid', cols: 3, row: 100 });
    // Sorted by position: B1 then B2; bad sizes are dropped.
    expect(v2.blocks.map((b) => b.layout)).toEqual([{ w: 2 }, { w: 'full' }]);
    // A v2 document without layout fields isn't trusted.
    expect(readDoc(doc({ v: 2 }), PAGE)).toBeNull();
  });

  it('refuses documents it can’t trust', () => {
    expect(readDoc(doc({ v: 3 }), PAGE)).toBeNull();
    expect(readDoc(null, PAGE)).toBeNull();
    const bad = doc();
    (bad.blocks[0] as { url: string }).url = 'javascript:alert(1)';
    expect(readDoc(bad, PAGE)).toBeNull();
    const badKind = doc();
    (badKind.blocks[0] as { kind: string }).kind = 'script';
    expect(readDoc(badKind, PAGE)).toBeNull();
    // Unknown appearance values are dropped, not rendered.
    const look = readDoc(doc({ page: { ...doc().page, appearance: { font: 'Comic Sans', text: 'red' } } }), PAGE)!;
    expect(look.page.appearance).toEqual({});
  });

  it('tells an unchanged draft from a changed one', () => {
    const live = readDoc(doc(), PAGE)!;
    const same = draftKey(live.page, live.blocks);
    expect(draftKey({ ...live.page }, live.blocks.map((b) => ({ ...b })))).toBe(same);
    expect(draftKey({ ...live.page, title: 'Batik Co' }, live.blocks)).not.toBe(same);
    expect(draftKey(live.page, [live.blocks[1], live.blocks[0]])).not.toBe(same);
    expect(draftKey(live.page, [{ ...live.blocks[0], visible: false }, live.blocks[1]])).not.toBe(same);
    // Layout changes are unpublished changes too.
    expect(draftKey({ ...live.page, layout: { mode: 'grid' } }, live.blocks)).not.toBe(same);
    expect(draftKey(live.page, [{ ...live.blocks[0], layout: { w: 1 } }, live.blocks[1]])).not.toBe(same);
    // So are profile changes; an empty profile is the same as none.
    expect(draftKey({ ...live.page, profile: { headline: 'Founder' } }, live.blocks)).not.toBe(same);
    expect(draftKey({ ...live.page, profile: {} }, live.blocks)).toBe(same);
  });

  it('reads v4 profiles and gives older releases the plain header', () => {
    expect(readDoc(doc(), PAGE)!.page.profile).toEqual({});
    const d4 = doc({ v: 4 });
    const cover = '66666666-6666-4666-8666-666666666666';
    Object.assign(d4.page, { layout: {}, profile: { headline: ' Founder\n& maker ', location: 'KL', cover: { kind: 'video', media_id: cover }, header: 'side', junk: 1 } });
    d4.blocks.forEach((b) => Object.assign(b, { layout: {}, style: {} }));
    const v4 = readDoc(d4, PAGE, 9)!;
    expect(v4.docVersion).toBe(4);
    // Cleaned like the editor's saves: one line, known fields only.
    expect(v4.page.profile).toEqual({ headline: 'Founder & maker', location: 'KL', cover: { kind: 'video', media_id: cover }, header: 'side' });
    // A broken profile reads as the plain header; a version from the future isn't trusted.
    expect(readDoc({ ...d4, page: { ...d4.page, profile: 'nope' } }, PAGE)!.page.profile).toEqual({});
    expect(readDoc({ ...d4, v: 5 }, PAGE)).toBeNull();
  });
});
