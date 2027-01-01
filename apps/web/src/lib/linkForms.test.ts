import { describe, expect, it } from 'vitest';
import { checkSubmission, cleanFields, fieldsProblem, bytesToBase64, responsesCsv, responsesTable, responsesXlsx, type FormField } from './linkForms';
import { mapEmbedSrc, placeFromInput } from './linkBlocks';

const fields: FormField[] = [
  { id: 'name', type: 'short', label: 'Name', required: true },
  { id: 'mail', type: 'email', label: 'Email', required: true },
  { id: 'size', type: 'single', label: 'Size', options: ['S', 'M', 'L'] },
  { id: 'tops', type: 'multi', label: 'Topics', options: ['Food', 'Travel'], required: true },
  { id: 'when', type: 'date', label: 'When' },
  { id: 'file', type: 'file', label: 'Photo' },
];

describe('form questions', () => {
  it('keeps well-formed questions and drops the rest', () => {
    const out = cleanFields([
      { id: 'aaaa', type: 'short', label: '  Name ', required: true, placeholder: 'Jane' },
      { id: 'bbbb', type: 'single', label: 'One option only', options: ['A', 'A', ''] },
      { id: 'cccc', type: 'nope', label: 'Bad type' },
      { id: 'aaaa', type: 'multi', label: 'Dup id', options: ['x', 'y'] },
      { type: 'long', label: '' },
    ]);
    expect(out.map((f) => f.label)).toEqual(['Name', 'Dup id']);
    expect(out[0]).toEqual({ id: 'aaaa', type: 'short', label: 'Name', required: true, placeholder: 'Jane' });
    expect(out[1].id).not.toBe('aaaa');
    expect(out[1].options).toEqual(['x', 'y']);
  });

  it('caps file questions at three', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `fil${i}`, type: 'file', label: `F${i}` }));
    expect(cleanFields(many)).toHaveLength(3);
    expect(fieldsProblem(many)).toMatch(/up to 3 files/);
  });

  it('says what is missing before saving', () => {
    expect(fieldsProblem([])).toBe('Add at least one question.');
    expect(fieldsProblem([{ type: 'short', label: '' }])).toBe('Question 1 needs its question text.');
    expect(fieldsProblem([{ type: 'short', label: 'A' }, { type: 'dropdown', label: 'B', options: ['x', ' x '] }])).toBe('Question 2 needs at least two different options.');
    expect(fieldsProblem([{ type: 'short', label: 'A' }])).toBeNull();
  });
});

describe('form answers', () => {
  it('accepts a good submission in the form’s order and skips empty optional ones', () => {
    const r = checkSubmission(fields, { tops: ['Travel', 'Food', 'Travel', 'Hack'], mail: 'jo@example.com', name: ' Jo ', size: '', extra: 'ignored' });
    expect(r).toEqual({
      answers: [
        { id: 'name', label: 'Name', type: 'short', value: 'Jo' },
        { id: 'mail', label: 'Email', type: 'email', value: 'jo@example.com' },
        { id: 'tops', label: 'Topics', type: 'multi', value: ['Travel', 'Food'] },
      ],
    });
  });

  it('points at each wrong answer', () => {
    const r = checkSubmission(fields, { name: '', mail: 'not-an-email', size: 'XL', tops: [], when: '2026-13-45', file: { key: 'k', name: 'a.png', size: 50 * 1024 * 1024 } });
    expect('errors' in r && r.errors).toEqual({
      name: 'Please answer this.',
      mail: 'Enter an email like name@example.com.',
      size: 'Pick one of the options.',
      tops: 'Please answer this.',
      when: 'Pick a date.',
      file: 'That file is too big (up to 10 MB).',
    });
  });

  it('writes CSV with a column per question, safe for spreadsheets', () => {
    const csv = responsesCsv(fields.slice(0, 2), [
      { created_at: '2026-12-07T10:00:00Z', answers: [{ id: 'name', label: 'Name', type: 'short', value: '=HYPERLINK("x")' }, { id: 'old', label: 'Gone', type: 'long', value: 'a, b' }] },
    ]);
    expect(csv.split('\r\n')).toEqual(['Sent,Name,Email,Gone', `2026-12-07T10:00:00Z,"'=HYPERLINK(""x"")",,"a, b"`]);
  });
});

describe('map block', () => {
  it('reads the place out of a Google Maps link', () => {
    expect(placeFromInput('Pavilion KL')).toBe('Pavilion KL');
    expect(placeFromInput('https://www.google.com/maps/place/Pavilion+Kuala+Lumpur/@3.149,101.713,17z')).toBe('Pavilion Kuala Lumpur');
    expect(placeFromInput('https://maps.google.com/?q=KLCC')).toBe('KLCC');
    expect(placeFromInput('https://www.google.com/maps/@3.1490,101.7130,15z')).toBe('3.1490,101.7130');
  });

  it('builds the keyless embed', () => {
    expect(mapEmbedSrc('KL Tower', 40, true)).toBe('https://www.google.com/maps?q=KL%20Tower&z=21&t=k&output=embed');
  });
});

