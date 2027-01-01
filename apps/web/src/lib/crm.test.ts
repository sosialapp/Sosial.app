import { describe, expect, it } from 'vitest';
import { addTags, boardLine, boardTime, cameFrom, chatHref, CURRENCIES, currencyForCountry, daysIn, dealNumbers, linkText, money, moneyWith, moveOnBoard, otherMoney, parseAmount, personHref, quietDeals, saidText, shortTime, sum, toCustomer, toDeal, unpaidOrders, type BoardRow, type CustomerRow, type Deal, type PeopleBoard, type DealStage } from './crm';

const stages: DealStage[] = [{ id: 'n', name: 'New', kind: 'open' }, { id: 'w', name: 'Won', kind: 'won' }, { id: 'l', name: 'Lost', kind: 'lost' }];
const now = new Date(2026, 11, 29, 10);
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const deal = (over: Partial<Deal>): Deal => ({
  id: 'd', stage_id: 'n', title: 'x', value: 10, assigned_to: null, created_by: null, stage_at: ago(0), closed_at: null, created_at: ago(0),
  card_id: null, conversation_id: null, channel_id: null, platform: null, person_name: null, person_avatar: null, heat: null, ...over,
});

describe('board of customers', () => {
  const row = (over: Partial<BoardRow>): BoardRow => ({ channel_id: 'c', customer_key: 'a', stage: 'new', heat: 4, value: 100, conversation_id: 'v', stage_at: ago(1), line: 'How much?', line_file: null, line_out: false, line_at: ago(0), phone: null, ...over }) as BoardRow;
  it('shows the last line and since when', () => {
    expect(boardLine(row({}))).toBe('How much?');
    expect(boardLine(row({ line_out: true, line: 'Noted' }))).toBe('You: Noted');
    expect(boardLine(row({ line: '', line_file: 'image' }))).toBe('Photo');
    expect(boardLine(row({ conversation_id: null, phone: '60123' }))).toBe('+60123');
    const when = (iso: string) => (iso === ago(1) ? '1d' : '8h');
    expect(boardTime(row({}), when)).toBe('In New · 1d · they wrote 8h ago');
    expect(boardTime(row({ stage_at: null }), when)).toBe('They wrote 8h ago');
    expect(boardTime(row({ line_out: true }), () => 'now')).toBe('In New · now · you replied just now');
  });
  it('keeps the time short on a small card', () => {
    expect(shortTime(row({}), () => '8h')).toBe('8h ago');
    expect(shortTime(row({}), () => 'now')).toBe('Just now');
    expect(shortTime(row({}), () => '2 Nov')).toBe('2 Nov');
    expect(shortTime(row({ conversation_id: null }), () => '8h')).toBe('Never wrote');
    const link = { kind: 'form' as const, text: 'Work with me', at: '2026-12-30' };
    expect(shortTime(row({ conversation_id: null, link }), () => '8h')).toBe('8h ago');
    expect(boardLine(row({ conversation_id: null, link }))).toBe('Filled in Work with me');
    expect(boardLine(row({ conversation_id: null, link: { ...link, text: ' ' } }))).toBe('Filled in your form');
    expect(boardLine(row({ conversation_id: null, link: { ...link, kind: 'order', text: 'E-book' } }))).toBe('Bought E-book');
    expect(boardTime(row({ conversation_id: null, stage_at: null, link }), () => '8h')).toBe('Filled in your form 8h ago');
  });
  it('says where a customer came from, and what someone sent', () => {
    expect(cameFrom({ campaign: 'Raya sale', conversation_id: 'c', platform: 'whatsapp' }, 'WhatsApp')).toBe('Raya sale, campaign');
    expect(cameFrom({ campaign: null, conversation_id: 'c', platform: 'instagram' }, 'Instagram')).toBe('Instagram');
    expect(cameFrom({ campaign: null, conversation_id: null, platform: 'whatsapp' }, 'WhatsApp')).toBe('Your list');
    expect(cameFrom({ campaign: null, conversation_id: 'c', platform: 'whatsapp', source: 'link' }, 'WhatsApp')).toBe('Link page');
    expect([saidText(' Hi ', null), saidText('', 'audio'), saidText('gone', 'deleted'), saidText(null, null)]).toEqual(['Hi', 'Voice message', '', '']);
  });
  it('moves a card right away', () => {
    const a = row({});
    const b: PeopleBoard = { total: 2, promo: 0, stages: { new: { total: 2, value: 150, rows: [a, row({ customer_key: 'b', value: 50 })] } } };
    const to = moveOnBoard(b, a, 'contacted');
    expect([to.stages.new!.total, to.stages.new!.value, to.stages.contacted!.total, to.stages.contacted!.value]).toEqual([1, 50, 1, 100]);
    const won = moveOnBoard(b, a, 'customer').stages.customer!;
    expect([won.value, won.rows[0].value, won.rows[0].heat]).toEqual([0, null, null]);
  });
});

