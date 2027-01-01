import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchesWhatsapp, canAskHistory, costText, fileHref, fileKind, freeText, historyText, problemOf, readSignup, saveName, setupSteps, sizeText, whenReady, type WhatsappNumber } from './whatsapp';
import { whatsappOpenTo } from './whatsappServer';

const n: WhatsappNumber = {
  id: 'c', phoneId: '1', name: 'Shop', phone: '+60 1', status: 'connected', error: null, month: '2026-12', freeUsed: 640, charged: 0, cost: 0, currency: 'MYR',
  onPhone: true, card: false, verified: 'not_verified', health: null, firstAt: null, history: null, historyPercent: null, wabaId: '7',
};

describe('the page', () => {
  it('ticks what is done', () => {
    expect(setupSteps(n).map((s) => s.done)).toEqual([true, false, false, false]);
    expect(setupSteps({ ...n, card: true, verified: 'verified', firstAt: 'x' }).every((s) => s.done)).toBe(true);
    expect(setupSteps({ ...n, verified: 'pending' })[2].note).toMatch(/checking/);
  });
  it('says what is wrong, and when connecting again helps', () => {
    expect(problemOf(n)).toBeNull();
    expect(problemOf({ ...n, status: 'expired', error: 'Why.' })).toEqual({ text: 'Why.', reconnect: true });
    expect(problemOf({ ...n, health: { state: 'BLOCKED', why: 'Policy.' } })).toEqual({ text: 'Policy.', reconnect: false });
    expect(problemOf({ ...n, health: { state: 'LIMITED' } })).toBeNull();
  });
  it('reads out the numbers', () => {
    expect(freeText({ freeUsed: 1000 })).toBe('1,000 of 1,000 free replies used');
    expect(costText(0, 'USD')).toBe('$0');
    expect(costText(0.004, 'USD')).toBe('less than $0.01');
    expect(costText(12.345, 'USD')).toBe('$12.35');
    expect(historyText({ ...n, history: 'importing', historyPercent: 40 })).toContain('40%');
    expect(historyText({ ...n, onPhone: false })).toBeNull();
    expect(historyText(n)).toContain('did not come in');
    expect([null, 'failed', 'waiting', 'importing', 'done', 'declined', 'none'].map((history) => canAskHistory({ ...n, history }))).toEqual([true, true, false, false, false, false, false]);
    expect([canAskHistory({ ...n, onPhone: false }), canAskHistory({ ...n, status: 'expired' })]).toEqual([false, false]);
  });
});

describe("Meta's window", () => {
  const ev = (event: string, data: object) => JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event, data });
  it('takes the ids only from Facebook', () => {
    const done = ev('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', { waba_id: '123456' });
    expect(readSignup('https://www.facebook.com', done)).toEqual({ kind: 'finish', wabaId: '123456', phoneId: undefined });
    for (const o of ['https://facebook.com.evil.com', 'https://evilfacebook.com', 'http://www.facebook.com', 'null']) expect(readSignup(o, done)).toBeNull();
  });
  it('knows a cancel, an error and noise', () => {
    expect(readSignup('https://www.facebook.com', ev('CANCEL', { current_step: 'X' }))).toEqual({ kind: 'cancel' });
    expect(readSignup('https://www.facebook.com', ev('CANCEL', { error_message: 'Number in use.' }))).toEqual({ kind: 'error', error: 'Number in use.' });
    expect(readSignup('https://www.facebook.com', 'cb=1&x')).toBeNull();
    expect(readSignup('https://www.facebook.com', ev('FINISH', { waba_id: 'abc' }))?.wabaId).toBeUndefined();
  });
});

it('files', () => {
  expect(fileHref('m 1', { media_id: '9' })).toBe('/api/crm/file?message=m%201&file=9');
  expect(fileHref('m 1', { media_id: '9' }, true)).toBe('/api/crm/file?message=m%201&file=9&save=1');
  expect(saveName({ type: 'document', name: 'quote.pdf', path: 'a/9.pdf' }, '2026-12-29T05:30:13Z')).toBe('quote.pdf');
  expect(saveName({ type: 'image', path: 'a/9.jpg' }, '2026-12-29T05:30:13Z')).toBe('whatsapp-photo-2026-12-29.jpg');
  expect([sizeText(0), sizeText(300), sizeText(2_500_000)]).toEqual(['', '1 KB', '2.4 MB']);
  expect([fileKind({ type: 'audio', voice: true }), fileKind({ url: 'x' })]).toEqual(['Voice message', 'Attachment']);
});

describe('who sees it', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('testers only, until it opens', () => {
    const me = { email: 'Me@x.com', email_confirmed_at: 'x' };
    vi.stubEnv('WHATSAPP_OPEN', '');
    vi.stubEnv('WHATSAPP_TESTERS', '');
    expect(whatsappOpenTo(me)).toBe(false);
    vi.stubEnv('WHATSAPP_TESTERS', 'a@b.com, me@x.com');
    expect(whatsappOpenTo(me)).toBe(true);
    expect(whatsappOpenTo({ ...me, email_confirmed_at: null })).toBe(false);
    vi.stubEnv('WHATSAPP_OPEN', '1');
    expect(whatsappOpenTo(null)).toBe(true);
  });
});

describe("Meta's script", () => {
  it('waits for the real one and skips the stand-in', async () => {
    let fb: { __buffer?: object; name: string } = { __buffer: {}, name: 'stand-in' };
    setTimeout(() => (fb = { name: 'real' }), 15);
    expect((await whenReady(() => (fb.__buffer ? null : fb), 50, 5))?.name).toBe('real');
  });
  it('gives up in the end', async () => {
    expect(await whenReady(() => null, 3, 1)).toBeNull();
  });
});

describe('the card on the Channels page', () => {
  const numbers = [{ name: 'Bloom', phone: '+60 12-345 6789' }];
  it('is found by its name, the shop or the number', () => {
    for (const q of ['', ' whats', 'business', 'bloom', '012345', '+60 12', '345 67']) expect([q, matchesWhatsapp(numbers, q)]).toEqual([q, true]);
  });
  it('stays out of other searches', () => {
    for (const q of ['tiktok', '999', 'web3']) expect(matchesWhatsapp(numbers, q)).toBe(false);
  });
});
