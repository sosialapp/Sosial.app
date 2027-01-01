import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));
const db = vi.hoisted(() => ({ callRpc: vi.fn(), readSecret: vi.fn(), rest: vi.fn(), updateSecret: vi.fn() }));
vi.mock('./db', () => db);
const patch = vi.hoisted(() => vi.fn());
vi.mock('./rest', () => ({ restPatch: patch }));
const store = vi.hoisted(() => ({ r2Configured: vi.fn(() => true), r2Key: (b: string, p: string) => `${b}/${p}`, r2PutObject: vi.fn(), r2GetObject: vi.fn(), r2Remove: vi.fn() }));
vi.mock('./storage', () => store);

import { checkResult, handleWhatsappAuto, handleWhatsappCheck, handleWhatsappMedia, metaFileHost, reactWhatsapp, safeType, sendTemplate, sendWhatsapp } from './whatsapp';

const WS = '11111111-1111-4111-8111-111111111111';
const CH = '22222222-2222-4222-8222-222222222222';
const MSG = '33333333-3333-4333-8333-333333333333';
const job = (payload: any = {}, more: any = {}) => ({ id: 7, attempts: 1, max_attempts: 5, payload, ...more }) as any;
let meta: ((url: string, init: any) => { status?: number; body?: any; bytes?: string; dead?: boolean })[];
let sent: { url: string; body: any; auth: string }[];
let start: any;
let channel: any;
let message: any;

