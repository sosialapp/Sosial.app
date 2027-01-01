import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
const db = vi.hoisted(() => ({ callRpc: vi.fn(), readSecret: vi.fn(), rest: vi.fn(), updateSecret: vi.fn() }));
vi.mock('./db', () => db);
const patch = vi.hoisted(() => vi.fn());
vi.mock('./rest', () => ({ restPatch: patch }));
const store = vi.hoisted(() => ({ r2Configured: vi.fn(() => true), r2Key: (b: string, p: string) => `${b}/${p}`, r2PutObject: vi.fn(), r2GetObject: vi.fn(), r2Remove: vi.fn() }));
vi.mock('./storage', () => store);

import { doorFor, handleWhatsappCampaign, valuesFor } from './whatsappCampaign';

const CH = '22222222-2222-4222-8222-222222222222';
const job = { id: 7, attempts: 1, max_attempts: 5, payload: { campaign_id: 'cmp' } } as any;
let batches: any[];
let sent: { url: string; body: any }[];
let answer: (body: any) => { status?: number; body?: any; dead?: boolean };
let starts: Record<string, any>;
const batch = (n: number, more: any = {}) => ({
  people: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: i ? `Ali ${i}` : null })), channel: CH, category: 'marketing', template_id: 'tpl', file: null,
  values: { 'b:name': '{{name|friend}}' }, template: { name: 'offer', language: 'en', format: 'named', components: [{ type: 'BODY', text: 'Hi {{name}}, new shoes!' }] }, ...more,
});
const done = () => db.callRpc.mock.calls.filter((c) => c[0] === 'whatsapp_campaign_person_done').map((c) => [c[1].p_person, c[1].p_external, c[1].p_code]);
const messages = () => sent.filter((s) => !s.url.endsWith('/media'));

beforeEach(() => {
  vi.clearAllMocks();
  sent = [];
  starts = {};
  answer = (b) => ({ body: { messages: [{ id: `wamid.${b.biz_opaque_callback_data}` }] } });
  db.readSecret.mockResolvedValue('TOKEN');
  db.rest.mockResolvedValue([{ id: CH, workspace_id: 'ws', external_id: '555', status: 'connected', metadata: {}, channel_tokens: { access_token_secret_id: 's' } }]);
  db.callRpc.mockImplementation(async (fn: string, a: any) => (fn === 'whatsapp_campaign_next' ? batches.shift() ?? {} : fn === 'whatsapp_campaign_person_start' ? starts[a.p_person] ?? { phone: `60${a.p_person.slice(1)}`, user: null } : null));
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any = {}) => {
    const body = init.body instanceof FormData ? init.body : JSON.parse(init.body);
    sent.push({ url: String(url), body });
    if (String(url).endsWith('/media')) return new Response(JSON.stringify({ id: 'media1' }));
    const a = answer(body);
    if (a.dead) throw new Error('fetch failed');
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200 });
  }));
});

describe('a campaign', () => {
  it('sends each person their own words, through the door for promotions', async () => {
    batches = [batch(3)];
    await handleWhatsappCampaign(job);
    expect(sent.map((s) => s.url)).toEqual(Array(3).fill('https://graph.facebook.com/v27.0/555/marketing_messages'));
    const words = Object.fromEntries(sent.map((s) => [s.body.to, s.body.template.components[0].parameters[0].text]));
    expect(words).toEqual({ '600': 'friend', '601': 'Ali', '602': 'Ali' });
    expect(done()).toHaveLength(3);
    expect(db.callRpc.mock.calls.find((c) => c[0] === 'whatsapp_campaign_person_start' && c[1].p_person === 'p1')![1].p_said).toEqual({ body: 'Hi Ali, new shoes!', extra: { template: 'tpl' }, file: null });
    expect(db.callRpc).toHaveBeenLastCalledWith('whatsapp_campaign_later', { p_campaign: 'cmp' });
    expect(doorFor('utility')).toBe('messages');
  });

  it('skips whoever the database does not start, and stops when it was paused', async () => {
    batches = [batch(12)];
    starts = { p0: {}, p5: { halt: true } };
    await handleWhatsappCampaign(job);
    const to = messages().map((s) => s.body.to);
    expect(to).not.toContain('600');
    expect(to.length).toBeLessThan(9);
  });

  it('stops for this minute when Meta is too busy or silent, and never sends the silent ones again', async () => {
    answer = () => ({ status: 400, body: { error: { code: 130429, message: 'slow down' } } });
    batches = [batch(20), batch(20)];
    await handleWhatsappCampaign(job);
    expect(messages().length).toBeLessThanOrEqual(4);
    expect(done().every((d) => d[1] === null && d[2] === 130429)).toBe(true);
    sent = [];
    db.callRpc.mockClear();
    answer = () => ({ dead: true });
    batches = [batch(20), batch(20)];
    await handleWhatsappCampaign(job);
    expect(messages().length).toBeLessThanOrEqual(7);
    expect(done()).toEqual([]);
  });

  it('gives the photo to Meta once, and tells the campaign when that does not work', async () => {
    const file = { type: 'image', mime: 'image/jpeg', name: 'a.jpg', path: `prod/ws/${CH}/a.jpg` };
    const template = { name: 'pic', language: 'en', format: 'named', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'New!' }] };
    store.r2GetObject.mockResolvedValue(Buffer.from('abc'));
    batches = [batch(2, { file, template, values: {} }), batch(2, { file, template, values: {} })];
    await handleWhatsappCampaign(job);
    expect(sent.filter((s) => s.url.endsWith('/media'))).toHaveLength(1);
    expect(messages()[0].body.template.components[0].parameters[0].image).toEqual({ id: 'media1' });
    db.callRpc.mockClear();
    store.r2GetObject.mockResolvedValue(null);
    batches = [batch(3, { file, template, values: {} })];
    await handleWhatsappCampaign(job);
    expect(done()).toEqual([['p0', null, -2]]);
  });

  it('says it once when the login is gone', async () => {
    answer = () => ({ status: 401, body: { error: { code: 190, message: 'x' } } });
    batches = [batch(1)];
    await handleWhatsappCampaign(job);
    expect(done()).toEqual([['p0', null, 190]]);
    expect(patch).toHaveBeenCalledWith('connected_channels', CH, expect.objectContaining({ status: 'expired' }));
    db.callRpc.mockClear();
    db.readSecret.mockResolvedValue(null);
    batches = [batch(5)];
    await handleWhatsappCampaign(job);
    expect(done()).toEqual([['p0', null, 190]]);
  });

  it('fills blanks for one person', () => {
    expect(valuesFor({ a: 'Dear {{ name | customer }}!', b: '12 May', c: '{{name}}' }, null)).toEqual({ a: 'Dear customer!', b: '12 May', c: '' });
    expect(valuesFor({ a: 'Dear {{name|customer}}!' }, 'Siti Aminah')).toEqual({ a: 'Dear Siti!' });
  });
});
