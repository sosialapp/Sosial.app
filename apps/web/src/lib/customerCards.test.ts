import { describe, expect, it } from 'vitest';
import { contactLinks, cardKey, followUpPresets, followUpText, followUpTooLate, needsReply, replyClosed, replyClosesAt, replyUntil, replyWindowNote, toLocalInput } from './customerCards';

const now = new Date(2026, 11, 24, 15, 30); // a Thursday
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

describe('reply window', () => {
  it('knows which networks close', () => {
    expect(replyClosesAt('instagram', ago(1))?.getTime()).toBe(now.getTime() + 23 * 3_600_000);
    expect(replyClosesAt('tiktok_business', ago(1))?.getTime()).toBe(now.getTime() + 47 * 3_600_000);
    expect(replyClosesAt('telegram', ago(1))).toBeNull();
    expect(replyClosesAt('instagram', null)).toBeNull();
  });
  it('marks only waiting chats, and only near the end', () => {
    const c = (h: number, waiting = true, platform = 'instagram') => ({ platform, last_in_at: ago(h), waiting_since: waiting ? ago(h) : null });
    expect(replyWindowNote(c(3), now.getTime())).toBeNull();
    expect(replyWindowNote(c(22.5), now.getTime())).toEqual({ text: '1h 30m left to reply', over: false });
    expect(replyWindowNote(c(23.5), now.getTime())).toEqual({ text: '30m left to reply', over: false });
    expect(replyWindowNote(c(25), now.getTime())).toEqual({ text: 'Reply time is over', over: true });
    expect(replyWindowNote(c(25, false), now.getTime())).toBeNull();
    expect(replyWindowNote(c(25, true, 'telegram'), now.getTime())).toBeNull();
  });
  it('closes the box on WhatsApp only', () => {
    expect(replyClosed('whatsapp', ago(23), now.getTime())).toBeNull();
    expect(replyClosed('whatsapp', ago(24), now.getTime())).toMatch(/24 hours/);
    expect(replyClosed('whatsapp', null, now.getTime())).toMatch(/before you connected/);
    expect(replyClosed('instagram', ago(90), now.getTime())).toBeNull();
    expect(replyUntil('whatsapp', ago(1), now)).toMatch(/^Reply until tomorrow /);
    expect(replyUntil('whatsapp', ago(25), now)).toBeNull();
    expect(replyUntil('telegram', ago(1), now)).toBeNull();
  });
  it('warns when a follow-up is after the window', () => {
    const last = new Date().toISOString();
    const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    expect(followUpTooLate('instagram', last, inHours(2))).toBeNull();
    expect(followUpTooLate('instagram', last, inHours(30))).toMatch(/lets you reply until (today|tomorrow)/);
    expect(followUpTooLate('instagram', inHours(-30), inHours(1))).toContain('no longer');
    expect(followUpTooLate('telegram', last, inHours(300))).toBeNull();
    expect(followUpTooLate('instagram', last, null)).toBeNull();
  });
});

describe('needs reply', () => {
  const at = Date.parse('2026-12-29T12:00:00Z');
  const ago = (min: number) => new Date(at - min * 60_000).toISOString();
  const say = (min: number, platform = 'whatsapp') => needsReply({ platform, last_in_at: ago(min), waiting_since: ago(min) }, at);
  it('says how long someone waits, and stops when the chat closed', () => {
    expect([say(0), say(4), say(125), say(23 * 60)]).toEqual(['Needs reply · now', 'Needs reply · 4m', 'Needs reply · 2h', 'Needs reply · 23h']);
    expect(say(25 * 60)).toBeNull();
    expect(needsReply({ platform: 'whatsapp', last_in_at: ago(5), waiting_since: null }, at)).toBeNull();
  });
});

describe('follow-up times', () => {
  it('offers one hour, tomorrow and Monday at 9', () => {
    const [hour, tomorrow, week] = followUpPresets(now).map((p) => p.at);
    expect(hour.getTime()).toBe(now.getTime() + 3_600_000);
    expect(tomorrow).toEqual(new Date(2026, 11, 25, 9));
    expect(week).toEqual(new Date(2026, 11, 28, 9));
  });
  it('next week is never today', () => {
    expect(followUpPresets(new Date(2026, 11, 28, 8))[2].at).toEqual(new Date(2027, 0, 4, 9));
    expect(followUpPresets(new Date(2026, 11, 27, 8))[2].at).toEqual(new Date(2026, 11, 28, 9));
  });
  it('reads naturally', () => {
    expect(followUpText(new Date(2026, 11, 24, 18).toISOString(), now)).toMatch(/^Today /);
    expect(followUpText(new Date(2026, 11, 25, 9).toISOString(), now)).toMatch(/^Tomorrow /);
    expect(followUpText(new Date(2026, 11, 23, 9).toISOString(), now)).toMatch(/^Yesterday /);
  });
  it('fills the date field in local time', () => {
    expect(toLocalInput(new Date(2026, 0, 5, 9, 7))).toBe('2026-01-05T09:07');
  });
});

it('keys a card on the channel and the person', () => {
  expect(cardKey({ channel_id: 'c', customer_key: 'p' })).toBe('c:p');
});

describe('contactLinks (p380)', () => {
  const card = { channel_id: null, customer_key: 'link:1', email: 'a+b@mail.com', phone: null };
  it('offers what we know', () => {
    expect(contactLinks(card, 'link')).toEqual([{ kind: 'email', label: 'a+b@mail.com', href: 'mailto:a%2Bb@mail.com' }]);
    expect(contactLinks({ ...card, phone: '60123456789', email: null }, 'link').map((c) => c.href)).toEqual(['https://wa.me/60123456789']);
    expect(contactLinks({ ...card, channel_id: 'c', customer_key: '60123456789', email: null }, 'whatsapp').map((c) => c.label)).toEqual(['+60123456789']);
    expect(contactLinks({ ...card, customer_key: '12345678', email: null }, 'instagram')).toEqual([]);
  });
});
