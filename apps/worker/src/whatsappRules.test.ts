import { describe, expect, it, vi } from 'vitest';

vi.mock('./logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), err: vi.fn() }));

import { choicesOf, configProblem, fillText, isOpen, metaMessage, newConfig, pickReply, readConfig, type AutoConfig, type Said } from './whatsappRules';

const one = (id: string, more: object = {}) => ({ id, on: true, words: [], match: 'word', text: `about ${id}`, file: null, choices: [], menu: '', ...more });
const pdf = { type: 'document', mime: 'application/pdf', name: 'menu.pdf', size: 9, path: 'prod/w/c/out-1.pdf', media_id: '1', state: 'ready' };
const cfg = (more: object = {}): AutoConfig => readConfig({
  zone: 'Asia/Kuala_Lumpur',
  welcome: one('welcome', { choices: [{ id: 'c1', title: 'Prices', go: 'price' }] }),
  away: one('away'),
  replies: [one('price', { words: ['price', 'how much'] }), one('hidden'), one('off', { on: false, words: ['secret'] })],
  ...more,
});
// Tuesday 29 December 2026, noon in Kuala Lumpur.
const NOON = new Date('2026-12-29T04:00:00Z');
const NIGHT = new Date('2026-12-29T14:00:00Z');
const said = (text: string, more: Partial<Said> = {}): Said => ({ text, isNew: false, awaySent: false, now: NOON, ...more });
const got = (c: AutoConfig, s: Said) => {
  const p = pickReply(c, s);
  return p.do === 'reply' ? p.reply.id : p.do;
};

describe('which reply a message gets', () => {
  it('greets only a new chat', () => {
    expect(got(cfg(), said('hello', { isNew: true }))).toBe('welcome');
    expect(got(cfg(), said('hello'))).toBe('nothing');
  });
  it('a word wins over the greeting and over being closed', () => {
    expect(got(cfg(), said('How much is it?', { isNew: true, now: NIGHT }))).toBe('price');
    expect(got(cfg(), said('priceless'))).toBe('nothing');
    expect(got(cfg(), said('secret'))).toBe('nothing');
  });
  it('says we are closed instead of the greeting, and not again too soon', () => {
    expect(got(cfg(), said('hello', { isNew: true, now: NIGHT }))).toBe('away');
    expect(got(cfg(), said('hello', { isNew: true, now: NIGHT, awaySent: true }))).toBe('nothing');
  });
  it('follows a button, also when it is typed', () => {
    expect(got(cfg(), said('Prices', { press: 'a:welcome:c1' }))).toBe('price');
    expect(got(cfg(), said('prices'))).toBe('price');
    expect(got(cfg(), said('Talk to a person', { press: 'a:welcome:person' }))).toBe('person');
  });
  it('an old button that leads nowhere is read as words', () => {
    expect(got(cfg(), said('Price', { press: 'a:gone:c9' }))).toBe('price');
    expect(got(cfg(), said('Other', { press: 'a:gone:c9' }))).toBe('nothing');
    expect(got(cfg(), said('Stop', { press: 'x' }))).toBe('nothing');
  });
  it('a person and stop always work', () => {
    const c = cfg({ person: { words: [], text: '', label: '' } });
    expect(got(c, said('I want an agent please'))).toBe('person');
    expect(got(c, said(' STOP '))).toBe('stop');
    expect(got(c, said('do not stop'))).toBe('nothing');
  });
});

describe('opening hours', () => {
  const h = (from: string, to: string) => ({ zone: 'Asia/Kuala_Lumpur', hours: [null, [from, to], null, null, null, null, null] as any });
  const at = (iso: string) => new Date(`${iso}+08:00`);
  it('uses the number\'s own time zone', () => {
    expect(isOpen(h('09:00', '18:00'), at('2026-12-29T09:00:00'))).toBe(true);
    expect(isOpen(h('09:00', '18:00'), at('2026-12-29T18:00:00'))).toBe(false);
    expect(isOpen(h('09:00', '18:00'), at('2026-12-30T10:00:00'))).toBe(false);
  });
  it('goes past midnight, and the same time twice is all day', () => {
    expect(isOpen(h('18:00', '02:00'), at('2026-12-30T01:59:00'))).toBe(true);
    expect(isOpen(h('18:00', '02:00'), at('2026-12-30T02:00:00'))).toBe(false);
    expect(isOpen(h('18:00', '02:00'), at('2026-12-29T01:00:00'))).toBe(false);
    expect(isOpen(h('00:00', '00:00'), at('2026-12-29T23:59:00'))).toBe(true);
  });
});

describe('what goes out', () => {
  it('fills in the name, and reads well without one', () => {
    expect(fillText('Hi {{name}}, hello', 'Aina Yusof')).toBe('Hi Aina, hello');
    for (const n of [null, '', 'WhatsApp user', '+60123', '@aina']) expect(fillText('Hi {{name}}, hello', n)).toBe('Hi, hello');
    expect(fillText('{{ name }}', '$&')).toBe('$&');
  });
  it('every menu ends with a person, and loses what leads nowhere', () => {
    const c = cfg({ welcome: one('welcome', { choices: [{ id: 'a', title: 'Prices', go: 'price' }, { id: 'b', title: 'Lost', go: 'nope' }, { id: 'c', title: 'Off', go: 'off' }] }) });
    expect(choicesOf(c, c.welcome)).toEqual([{ id: 'a:welcome:a', title: 'Prices' }, { id: 'a:welcome:person', title: 'Talk to a person' }]);
    expect(choicesOf(c, c.replies[0])).toEqual([]);
  });
  it('three choices are buttons, more are a list', () => {
    const ch = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `${i}`, title: `T${i}` }));
    const b: any = metaMessage('Hi', ch(3), 'Menu', pdf as any, 'M1');
    expect(b.interactive).toMatchObject({ type: 'button', header: { type: 'document', document: { id: 'M1', filename: 'menu.pdf' } }, body: { text: 'Hi' } });
    expect(b.interactive.action.buttons[2]).toEqual({ type: 'reply', reply: { id: '2', title: 'T2' } });
    const l: any = metaMessage('Hi', ch(4), 'Menu', pdf as any, 'M1');
    expect(l.interactive).toEqual({ type: 'list', body: { text: 'Hi' }, action: { button: 'Menu', sections: [{ title: 'Menu', rows: ch(4) }] } });
  });
  it('without choices it is a text or a file', () => {
    expect(metaMessage('Hi', [], '')).toEqual({ type: 'text', text: { body: 'Hi' } });
    expect(metaMessage('Hi', [], '', pdf as any, 'M1')).toEqual({ type: 'document', document: { id: 'M1', filename: 'menu.pdf', caption: 'Hi' } });
    expect(metaMessage('Hi', [], '', { type: 'audio', name: 'a' }, 'M1')).toEqual({ type: 'audio', audio: { id: 'M1' } });
  });
});

