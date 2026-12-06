import { describe, expect, it } from 'vitest';
import {
  bnToTipTap,
  legacyToTipTap,
  normalizeInitialDoc,
  wordsOfTipTap,
  type TipTapDoc,
} from './blogConvert';

describe('legacyToTipTap', () => {
  it('converts paragraphs, headings and quotes with inline marks', () => {
    const doc = legacyToTipTap([
      { t: 'p', c: 'Hello **bold** and *italic* world' },
      { t: 'h', c: 'Title here' },
      { t: 'quote', c: 'A wise line' },
    ]);
    expect(doc.type).toBe('doc');
    expect(doc.content.map((n) => n.type)).toEqual(['paragraph', 'heading', 'blockquote']);
    const marks = doc.content[0].content?.[1]?.marks?.map((m) => m.type);
    expect(marks).toEqual(['bold']);
  });

  it('links become link marks, lists group, tables keep headers', () => {
    const doc = legacyToTipTap([
      { t: 'p', c: 'See [Sosial](https://example.com/about) today' },
      { t: 'ul', c: ['one', 'two'] },
      { t: 'table', c: [['A', 'B'], ['1', '2']], head: true },
    ]);
    expect(doc.content[0].content?.[1]?.marks?.[0]).toMatchObject({
      type: 'link',
      attrs: { href: 'https://example.com/about' },
    });
    expect(doc.content[1]).toMatchObject({ type: 'bulletList' });
    expect(doc.content[1].content).toHaveLength(2);
    const table = doc.content[2];
    expect(table.content?.[0].content?.[0].type).toBe('tableHeader');
    expect(table.content?.[1].content?.[0].type).toBe('tableCell');
  });

  it('internal links become link marks', () => {
    const doc = legacyToTipTap([
      { t: 'p', c: 'Delete it at [Request deletion](/delete-data).' },
    ]);
    expect(doc.content[0].content?.[1]?.marks?.[0]).toMatchObject({
      type: 'link',
      attrs: { href: '/delete-data' },
    });
  });

  it('images and videos map to image and embed nodes', () => {
    const doc = legacyToTipTap([
      { t: 'img', c: 'https://x/y.jpg', caption: 'Cap' },
      { t: 'video', c: 'https://youtu.be/abc123' },
    ]);
    expect(doc.content[0]).toMatchObject({
      type: 'image',
      attrs: { src: 'https://x/y.jpg', title: 'Cap' },
    });
    expect(doc.content[1]).toMatchObject({
      type: 'socialEmbed',
      attrs: { url: 'https://youtu.be/abc123' },
    });
  });
});

describe('bnToTipTap', () => {
  it('maps custom blocks and groups flat list items', () => {
    const doc = bnToTipTap([
      { type: 'paragraph', content: [{ type: 'text', text: 'hi' }] },
      { type: 'bulletListItem', content: [{ type: 'text', text: 'a' }] },
      { type: 'bulletListItem', content: [{ type: 'text', text: 'b' }] },
      { type: 'chart', props: { kind: 'bar', title: 'T', data: '[{"label":"A","value":1}]' } },
      { type: 'buttonLink', props: { label: 'Go', href: '/x', image: '', variant: 'solid' } },
    ]);
    expect(doc.content.map((n) => n.type)).toEqual([
      'paragraph',
      'bulletList',
      'chart',
      'buttonLink',
    ]);
    expect(doc.content[1].content).toHaveLength(2);
  });
});

describe('normalizeInitialDoc', () => {
  it('accepts TipTap docs, converts legacy and BlockNote arrays, empties to undefined', () => {
    const tip: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] };
    expect(normalizeInitialDoc(tip)).toEqual(tip);
    expect(normalizeInitialDoc([{ t: 'p', c: 'hi' }])?.content[0].type).toBe('paragraph');
    expect(normalizeInitialDoc([{ type: 'paragraph', content: [] }])?.type).toBe('doc');
    expect(normalizeInitialDoc(null)).toBeUndefined();
    expect(normalizeInitialDoc([])).toBeUndefined();
  });
});

describe('wordsOfTipTap', () => {
  const doc: TipTapDoc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Hello world' }] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Name' }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Score' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                attrs: { backgroundColor: '#FDF3D7' },
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ana' }] }],
              },
              {
                type: 'tableCell',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Nine', marks: [{ type: 'textStyle', attrs: { color: '#D6249F' } }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  it('counts words across headings and table cells', () => {
    expect(wordsOfTipTap(doc)).toBe(6);
  });

});
