import { describe, expect, it } from 'vitest';
import { cardKey, followUpPresets, followUpText, followUpTooLate, replyClosesAt, replyWindowNote, toLocalInput } from './customerCards';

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
