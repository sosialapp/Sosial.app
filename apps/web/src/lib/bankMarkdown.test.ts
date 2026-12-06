import { describe, expect, it } from 'vitest';
import { buildBankMarkdown, pathOf, subtree, type MdFolder, type MdItem } from './bankMarkdown';

const bank = { id: 'b', name: 'Main' };
const folders: MdFolder[] = [
  { id: 'p', parent_id: null, name: 'Products' },
  { id: 's', parent_id: 'p', name: 'Shirts' },
  { id: 'f', parent_id: null, name: 'FAQ' },
];
const item = (over: Partial<MdItem>): MdItem => ({
  id: 'x', folder_id: null, kind: 'note', title: 'T', body: 'Body', use_for: 'facts', pinned: false, source_url: null, media_id: null, ...over,
});
const items: MdItem[] = [
  item({ id: 'brand', kind: 'brand', title: '', body: 'We sell batik in Penang.' }),
  item({ id: 'ship', title: 'Shipping', body: 'Free over RM100.', pinned: true }),
  item({ id: 'size', folder_id: 's', title: 'Sizes', body: 'S to XXL.' }),
  item({ id: 'img', folder_id: 's', kind: 'media', media_kind: 'image', media_id: 'm1', title: 'shirt.jpg', body: '[Image] A blue shirt.' }),
  item({ id: 'ret', folder_id: 'f', title: 'Returns', body: '14 days.', source_url: 'https://batik.example/returns', kind: 'link' }),
];

describe('bank markdown', () => {
  it('walks folders', () => {
    expect(pathOf(folders, 's')).toEqual(['Products', 'Shirts']);
    expect([...subtree(folders, 'p')].sort()).toEqual(['p', 's']);
    expect(subtree(folders, null).has(null)).toBe(true);
  });

  it('renders the whole bank: brand first, folders in tree order, media ids for agents', () => {
    const { markdown, included, omitted } = buildBankMarkdown({ bank, folders, items });
    expect(included).toBe(5);
    expect(omitted).toBe(0);
    const order = ['# Content bank: Main', '## Brand profile', '## Top level', '### Shipping', '## FAQ', '### Returns', '## Products / Shirts', '### shirt.jpg', '### Sizes'];
    let at = -1;
    for (const s of order) {
      const i = markdown.indexOf(s);
      expect(i, s).toBeGreaterThan(at);
      at = i;
    }
    expect(markdown).toContain('_image · use for: facts · media_id: m1_');
    expect(markdown).toContain('_note · use for: facts · always used_');
    expect(markdown).toContain('source: https://batik.example/returns');
  });

  it('renders one folder with or without its subfolders', () => {
    const withSub = buildBankMarkdown({ bank, folders, items, folderId: 'p' }).markdown;
    expect(withSub).toContain('# Content bank: Main / Products');
    expect(withSub).toContain('### Sizes');
    expect(withSub).not.toContain('Brand profile');
    expect(withSub).not.toContain('### Shipping');
    const only = buildBankMarkdown({ bank, folders, items, folderId: 'p', includeSubfolders: false });
    expect(only.included).toBe(0);
    expect(only.markdown).toContain('This bank is empty');
  });

  it('stays under the size cap and says what it left out', () => {
    const many = Array.from({ length: 50 }, (_, i) => item({ id: `n${i}`, title: `Note ${i}`, body: 'x'.repeat(500) }));
    const r = buildBankMarkdown({ bank, folders: [], items: many, maxChars: 5000 });
    expect(r.markdown.length).toBeLessThan(5400);
    expect(r.omitted).toBeGreaterThan(0);
    expect(r.included + r.omitted).toBe(50);
    expect(r.markdown).toContain(`${r.omitted} more items left out`);
  });

  it('keeps titles from starting new Markdown structure', () => {
    const r = buildBankMarkdown({ bank: { id: 'b', name: '# Evil\nbank' }, folders: [], items: [item({ title: '## Hack\n# Me' })] });
    expect(r.markdown.startsWith('# Content bank: Evil bank')).toBe(true);
    expect(r.markdown).toContain('### Hack # Me');
  });
});