describe('money', () => {
  it('shows the local sign, and cents only when there are some', () => {
    expect(money(1400, 'myr')).toBe('RM 1,400');
    expect(money(1400.5, 'myr')).toBe('RM 1,400.50');
    expect(money(20, 'usd')).toBe('$20');
    expect(money(1500000, 'vnd')).toBe('₫1,500,000');
  });
  it('reads typed amounts', () => {
    expect(parseAmount(' 1,400.50 ')).toBe(1400.5);
    expect(parseAmount('')).toBe(0);
    for (const bad of ['-5', 'abc', '1.234', '1e9', '1234567890123']) expect(parseAmount(bad), bad).toBeNull();
  });
  it('adds up without rounding noise', () => expect(sum([{ value: 0.1 }, { value: 0.2 }])).toBe(0.3));
  it('guesses the currency from the country, and only ones on the list', () => {
    expect(currencyForCountry('my')).toBe('myr');
    expect(currencyForCountry(null)).toBe('usd');
    expect(currencyForCountry('ZZ')).toBe('usd');
    for (const c of ['MY', 'SG', 'DE', 'BR', 'AE']) expect(CURRENCIES).toContain(currencyForCountry(c));
  });
});

describe('deals', () => {
  it('counts open deals, and what was won this month only', () => {
    const list = [deal({}), deal({ value: 5.5 }), deal({ stage_id: 'w', value: 100, closed_at: ago(2) }), deal({ stage_id: 'w', value: 900, closed_at: ago(30) }), deal({ stage_id: 'l', value: 7, closed_at: ago(1) })];
    expect(dealNumbers(list, stages, now)).toEqual({ open: 2, openValue: 15.5, won: 1, wonValue: 100, other: [] });
    expect(dealNumbers([deal({ stage_id: 'w', value: 0, amount: 12, currency: 'usd', closed_at: ago(2) })], stages, now, 'myr').other).toEqual([{ currency: 'usd', amount: 12 }]);
  });
  it('finds open deals that sat still for a week, longest first', () => {
    const list = [deal({ id: 'a', stage_at: ago(6) }), deal({ id: 'b', stage_at: ago(8) }), deal({ id: 'c', stage_at: ago(20) }), deal({ id: 'd', stage_id: 'w', stage_at: ago(20) })];
    expect(quietDeals(list, stages, now.getTime()).map((d) => d.id)).toEqual(['c', 'b']);
  });
  it('says how long', () => expect([0, 1, 12].map((d) => daysIn(ago(d), now.getTime()))).toEqual(['today', '1 day', '12 days']));
  it('opens the chat, or the card of someone who never wrote', () => {
    expect(personHref({ conversation_id: 'c', card_id: 'k' })).toBe('/crm/chats?chat=c&card=1');
    expect(personHref({ conversation_id: null, card_id: 'k' })).toBe('/crm/leads?person=k');
  });
  it('turns text numbers into numbers', () => {
    expect(toDeal(deal({ value: '12.50' as unknown as number })).value).toBe(12.5);
    expect(toCustomer({ open_deals: '2', open_value: '3.10', won_value: '0' } as unknown as CustomerRow)).toMatchObject({ open_deals: 2, open_value: 3.1, won_value: 0 });
  });
});

describe('tags', () => {
  it('splits on commas, skips doubles, keeps the first spelling', () => {
    expect(addTags(['VIP'], ' vip, Gift ,, gift')).toEqual(['VIP', 'Gift']);
    expect(addTags([], 'x'.repeat(40))).toEqual(['x'.repeat(24)]);
    expect(addTags([], 'a,b,c,d,e,f,g,h,i,j,k,l')).toHaveLength(10);
  });
});

it('opens a chat, with the card when asked', () => {
  expect(chatHref('c1')).toBe('/crm/chats?chat=c1');
  expect(chatHref('c1', true)).toBe('/crm/chats?chat=c1&card=1');
});

describe('link page sales (p380)', () => {
  it('keeps other currencies apart from the total', () => {
    const list = [{ amount: 12, currency: 'usd' }, { amount: 0.5, currency: 'usd' }, { amount: 9, currency: 'myr' }, { amount: null, currency: null }];
    expect(otherMoney(list, 'myr')).toEqual([{ currency: 'usd', amount: 12.5 }]);
    expect(moneyWith(50, 'myr', [{ currency: 'usd', amount: 12.5 }])).toBe('RM 50 + $12.50');
    expect(moneyWith(0, 'myr', [{ currency: 'usd', amount: 12 }])).toBe('$12');
    expect(moneyWith(0, 'myr', [])).toBe('RM 0');
  });
});

describe('orders from a shop', () => {
  const at = Date.parse('2026-12-30T12:00:00Z');
  const order = (id: string, hours: number, over: Partial<Deal> = {}) => deal({ id, order_ref: id, created_at: new Date(at - hours * 3_600_000).toISOString(), ...over });
  it('asks to follow up an unpaid order after an hour, for a week', () => {
    const list = [order('just', 0.5), order('two', 2), order('day', 24), order('old', 24 * 8), order('paid', 3, { stage_id: 'w' }), order('byhand', 3, { order_ref: null })];
    expect(unpaidOrders(list, stages, at).map((d) => d.id)).toEqual(['two', 'day']);
  });
  it('does not call them quiet sales too', () => {
    expect(quietDeals([order('x', 24 * 9, { stage_at: new Date(at - 9 * 86_400_000).toISOString() })], stages, at)).toEqual([]);
  });
  it('says what they did', () => {
    expect(linkText({ kind: 'unpaid', text: 'Mug x2' })).toBe('Not paid yet: Mug x2');
    expect(linkText({ kind: 'cancelled', text: 'Mug' })).toBe('Cancelled: Mug');
  });
});
