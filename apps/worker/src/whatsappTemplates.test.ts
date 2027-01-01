import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  STOP_PRESS, asText, blankName, cannotSend, createError, draftOf, draftProblem, fieldsOf, filled, isStopLabel, listTemplates, metaComponents, metaName,
  readDraft, readValues, reasonText, stopLabel, templateMessage, templateStatus, type TemplateDraft,
} from './whatsappTemplates';

const draft = (o: Partial<TemplateDraft> = {}): TemplateDraft => ({
  name: 'Order ready', language: 'en', category: 'utility', header: { kind: 'none', text: '' },
  body: 'Hi {{name}}, your order {{order_number}} is ready to pick up.', footer: '', buttons: [], examples: { name: 'Siti', order_number: 'A1024' }, ...o,
});
const why = (o: Partial<TemplateDraft>, file = false) => draftProblem(draft(o), file)?.text ?? null;

it('the same rules everywhere', () => {
  const read = (p: string) => readFileSync(join(__dirname, p), 'utf8').replace(/\r\n/g, '\n');
  expect(read('../../web/src/lib/whatsappTemplates.ts')).toBe(read('./whatsappTemplates.ts'));
  expect(read('../../../supabase/functions/_shared/whatsappTemplates.ts')).toBe(read('./whatsappTemplates.ts'));
});

describe('before Meta sees it', () => {
  it('names', () => {
    expect([metaName(' Raya Sale 2027! '), metaName('Café'), metaName('คน'), blankName('Order number 2'), blankName('123')]).toEqual(['raya_sale_2027', 'cafe', '', 'order_number', '']);
  });
  it('a good one passes', () => {
    expect(why({})).toBeNull();
    expect(why({ body: 'สวัสดีค่ะ {{name}} ร้านเปิดแล้ววันนี้' })).toBeNull();
    expect(why({ header: { kind: 'image', text: '' } }, true)).toBeNull();
  });
  it('says what Meta would refuse', () => {
    expect(why({ name: 'คน' })).toMatch(/name with English/);
    expect(why({ body: ' ' })).toMatch(/Write the message/);
    expect(why({ body: '{{name}}, your order is ready.' })).toMatch(/starts or ends/);
    expect(why({ body: 'Your order is ready to pick up, {{name}}!' })).toMatch(/starts or ends/);
    expect(why({ body: 'Hi {{name}} {{order_number}} is ready to pick up now.' })).toMatch(/next to each other/);
    expect(why({ body: 'Hi {{name}}, {{order_number}} ok' })).toMatch(/too many blanks/);
    expect(why({ body: 'Hi {{Name}}, your order is ready.' })).toMatch(/not written right/);
    expect(why({ body: 'Hi {{name}, your order is ready.' })).toMatch(/not written right/);
    expect(why({ examples: { name: 'Siti' } })).toMatch(/example for "Order number"/);
    expect(why({ header: { kind: 'video', text: '' } })).toMatch(/Add the video/);
    expect(why({ header: { kind: 'text', text: 'Good news 🎉' } })).toMatch(/plain words only/);
    expect(why({ footer: 'x'.repeat(61) })).toMatch(/up to 60/);
    expect(why({ body: 'x'.repeat(1025) })).toMatch(/1,024/);
  });
  it('buttons', () => {
    expect(why({ buttons: [{ type: 'reply', text: 'Yes' }, { type: 'reply', text: 'yes ' }] })).toMatch(/Two buttons/);
    expect(why({ buttons: [{ type: 'reply', text: '' }] })).toMatch(/needs words/);
    expect(why({ buttons: ['a', 'b', 'c', 'd'].map((text) => ({ type: 'reply', text })) })).toMatch(/too many/);
    expect(why({ buttons: [{ type: 'url', text: 'Shop', url: 'http://a.com' }] })).toMatch(/https/);
    expect(why({ buttons: [{ type: 'url', text: 'Chat', url: 'https://wa.me/60111' }] })).toMatch(/links to WhatsApp/);
    expect(why({ buttons: [{ type: 'phone', text: 'Call', phone: '012-345' }] })).toMatch(/country code/);
    expect(why({ buttons: [{ type: 'code', code: 'RAYA 25' }] })).toMatch(/letters and numbers/);
    expect(why({ buttons: [{ type: 'url', text: 'Shop', url: 'https://example.com/a' }, { type: 'phone', text: 'Call', phone: '+60 12-345 6789' }, { type: 'code', code: 'RAYA25' }] })).toBeNull();
  });
  it("Meta's format, replies first", () => {
    expect(metaComponents(draft({
      header: { kind: 'image', text: '' }, body: ' Hi {{ name }}, look.\r\n\r\n\r\nBye now. ', footer: ' Kedai ',
      buttons: [{ type: 'phone', text: 'Call', phone: '+60 12-345 6789' }, { type: 'reply', text: 'Yes' }, { type: 'url', text: 'Shop', url: 'https://a.com' }, { type: 'code', code: 'RAYA25' }],
    }), 'H1')).toEqual([
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['H1'] } },
      { type: 'BODY', text: 'Hi {{name}}, look.\n\nBye now.', example: { body_text_named_params: [{ param_name: 'name', example: 'Siti' }] } },
      { type: 'FOOTER', text: 'Kedai' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'PHONE_NUMBER', text: 'Call', phone_number: '60123456789' }, { type: 'URL', text: 'Shop', url: 'https://a.com' }, { type: 'COPY_CODE', example: 'RAYA25' }] },
    ]);
  });
  it('nonsense from a browser is harmless', () => {
    expect(readDraft(null)).toMatchObject({ language: 'en', category: 'marketing', header: { kind: 'none' }, body: '', buttons: [], examples: {} });
    expect(readDraft({ language: 'xx', header: { kind: 'location' }, buttons: [{ type: 'otp' }, null, { type: 'reply', text: 5 }] })).toMatchObject({ language: 'en', header: { kind: 'none' }, buttons: [{ type: 'reply', text: '' }] });
  });
  it('a stored one can be opened again', () => {
    const d = draft({ header: { kind: 'text', text: 'Good news' }, footer: 'Kedai', buttons: [{ type: 'reply', text: 'Yes' }, { type: 'url', text: 'Shop', url: 'https://a.com' }, { type: 'phone', text: 'Call', phone: '+60123456789' }] });
    const stored = { name: metaName(d.name), language: 'en', category: 'utility', format: 'named', components: metaComponents(d) };
    expect(draftOf(stored)).toEqual(d);
    expect(draftOf({ ...stored, components: [{ type: 'BODY', text: 'Hi {{1}} there' }] })).toBeNull();
    expect(draftOf({ ...stored, category: 'authentication' })).toBeNull();
  });
});