beforeEach(() => {
  vi.clearAllMocks();
  meta = [];
  sent = [];
  start = { message: MSG, phone: '60111', user: 'MY.a' };
  channel = { id: CH, workspace_id: WS, external_id: '555', status: 'connected', metadata: { wabaId: '777' }, channel_tokens: { access_token_secret_id: 's', expires_at: null } };
  message = null;
  store.r2Configured.mockReturnValue(true);
  db.readSecret.mockResolvedValue('TOKEN');
  db.callRpc.mockImplementation(async (fn: string) => (fn === 'whatsapp_send_start' ? start : fn === 'whatsapp_media_done' ? true : null));
  db.rest.mockImplementation(async (path: string) => (path.includes('/messages?') ? (message ? [message] : []) : path.includes('/connected_channels?') ? [channel] : []));
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any = {}) => {
    sent.push({ url: String(url), body: init.body instanceof FormData ? init.body : init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
    const a = meta.shift()!(String(url), init);
    if (a.dead) throw new Error('fetch failed');
    return new Response(a.bytes ?? JSON.stringify(a.body ?? {}), { status: a.status ?? 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const results = () => db.callRpc.mock.calls.filter((c) => c[0] === 'whatsapp_send_result').map((c) => [c[1].p_external, c[1].p_error]);
const refuse = (code: number) => () => ({ status: 400, body: { error: { code, message: 'x' } } });
const ok = () => ({ body: { messages: [{ id: 'wamid.1' }] } });
const send = (waits = [0, 0]) => sendWhatsapp(job(), 'conv', CH, 'Hi', undefined, undefined, waits);
const pdf = { type: 'document' as const, mime: 'application/pdf', name: 'quote.pdf', path: `prod/${WS}/${CH}/out-1.pdf` };

describe('sending', () => {
  it('sends once, with our id on it', async () => {
    meta = [ok];
    await send();
    expect(sent).toEqual([{ url: 'https://graph.facebook.com/v27.0/555/messages', auth: 'Bearer TOKEN', body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: '60111', type: 'text', text: { body: 'Hi' }, biz_opaque_callback_data: MSG } }]);
    expect(results()).toEqual([['wamid.1', null]]);
  });

  it('a reply names the message it answers, a plain one does not', async () => {
    meta = [ok, ok];
    await sendWhatsapp(job(), 'conv', CH, 'Yes', undefined, 'wamid.THEIRS');
    await send();
    expect(sent[0].body).toMatchObject({ type: 'text', text: { body: 'Yes' }, context: { message_id: 'wamid.THEIRS' } });
    expect(sent[1].body.context).toBeUndefined();
    const starts = db.callRpc.mock.calls.filter((c) => c[0] === 'whatsapp_send_start').map((c) => c[1].p_reply);
    expect(starts).toEqual(['wamid.THEIRS', undefined]);
  });

  it('a person without a phone number is reached by their user id', async () => {
    start = { message: MSG, phone: null, user: 'MY.a' };
    meta = [ok];
    await send();
    expect(sent[0].body.recipient).toBe('MY.a');
    expect(sent[0].body.to).toBeUndefined();
  });

  it('never sends for a job that comes back or a closed chat', async () => {
    start = { again: true };
    await send();
    start = { message: MSG, refused: true };
    await send();
    expect(sent).toHaveLength(0);
    expect(results()).toEqual([]);
  });

  it('no answer from Meta: not sent again, not called failed', async () => {
    meta = [() => ({ dead: true })];
    await send();
    meta = [() => ({ status: 502, body: {} })];
    await send();
    expect(sent).toHaveLength(2);
    expect(results()).toEqual([]);
  });

  it('a file goes to Meta first, then to the customer with its words', async () => {
    store.r2GetObject.mockResolvedValue(Buffer.from('abc'));
    meta = [() => ({ body: { id: '9' } }), ok];
    await sendWhatsapp(job(), 'conv', CH, 'See this', pdf);
    expect(store.r2GetObject).toHaveBeenCalledWith(`chat-files/${pdf.path}`);
    expect(sent[0].url).toBe('https://graph.facebook.com/v27.0/555/media');
    expect(sent[0].body.get('type')).toBe('application/pdf');
    expect(sent[0].body.get('file').name).toBe('quote.pdf');
    expect(sent[1].body).toMatchObject({ type: 'document', document: { id: '9', caption: 'See this', filename: 'quote.pdf' }, biz_opaque_callback_data: MSG });
    expect(sent[1].body.text).toBeUndefined();
    expect(results()).toEqual([['wamid.1', null]]);
  });

  it('a file that is gone, refused or from another number is not sent', async () => {
    store.r2GetObject.mockResolvedValue(null);
    await sendWhatsapp(job(), 'conv', CH, '', pdf);
    store.r2GetObject.mockResolvedValue(Buffer.from('abc'));
    await sendWhatsapp(job(), 'conv', CH, '', { ...pdf, path: `prod/${WS}/other/out-1.pdf` });
    meta = [refuse(131053)];
    await sendWhatsapp(job(), 'conv', CH, '', pdf);
    meta = [() => ({ dead: true })];
    await sendWhatsapp(job(), 'conv', CH, '', pdf);
    expect(results().map((r) => r[0])).toEqual([null, null, null, null]);
    expect(results()[2][1]).toMatch(/could not use this file/);
    expect(sent.every((s) => s.url.endsWith('/media'))).toBe(true);
  });

  it('reactions: sent, taken back, refused', async () => {
    db.callRpc.mockImplementation(async (fn: string) => (fn === 'whatsapp_react_start' ? { target: 'wamid.in', phone: '60111', user: null } : null));
    const said = () => db.callRpc.mock.calls.filter((c) => c[0] === 'whatsapp_react_result').map((c) => [c[1].p_emoji, c[1].p_error]);
    meta = [ok, ok, refuse(131009)];
    await reactWhatsapp(CH, { message: MSG, emoji: '👍' });
    await reactWhatsapp(CH, { message: MSG, emoji: '' });
    await reactWhatsapp(CH, { message: MSG, emoji: '👍' });
    expect(sent[0].body).toEqual({ messaging_product: 'whatsapp', recipient_type: 'individual', to: '60111', type: 'reaction', reaction: { message_id: 'wamid.in', emoji: '👍' } });
    expect(sent[1].body.reaction.emoji).toBe('');
    expect(said().slice(0, 2)).toEqual([['👍', null], ['', null]]);
    expect(said()[2][1]).toBeTruthy();
  });

  it('waits and tries again only when Meta held it back', async () => {
    meta = [refuse(130429), refuse(131056), ok];
    await send();
    expect(results()).toEqual([['wamid.1', null]]);
    sent = [];
    meta = [refuse(131000)];
    await send();
    expect(sent).toHaveLength(1);
    meta = [refuse(130429), refuse(130429), refuse(130429)];
    await send();
    expect(results().at(-1)![1]).toMatch(/busy/);
  });

  it('a dead login is told once, in plain words', async () => {
    meta = [refuse(190)];
    await send();
    expect(results()).toEqual([[null, expect.stringMatching(/Connect it again/)]]);
    expect(patch).toHaveBeenCalledWith('connected_channels', CH, expect.objectContaining({ status: 'expired' }));
    expect(db.callRpc.mock.calls.filter((c) => c[0] === 'notify_channel_expired')).toHaveLength(1);
  });

  it('a sent message that could not be saved never fails the job', async () => {
    meta = [ok];
    db.callRpc.mockImplementation(async (fn: string) => { if (fn === 'whatsapp_send_result') throw new Error('down'); return start; });
    await expect(send()).resolves.toBeUndefined();
  });
});

describe('files', () => {
  const file = { type: 'image', media_id: '99', mime: 'image/jpeg', state: 'waiting' };
  const link = () => ({ body: { url: 'https://lookaside.fbsbx.com/x', mime_type: 'image/jpeg', file_size: 3 } });
  const patches = () => db.callRpc.mock.calls.filter((c) => c[0] === 'whatsapp_media_done').map((c) => c[1].p_patch);
  const go = (more = {}) => handleWhatsappMedia(job({ channel_id: CH, message_id: MSG }, more));
  beforeEach(() => { message = { id: MSG, attachments: [file], conversations: { channel_id: CH } }; });

  it('are kept in the folder of their number', async () => {
    meta = [link, () => ({ bytes: 'abc' })];
    await go();
    const path = `prod/${WS}/${CH}/${MSG}-99.jpg`;
    expect(store.r2PutObject).toHaveBeenCalledWith(`chat-files/${path}`, Buffer.from('abc'), 'image/jpeg');
    expect(patches()).toEqual([{ state: 'ready', path, size: 3, mime: 'image/jpeg' }]);
  });

  it('are deleted again when the message is gone', async () => {
    meta = [link, () => ({ bytes: 'abc' })];
    db.callRpc.mockResolvedValue(false);
    await go();
    expect(store.r2Remove).toHaveBeenCalledTimes(1);
  });

  it('too big, gone and unreachable', async () => {
    meta = [() => ({ body: { url: 'https://lookaside.fbsbx.com/x', file_size: 90 * 1024 * 1024 } })];
    await go();
    meta = [refuse(100)];
    await go();
    expect(patches().map((p) => p.error)).toEqual([expect.stringMatching(/too big/), expect.stringMatching(/not available/)]);
    meta = [() => ({ dead: true })];
    await expect(go()).rejects.toThrow();
    meta = [() => ({ dead: true })];
    await expect(go({ attempts: 5 })).rejects.toThrow();
    expect(patches().at(-1)).toMatchObject({ state: 'failed' });
  });

  it('the login only goes to Meta, and web pages never open in the browser', () => {
    expect(metaFileHost('https://lookaside.fbsbx.com/a')).toBe(true);
    for (const u of ['http://lookaside.fbsbx.com/a', 'https://fbsbx.com.evil.com/a', 'https://evilfbsbx.com', 'x']) expect(metaFileHost(u)).toBe(false);
    expect(safeType('text/html')).toBe('application/octet-stream');
    expect(safeType('image/svg+xml')).toBe('application/octet-stream');
  });

  it('removes only from its own folder', async () => {
    await handleWhatsappMedia(job({ channel_id: CH, remove: [`prod/${WS}/${CH}/a.jpg`, `prod/${WS}/other/a.jpg`, `prod/${WS}/${CH}/../b`] }));
    expect(store.r2Remove.mock.calls).toEqual([[`chat-files/prod/${WS}/${CH}/a.jpg`]]);
  });
});

describe('the daily look', () => {
  it('saves card, verification and health, and keeps the rest', async () => {
    meta = [
      () => ({ body: { verified_name: 'Shop', display_phone_number: '+60 1', is_on_biz_app: true, health_status: { can_send_message: 'LIMITED', entities: [{ entity_type: 'WABA', can_send_message: 'LIMITED' }] } } }),
      () => ({ body: { currency: 'MYR', business_verification_status: 'verified' } }),
    ];
    await handleWhatsappCheck(job({ channel_id: CH }));
    expect(patch).toHaveBeenCalledWith('connected_channels', CH, { display_name: 'Shop', handle: '+60 1', metadata: { wabaId: '777', waCurrency: 'MYR', waVerified: 'verified', waCard: true, waHealth: { state: 'LIMITED' }, waOnPhone: true } });
  });

  it('still reads the rest when Meta does not give the daily limit', async () => {
    meta = [refuse(100), () => ({ body: { verified_name: 'Shop' } }), () => ({ body: {} })];
    await handleWhatsappCheck(job({ channel_id: CH }));
    expect(sent[0].url).toContain('messaging_limit');
    expect(sent[1].url).not.toContain('messaging_limit');
    expect(patch).toHaveBeenCalledWith('connected_channels', CH, expect.objectContaining({ display_name: 'Shop' }));
  });

  it('renews a login that ends soon', async () => {
    channel.channel_tokens.expires_at = new Date(Date.now() + 5 * 86400_000).toISOString();
    vi.stubEnv('META_APP_ID', 'a');
    vi.stubEnv('META_APP_SECRET', 'b');
    meta = [() => ({ body: {} }), () => ({ body: {} }), () => ({ body: { access_token: 'NEW', expires_in: 100 } })];
    await handleWhatsappCheck(job({ channel_id: CH }));
    expect(db.updateSecret).toHaveBeenCalledWith('s', 'NEW');
    vi.unstubAllEnvs();
  });

  it('a refused login marks the number, a silent Meta does not', async () => {
    meta = [refuse(190)];
    await handleWhatsappCheck(job({ channel_id: CH }));
    expect(patch).toHaveBeenCalledWith('connected_channels', CH, expect.objectContaining({ status: 'expired' }));
    patch.mockClear();
    meta = [() => ({ dead: true })];
    await expect(handleWhatsappCheck(job({ channel_id: CH }))).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
    expect(checkResult(null, null)).toEqual({});
  });
});

describe('how many people a day', () => {
  it('reads what Meta calls a tier', () => {
    const at = (t?: string) => checkResult(null, { whatsapp_business_manager_messaging_limit: t }).waLimit;
    expect([at('TIER_250'), at('TIER_2K'), at('TIER_100K'), at('TIER_UNLIMITED'), at('NEW'), at()]).toEqual(['250', '2000', '100000', 'none', undefined, undefined]);
  });
});

describe('templates', () => {
  const T = { id: 'tpl', values: { 'b:name': 'Ali' }, extra: { choices: ['Yes'] } };
  const stored = { name: 'hello', language: 'en', format: 'named', components: [{ type: 'BODY', text: 'Hi {{name}} there' }] };
  const go = (file?: any) => sendTemplate(job(), 'conv', CH, 'Hi Ali there', T, file, [0, 0]);
  beforeEach(() => {
    db.callRpc.mockImplementation(async (fn: string) => (fn === 'whatsapp_template_start' ? start : null));
    start = { message: MSG, phone: '60111', user: null, template: stored };
  });
  it('goes out with its blanks filled in', async () => {
    meta = [ok];
    await go();
    expect(sent[0].body).toMatchObject({ to: '60111', type: 'template', template: { name: 'hello', components: [{ type: 'body', parameters: [{ parameter_name: 'name', text: 'Ali' }] }] }, biz_opaque_callback_data: MSG });
    expect(db.callRpc.mock.calls[0]).toEqual(['whatsapp_template_start', { p_conversation: 'conv', p_job: 7, p_template: 'tpl', p_text: 'Hi Ali there', p_extra: { choices: ['Yes'] }, p_file: null }]);
    expect(results()).toEqual([['wamid.1', null]]);
  });
  it('sends nothing twice, and nothing the database refused', async () => {
    for (const s of [{ again: true }, { message: MSG, refused: true }, null]) {
      start = s;
      await go();
    }
    expect(sent).toEqual([]);
  });
  it("its file may sit with another number of the team, not another team's", async () => {
    const other = (ws: string) => ({ ...pdf, path: `prod/${ws}/55555555-5555-4555-8555-555555555555/out-1.pdf` });
    start.template = { ...stored, components: [{ type: 'HEADER', format: 'DOCUMENT' }, { type: 'BODY', text: 'Hi {{name}} there' }] };
    store.r2GetObject.mockResolvedValue(Buffer.from('x'));
    meta = [() => ({ body: { id: 'M1' } }), ok];
    await go(other(WS));
    expect(sent[1].body.template.components[0]).toEqual({ type: 'header', parameters: [{ type: 'document', document: { id: 'M1', filename: 'quote.pdf' } }] });
    db.callRpc.mockClear();
    await go(other('99999999-9999-4999-8999-999999999999'));
    expect(results()[0][1]).toMatch(/did not arrive/);
  });
  it('reads the list while one waits, and keeps ours when Meta does not answer', async () => {
    meta = [() => ({ body: { data: [{ id: '1' }] } })];
    await handleWhatsappCheck(job({ channel_id: CH, templates: true }));
    expect(db.callRpc.mock.calls[0]).toEqual(['whatsapp_templates_sync', expect.objectContaining({ p_workspace: WS, p_waba: '777', p_rows: [{ id: '1' }] })]);
    db.callRpc.mockClear();
    meta = [() => ({ dead: true })];
    await handleWhatsappCheck(job({ channel_id: CH, templates: true }));
    expect(db.callRpc).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });
});

it('the error words are the same as in the edge functions', () => {
  const read = (p: string) => readFileSync(join(__dirname, p), 'utf8').replace(/\r\n/g, '\n');
  expect(read('./whatsappErrors.ts')).toBe(read('../../../supabase/functions/_shared/whatsappErrors.ts'));
});

describe('automatic replies', () => {
  const IN = '44444444-4444-4444-8444-444444444444';
  const ok = () => ({ body: { messages: [{ id: 'wamid.1' }] } });
  const reply = (id: string, more: object = {}) => ({ id, on: true, words: [], text: `about ${id}`, choices: [], ...more });
  const config = {
    welcome: reply('welcome', { text: 'Hi {{name}}', choices: [{ id: 'c', title: 'Prices', go: 'price' }] }),
    away: { on: false },
    replies: [reply('price', { words: ['price'] })],
  };
  let m: any;
  let before: any[];
  let auto: any[];
  let answer: any;
  beforeEach(() => {
    m = { id: IN, body: 'hello', sent_at: new Date().toISOString(), source: null, extra: null, conversation_id: 'conv', conversations: { channel_id: CH, platform: 'whatsapp', participant_name: 'Aina Yusof' } };
    before = [];
    auto = [{ config }];
    answer = { message: MSG, phone: '60111' };
    db.callRpc.mockImplementation(async (fn: string) => (fn === 'whatsapp_auto_start' ? answer : null));
    db.rest.mockImplementation(async (p: string) =>
      p.includes('/messages?id=eq.') ? [m] : p.includes('/messages?') ? before : p.includes('/whatsapp_auto?') ? auto : p.includes('/connected_channels?') ? [channel] : []);
  });
  const run = () => handleWhatsappAuto(job({ target_kind: 'whatsapp', target_id: IN }), [0, 0]);
  const calls = (fn: string) => db.callRpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1]);

  it('greets a new chat with buttons, and keeps them on the row', async () => {
    meta = [ok];
    await run();
    expect(calls('whatsapp_auto_start')).toEqual([{ p_incoming: IN, p_job: 7, p_reply: 'welcome', p_text: 'Hi Aina', p_file: null, p_extra: { choices: ['Prices', 'Talk to a person'] } }]);
    expect(sent[0].body).toMatchObject({ to: '60111', type: 'interactive', interactive: { type: 'button', body: { text: 'Hi Aina' } }, biz_opaque_callback_data: MSG });
    expect(results()).toEqual([['wamid.1', null]]);
    expect(calls('whatsapp_auto_stop')).toEqual([]);
  });
  it('says nothing when nothing fits, it is off, too old, or from an import', async () => {
    before = [{ id: 'x' }];
    await run();
    before = [];
    auto = [];
    await run();
    auto = [{ config }];
    m.source = 'import';
    await run();
    m.source = null;
    m.sent_at = new Date(Date.now() - 16 * 60_000).toISOString();
    await run();
    expect(db.callRpc).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });
  it('the database has the last word', async () => {
    for (answer of [{ no: 'quiet' }, { again: true }, null]) await run();
    expect(sent).toHaveLength(0);
  });
  it('asking for a person or to stop counts even when no reply may go out', async () => {
    answer = { no: 'limit' };
    m.body = 'agent';
    await run();
    m.body = 'Stop';
    await run();
    expect(calls('whatsapp_auto_stop').map((c) => c.p_why)).toEqual(['person', 'customer']);
    expect(calls('whatsapp_auto_start').map((c) => [c.p_reply, c.p_extra])).toEqual([['person', {}], ['stop', {}]]);
    expect(sent).toHaveLength(0);
  });
});