describe('what was stored', () => {
  it('rubbish becomes safe settings', () => {
    for (const v of [null, 5, 'x', [], { replies: 'x', hours: [1], person: 3, quiet: -4, limit: 'a', zone: 'Mars/Here', welcome: { choices: [null, { title: 'A' }] } }]) {
      const c = readConfig(v, 'Asia/Kuala_Lumpur');
      expect(c.zone).toBe('Asia/Kuala_Lumpur');
      expect(c.hours).toHaveLength(7);
      expect(c.person.words.length).toBeGreaterThan(0);
      expect([c.quiet >= 1, c.limit, c.paid]).toEqual([true, 1000, false]);
    }
  });
  it('keeps what is good and cuts what Meta would refuse', () => {
    const c = cfg({ replies: [one('price', { words: ['A', 'a', ' '], text: 'x'.repeat(3000), choices: [{ id: '1', title: 'y'.repeat(50), go: 'price' }] }), one('price'), one('welcome'), one('')] });
    expect(c.replies.map((r) => [r.id, r.words, r.text.length, r.choices[0].title.length])).toEqual([['price', ['A'], 1024, 20]]);
    expect(readConfig(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(readConfig(newConfig('Asia/Tokyo'))).toEqual(newConfig('Asia/Tokyo'));
  });
  it('says what is wrong before saving', () => {
    const c = cfg();
    expect(configProblem(c)).toBeNull();
    expect(configProblem(newConfig())).toBeNull();
    const w = (more: object) => configProblem({ ...c, welcome: { ...c.welcome, ...more } });
    const ch = (...t: string[]) => t.map((title, i) => ({ id: `${i}`, title, go: 'price' }));
    expect(w({ text: ' ', choices: [] })?.text).toMatch(/Write a message/);
    expect(w({ choices: ch('A', 'a') })?.text).toMatch(/same name/);
    expect(w({ choices: ch('talk to a person') })?.text).toMatch(/same name/);
    expect(w({ choices: [{ id: '1', title: 'Lost', go: '' }] })?.text).toMatch(/"Lost"/);
    expect(w({ choices: [{ id: '1', title: 'Quiet', go: 'off' }] })?.text).toMatch(/switched off/);
    expect(configProblem(readConfig({ ...c, replies: [one('price', { text: '' })] }))?.at).toBe('price');
    expect(w({ file: pdf, choices: ch('A', 'B') })).toBeNull();
    expect(w({ file: pdf, choices: ch('A', 'B', 'C') })?.text).toMatch(/2 buttons/);
    expect(w({ on: false, text: '' })?.text).toBeUndefined();
    expect(configProblem({ ...c, hours: Array(7).fill(['00:00', '00:00']) })?.at).toBe('away');
  });
});
