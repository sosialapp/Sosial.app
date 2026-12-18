import { describe, expect, it } from 'vitest';
import { channelInfo, readRuleCards, ruleTextProblem } from './ruleCards';

const ch = (id: string, provider: string) => {
  const c = { id, provider, handle: id, display_name: null, status: 'connected' };
  return { ...c, ...channelInfo(c) };
};
const channels = [ch('ig', 'instagram'), ch('th', 'threads'), ch('yt', 'youtube')];
const known = 'Send the menu https://kedai.my/menu, set is RM25';
const rule = {
  name: 'Menu', channels: [1, 2], scope: 'comments', keywords: ['menu'], comment_action: 'both',
  reply_text: 'Sent you a DM {{first_name}}!', dm_text: 'Here is our menu: https://kedai.my/menu', delay_seconds: 30,
};

describe('readRuleCards', () => {
  it('makes one dry-run card per channel that can do it', () => {
    const r = readRuleCards({ rules: [rule] }, channels, known);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0].rule).toMatchObject({ channel_id: 'ig', comment_action: 'both', dry_run: true, enabled: true, keywords: ['menu'] });
    expect(r.dropped).toEqual([expect.stringMatching(/Threads.*can't DM people who comment/)]);
  });
  it('drops links in public replies, invented links and prices, unknown tags', () => {
    const one = (o: Record<string, unknown>) => readRuleCards({ rules: [{ ...rule, channels: [1], ...o }] }, channels, known).dropped[0] ?? '';
    expect(one({ reply_text: 'Menu: https://kedai.my/menu' })).toMatch(/public reply would contain a link/);
    expect(one({ dm_text: 'https://kedai.my/order' })).toMatch(/address you did not give/);
    expect(one({ dm_text: 'Only RM20 today' })).toMatch(/amount you did not give/);
    expect(one({ reply_text: 'Hi {{city}}' })).toMatch(/tag/);
    expect(one({ keywords: [] })).toMatch(/keyword/);
  });
  it('ignores channel numbers that do not exist and passes the question on', () => {
    const r = readRuleCards({ rules: [{ ...rule, channels: [9, 'x'] }], question: 'Which link?' }, channels, known);
    expect(r).toMatchObject({ cards: [], question: 'Which link?', dropped: ['Menu: no channel picked.'] });
    expect(readRuleCards(null, channels, known)).toEqual({ cards: [], question: '', dropped: [] });
  });
  it('allows the price and link that were given', () => {
    expect(ruleTextProblem('Set is RM 25.00, menu at https://kedai.my/menu/', known, false)).toBeNull();
  });
});