describe('sending', () => {
  const body = { type: 'BODY', text: 'Hi {{name}}, your order {{order_number}} is ready.', example: { body_text_named_params: [{ param_name: 'name', example: 'Siti' }] } };
  const t = (components: any[], format = 'named') => ({ name: 'order_ready', language: 'en', format, components });
  it('named blanks', () => {
    const x = t([body]);
    expect(fieldsOf(x)).toEqual([{ key: 'b:name', label: 'Name', example: 'Siti' }, { key: 'b:order_number', label: 'Order number', example: '' }]);
    expect(readValues(x, { 'b:name': 'Ali' })).toEqual({ error: 'Fill in "Order number".' });
    const got = readValues(x, { 'b:name': ' Ali\n  Baba ', 'b:order_number': 'A 1', other: 'x' }) as { values: Record<string, string> };
    expect(got.values).toEqual({ 'b:name': 'Ali Baba', 'b:order_number': 'A 1' });
    expect(asText(filled(x, got.values))).toBe('Hi Ali Baba, your order A 1 is ready.');
    expect(asText(filled(x, {}))).toBe('Hi [Name], your order [Order number] is ready.');
    expect(templateMessage(x, got.values)).toEqual({ type: 'template', template: { name: 'order_ready', language: { code: 'en' }, components: [
      { type: 'body', parameters: [{ type: 'text', parameter_name: 'name', text: 'Ali Baba' }, { type: 'text', parameter_name: 'order_number', text: 'A 1' }] },
    ] } });
    expect(readValues(x, { 'b:name': 'x'.repeat(500), 'b:order_number': 'y'.repeat(500) })).toEqual({ error: expect.stringMatching(/longer than 1,024/) });
  });
  it('$ in a value stays as written', () => {
    expect(filled(t([body]), { 'b:name': '$& $1', 'b:order_number': '1' }).body).toBe('Hi $& $1, your order 1 is ready.');
  });
  it('numbered blanks go by their number', () => {
    const x = t([{ type: 'HEADER', format: 'TEXT', text: 'For {{1}} now', example: { header_text: ['Siti'] } }, { type: 'BODY', text: 'On {{2}} we see {{1}} here', example: { body_text: [['Mon', 'Ali']] } }], 'positional');
    expect(fieldsOf(x).map((f) => [f.key, f.label, f.example])).toEqual([['h:1', 'Blank 1', 'Siti'], ['b:2', 'Blank 2', 'Mon'], ['b:1', 'Blank 1', 'Ali']]);
    expect(templateMessage(x, { 'h:1': 'H', 'b:1': 'one', 'b:2': 'two' }).template.components).toEqual([
      { type: 'header', parameters: [{ type: 'text', text: 'H' }] }, { type: 'body', parameters: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] },
    ]);
  });
  it('files, links, codes and the stop button', () => {
    const x = t([{ type: 'HEADER', format: 'DOCUMENT' }, { type: 'BODY', text: 'Hello there' }, { type: 'BUTTONS', buttons: [
      { type: 'QUICK_REPLY', text: 'Yes' }, { type: 'QUICK_REPLY', text: 'Stop promotions' }, { type: 'URL', text: 'Track', url: 'https://a.com/{{1}}', example: ['https://a.com/9'] }, { type: 'COPY_CODE', example: ['RAYA'] },
    ] }]);
    expect(fieldsOf(x).map((f) => f.key)).toEqual(['u:2', 'c:3']);
    expect(templateMessage(x, { 'u:2': 'a b', 'c:3': 'RAYA' }, { type: 'document', name: 'price.pdf' }, 'M1').template.components).toEqual([
      { type: 'header', parameters: [{ type: 'document', document: { id: 'M1', filename: 'price.pdf' } }] },
      { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: STOP_PRESS }] },
      { type: 'button', sub_type: 'url', index: '2', parameters: [{ type: 'text', text: 'a%20b' }] },
      { type: 'button', sub_type: 'copy_code', index: '3', parameters: [{ type: 'coupon_code', coupon_code: 'RAYA' }] },
    ]);
    expect(templateMessage(t([{ type: 'BODY', text: 'Hello there' }]), {}).template).toEqual({ name: 'order_ready', language: { code: 'en' } });
  });
  it('what Sosial cannot send', () => {
    expect(cannotSend(t([{ type: 'BODY', text: 'x' }, { type: 'CAROUSEL', cards: [] }]))).toMatch(/WhatsApp Manager/);
    expect(cannotSend(t([{ type: 'HEADER', format: 'LOCATION' }, { type: 'BODY', text: 'x' }]))).toMatch(/WhatsApp Manager/);
    expect(cannotSend(t([{ type: 'BODY', text: 'x' }, { type: 'BUTTONS', buttons: [{ type: 'FLOW', text: 'x' }] }]))).toMatch(/WhatsApp Manager/);
    expect(cannotSend(t([{ type: 'BODY', text: 'x' }]))).toBeNull();
  });
  it('stop buttons in every language are known again', () => {
    for (const l of ['en_US', 'ms', 'id', 'th', 'vi', 'zh_CN', 'fr']) expect(isStopLabel(stopLabel(l))).toBe(true);
    expect(isStopLabel('Yes please')).toBe(false);
  });
});

