import { describe, expect, it } from 'vitest';
import { autoText } from './whatsapp';
import { newConfig, pickReply, readConfig } from './whatsappRules';

/** The rules themselves are tested in apps/worker/src/whatsappRules.test.ts; here only that they work in the browser's copy. */
describe('automatic replies on the page', () => {
  it('a number that never saved starts with a welcome message', () => {
    const c = readConfig(null, 'Asia/Kuala_Lumpur');
    expect(c).toEqual(newConfig('Asia/Kuala_Lumpur'));
    expect(pickReply(c, { text: 'hi', isNew: true, awaySent: false, now: new Date() })).toMatchObject({ do: 'reply', reply: { id: 'welcome' } });
  });
  it('says why a chat is quiet, and what the button does', () => {
    expect(autoText({ state: 'off' }, 'Aina')).toBeNull();
    expect(autoText({ state: 'on' }, 'Aina')?.button).toBe('Stop here');
    expect(autoText({ state: 'person' }, 'Aina')?.text).toBe('Aina wants to talk to a person. Automatic replies are stopped.');
    expect(autoText({ state: 'customer' }, null)?.text).toBe('This customer asked for no automatic replies.');
    expect(autoText({ state: 'quiet', until: new Date(Date.now() + 3_600_000).toISOString() }, 'Aina')?.text).toMatch(/until .*\d/);
    expect(autoText({ state: 'quiet', until: new Date(Date.now() + 9e10).toISOString() }, 'Aina')?.text).toBe('A person answered, so automatic replies are quiet.');
  });
});