describe('countdown block', () => {
  it('splits time left and cleans its data', async () => {
    const { countdownParts, cleanBlockData } = await import('./linkBlocks');
    expect(countdownParts(((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000)).toEqual({ d: 2, h: 3, m: 4, s: 5 });
    expect(countdownParts(-5000)).toEqual({ d: 0, h: 0, m: 0, s: 0 });
    const ends = new Date(Date.now() + 864e5).toISOString();
    expect(cleanBlockData('countdown', { ends, timer: 'ring', done: '  Live now ', after: 'hide', cta: 'Shop', place: 'x' })).toEqual({ ends, timer: 'ring', done: 'Live now', after: 'hide', cta: 'Shop' });
    expect(cleanBlockData('countdown', { ends: '2099-01-01T00:00:00Z', timer: 'nope' })).toEqual({ timer: 'cards' });
  });
});

describe('maps in the QR wheel', () => {
  it('turns a map block into a Google Maps slice with a pin', async () => {
    const { qrItems } = await import('./linkQr');
    const map = { id: '44444444-4444-4444-8444-444444444444', page_id: 'p', position: 0, kind: 'map', title: '', subtitle: '', url: null, price: '', media_id: null, media2_id: null, data: { place: 'Pavilion KL' }, visible: true } as never;
    expect(qrItems(['44444444-4444-4444-8444-444444444444'], [map], 'https://example.com/@a', 'A', { page: false })).toEqual([
      { id: '44444444-4444-4444-8444-444444444444', label: 'Location', url: 'https://www.google.com/maps/search/?api=1&query=Pavilion%20KL', brand: null, map: true },
    ]);
  });
});

describe('form exports', () => {
  const fields = [{ id: 'a', label: 'Name' }, { id: 'b', label: 'Email' }];
  const rows = [
    { created_at: '2026-12-12T02:00:00.000Z', country: 'MY', answers: [{ id: 'a', label: 'Name', type: 'short' as const, value: 'Aina & <Co>' }, { id: 'b', label: 'Email', type: 'email' as const, value: 'a@b.co' }] },
    { created_at: '2026-12-11T02:00:00.000Z', country: null, answers: [{ id: 'a', label: 'Name', type: 'short' as const, value: '=SUM(A1)' }] },
  ];

  it('builds one grid for CSV and Excel, with Country when known', () => {
    expect(responsesTable(fields, rows)).toEqual([
      ['Sent', 'Name', 'Email', 'Country'],
      ['2026-12-12T02:00:00.000Z', 'Aina & <Co>', 'a@b.co', 'MY'],
      ['2026-12-11T02:00:00.000Z', '=SUM(A1)', '', ''],
    ]);
    expect(responsesCsv(fields, rows).split('\r\n')[2]).toBe("2026-12-11T02:00:00.000Z,'=SUM(A1),,");
  });

  it('writes a real .xlsx: a zip with the sheet, escaped text and local dates', () => {
    const bytes = responsesXlsx(fields, rows, -480);
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('xl/worksheets/sheet1.xml');
    expect(text).toContain('Aina &amp; &lt;Co&gt;');
    // Text cells are never formulas.
    expect(text).toContain('<t xml:space="preserve">=SUM(A1)</t>');
    expect(text).not.toContain('<f>');
    // 02:00 UTC is 10:00 in UTC+8: 46003 + 10/24.
    expect(text).toContain(`<v>${(Date.parse('2026-12-12T02:00:00.000Z') + 480 * 60000) / 86400000 + 25569}</v>`);
  });

  it('encodes base64 like the platform does', () => {
    for (const s of ['', 'a', 'ab', 'abc', 'abcd', 'Sosial ✓']) {
      const b = new TextEncoder().encode(s);
      expect(bytesToBase64(b)).toBe(Buffer.from(b).toString('base64'));
    }
  });
});

describe('promotions box (p380)', () => {
  const box = { id: 'promo1', type: 'consent' as const, label: 'Send me offers' };
  it('is one free choice', () => {
    expect(cleanFields([{ ...box, required: true, placeholder: 'x' }, { ...box, id: 'promo2' }])).toEqual([box]);
    expect(fieldsProblem([box, box])).toMatch(/one promotions box/);
  });
  it('saves a yes only when it was ticked', () => {
    const phone: FormField = { id: 'phone1', type: 'phone', label: 'Phone' };
    expect(checkSubmission([phone, box], { phone1: '012-345 6789', promo1: 'Yes' })).toEqual({ answers: [{ ...phone, value: '012-345 6789' }, { ...box, value: 'Yes' }] });
    for (const v of [undefined, '', false, true, 'No', ['Yes']]) expect(checkSubmission([phone, box], { phone1: '012-345 6789', promo1: v })).toEqual({ answers: [{ ...phone, value: '012-345 6789' }] });
  });
});