describe("Meta's answers", () => {
  it('statuses and reasons', () => {
    expect(['APPROVED', 'IN_APPEAL', 'REINSTATED', undefined, 'PAUSED'].map(templateStatus)).toEqual(['approved', 'pending', 'approved', 'pending', 'paused']);
    expect(reasonText('SCAM', null)).toMatch(/scam/);
    expect(reasonText('SCAM', 'Say who you are')).toBe('Say who you are');
    expect(reasonText(null, null)).toMatch(/did not say why/);
    expect([createError({ code: 100, error_subcode: 2388024 }), createError({ code: 100, error_user_msg: 'Odd  thing' }), createError({ code: 190 })]).toEqual([
      'You already have a template with this name in this language. Use another name.', 'Meta said: Odd thing', null]);
  });
  it('reads every page, and does without extra fields', async () => {
    const asked: string[] = [];
    const get = async (path: string) => {
      asked.push(path);
      if (path.includes('quality_score')) return { ok: false, body: { error: { code: 100 } } };
      return path.includes('after=') ? { ok: true, body: { data: [{ id: '2' }] } } : { ok: true, body: { data: [{ id: '1' }], paging: { next: 'x', cursors: { after: 'c=1' } } } };
    };
    expect(await listTemplates(get, '777')).toEqual({ rows: [{ id: '1' }, { id: '2' }] });
    expect(asked.length).toBe(3);
    expect(asked[2]).toContain('after=c%3D1');
    // One page missing is no list at all, or templates would be thrown away.
    let n = 0;
    expect(await listTemplates(async () => (n++ ? { ok: false, body: { error: { code: 2 } } } : { ok: true, body: { data: [], paging: { next: 'x', cursors: { after: 'a' } } } }), '777')).toEqual({ error: { code: 2 } });
  });
});
