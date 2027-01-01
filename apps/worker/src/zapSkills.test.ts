import { describe, expect, it } from 'vitest';
import {
  POST_NETWORKS, bestSlot, factProblem, factsText, hasLink, hasPlaceholder, maskPersonal, measuredLines, pickExamples,
  postSamples, postsPerWeek, readPost, sameText, spellingSamples, trackable, unknownAmount, unknownUrl, urlsIn, withoutZapPosts, zonedToUtc, type VoiceSources,
} from './zapSkills';

const SITE = 'https://social.example.com';

describe('maskPersonal', () => {
  it('removes contact details and the person', () => {
    expect(maskPersonal('Hi Sarah Tan, call +60 12-345 6789 or mail sarah.tan@mail.com, order 884213, see https://x.co/a @sarah_t', 'Sarah Tan'))
      .toBe('Hi [name], call [phone] or mail [email], order [number], see [link] [handle]');
  });
  it('keeps prices, times and other words', () => {
    expect(maskPersonal('RM1200, open 10.00 - 12.00, 3 left for Saraha', 'Sara')).toBe('RM1200, open 10.00 - 12.00, 3 left for Saraha');
    expect(maskPersonal('Instagram user asked', 'Instagram user')).toBe('Instagram user asked');
  });
});

const r = (id: string, said: string, asked = 'Hello there', person: string | null = null) =>
  ({ id, channel_id: 'c1', said, asked, said_at: `2026-12-0${id.length}T00:00:00Z`, person });
const c = (id: string, said: string, score = 0) =>
  ({ id, channel_id: 'c1', provider: 'threads', said, said_at: '2026-12-01T00:00:00Z', score });
const src = (o: Partial<VoiceSources>): VoiceSources => ({ dms: [], comments: [], captions: [], automated: [], ...o });

describe('pickExamples', () => {
  it('learns the person, never what Sosial sent by itself', () => {
    const got = pickExamples(src({
      dms: [
        r('a', 'Thanks for asking! Our price list is here'),
        r('bb', 'ya still got 2 left'),
        r('ccc', 'Testing messages. You can ignore this.'),
        r('dddd', 'ok'),
      ],
      automated: ['Thanks for asking! Our price list is here, {{name}}', 'OK'],
    }));
    expect(got.map((e) => e.said)).toEqual(['ya still got 2 left']);
  });
  it('keeps the same answer at most twice, and skips one that is only removed details', () => {
    const got = pickExamples(src({ comments: [r('1', 'yes'), r('2', 'Yes'), r('3', 'yes'), r('4', 'https://a.com/x')] }));
    expect(got.map((e) => e.said)).toEqual(['yes', 'Yes']);
  });
  it('strips the footer, fixes entities and drops reposts', () => {
    const got = pickExamples(src({ captions: [
      c('1', 'My wallet is practicing patience with mixed results. #relatable\n\nSchedule with ⚡Sosial'),
      c('2', 'My wallet is practicing patience with mixed results. relatable Schedule with ⚡Sosial'),
      c('3', 'Tom &amp; Jerry explain how compound interest works', 9),
    ] }));
    expect(got.map((e) => e.said)).toEqual(['My wallet is practicing patience with mixed results. #relatable', 'Tom & Jerry explain how compound interest works']);
  });
  it('survives an empty account', () => {
    expect(pickExamples({} as VoiceSources)).toEqual([]);
    expect(measuredLines([])).toMatch(/No replies to learn from yet/);
  });
});

describe('how the owner spells', () => {
  it('counts their own posts and replies, never what Sosial or Zap wrote', () => {
    const all = src({
      captions: [c('1', 'aku rasa harini mcm panas je'), c('2', 'Zap wrote this one\n\nSchedule with ⚡Sosial'), c('3', 'Aku rasa harini mcm panas je')],
      comments: [r('4', 'sbb mahal'), r('5', 'Thanks for asking!')],
      automated: ['Thanks for asking!'],
    });
    expect(spellingSamples(withoutZapPosts(all, ['Zap wrote this one']))).toEqual([
      { scope: 'threads', text: 'aku rasa harini mcm panas je' }, { scope: 'replies', text: 'sbb mahal' },
    ]);
    expect(spellingSamples({} as VoiceSources)).toEqual([]);
  });
  it('shows Zap their own posts on that network, newest first and the best ones too', () => {
    const post = (n: number, provider = 'threads', score = 0) => ({ provider, said: `post ${n}`, score, said_at: `2026-12-${String(n).padStart(2, '0')}` });
    const got = postSamples([post(1, 'threads', 99), ...Array.from({ length: 12 }, (_, i) => post(i + 5)), post(20, 'facebook')], ['threads', 'linkedin']);
    expect(Object.keys(got)).toEqual(['threads']);
    expect(got.threads).toHaveLength(8);
    expect(got.threads[0]).toBe('post 16');
    expect(got.threads).toContain('post 1');
  });
});

describe('sameText', () => {
  it('spots a repost but not two short or different texts', () => {
    expect(sameText('The carousel looks perfect until one tiny typo', 'The carousel looks perfect until one tiny typo appears')).toBe(true);
    expect(sameText('Good morning all', 'Good evening all')).toBe(false);
    expect(sameText('', '')).toBe(false);
  });
});

const facts = factsText([
  { handle: 'kedai', title: 'Kedai Ali', bio: 'Nasi lemak since 1990', blocks: [
    { kind: 'product', title: 'Family set', price: 'RM25.00', url: 'https://kedai.my/family' },
    { kind: 'faq', faq: [{ q: 'Open on Sunday?', a: 'Yes, 8 to 2' }, { q: '', a: 'x' }] },
    { kind: 'map', place: 'Bangi' }, { kind: 'link', title: 'No address' },
  ] },
  { form_code: 'abc', title: 'Your name here', blocks: [] },
], SITE);

describe('facts', () => {
  it('turns link pages into lines', () => {
    expect(facts).toContain('Link page "Kedai Ali": https://social.example.com/@kedai');
    expect(facts).toContain('Product: Family set. Price: RM25.00. Link: https://kedai.my/family');
    expect(facts).toContain('Q: Open on Sunday? A: Yes, 8 to 2');
    expect(facts).toContain('Form page: https://social.example.com/f/abc');
    expect(facts).not.toContain('No address');
    expect(factsText(null, SITE)).toBe('');
  });
  it('finds addresses, and not emails or sentence ends', () => {
    expect(urlsIn('See https://kedai.my/family. Or kedai.my, mail a@b.com. Ok.Then')).toEqual(['https://kedai.my/family', 'kedai.my']);
  });
  it('refuses an address that is not in the facts', () => {
    expect(unknownUrl('Order at https://www.kedai.my/family/', facts)).toBeNull();
    expect(unknownUrl('We are on kedai.my', facts)).toBeNull();
    expect(unknownUrl('Order at https://kedai.my/buy', facts)).toBe('https://kedai.my/buy');
    expect(unknownUrl('Go to evil.com', facts)).toBe('evil.com');
  });
  it('refuses a price or discount that is not in the facts', () => {
    expect(unknownAmount('It is RM 25', facts)).toBeNull();
    expect(unknownAmount('It is RM30', facts)).toBe('RM30');
    expect(unknownAmount('Get 20% off', facts)).toBe('20%');
    expect(unknownAmount('We have 3 tables at 8', facts)).toBeNull();
  });
  it('keeps links out of public replies and blanks out of everything', () => {
    expect(factProblem('Here: https://kedai.my/family', facts, true)).toMatch(/public/);
    expect(factProblem('Here: https://kedai.my/family', facts, false)).toBeNull();
    expect(factProblem('Hi [name]!', facts, true)).toMatch(/blank/);
    expect(hasPlaceholder('Hi {{first_name}}')).toBe(true);
    expect(hasLink('We are kedai.my')).toBe(false);
  });
  it('tracks real links once, and not a short link again', () => {
    expect(trackable('https://kedai.my/family and https://kedai.my/family, https://social.example.com/s/abcdefg, kedai.my', SITE)).toEqual(['https://kedai.my/family']);
  });
});

describe('when to post', () => {
  it('converts local time, across a clock change too', () => {
    expect(zonedToUtc('2026-12-18', 9, 30, 'Asia/Kuala_Lumpur').toISOString()).toBe('2026-12-18T01:30:00.000Z');
    expect(zonedToUtc('2026-07-01', 9, 0, 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(zonedToUtc('2026-11-01', 9, 0, 'America/New_York').toISOString()).toBe('2026-11-01T14:00:00.000Z');
  });
  it('uses the hour that does best, not one lucky post or the middle of the night', () => {
    const cells = [
      { d: 5, h: 19, r: 1.6, n: 8 }, { d: 1, h: 10, r: 0.8, n: 20 },
      { d: 2, h: 14, r: 40, n: 1 }, { d: 5, h: 3, r: 3, n: 30 },
    ];
    const s = bestSlot('2026-12-18', 'UTC', cells, 'w1');
    expect(s).toMatchObject({ hour: 19, learned: true });
    expect(s.at.toISOString().slice(0, 13)).toBe('2026-12-18T19');
  });
  it('falls back to a usual hour, the same one every time, at spread-out minutes', () => {
    const a = bestSlot('2026-12-18', 'UTC', [], 'w1');
    expect(a.learned).toBe(false);
    expect([9, 12, 17, 20]).toContain(a.hour);
    expect(bestSlot('2026-12-18', 'UTC', [], 'w1').at).toEqual(a.at);
    expect(new Set(Array.from({ length: 20 }, (_, i) => bestSlot('2026-12-18', 'UTC', [], `w${i}`).at.getUTCMinutes())).size).toBeGreaterThan(10);
  });
  it('reads the weekly goal', () => {
    expect(postsPerWeek({})).toBe(5);
    expect(postsPerWeek({ posts_per_week: 3 })).toBe(3);
    expect(postsPerWeek({ posts_per_week: 0 })).toBe(0);
    expect(postsPerWeek({ posts_per_week: 99 })).toBe(7);
  });
});

describe('readPost', () => {
  const n = (p: string) => POST_NETWORKS[p];
  const ctx = {
    networks: [n('threads'), n('bluesky'), n('instagram')], media: [{ kind: 'image' }, { kind: 'video' }], noteCount: 2,
    recent: ['We open early on Sunday for the breakfast crowd, come hungry'], known: facts, bannedWords: ['cheap'],
  };
  const good = 'Sunday is for slow mornings and a second cup.';
  it('keeps good captions and says why others went', () => {
    const p = readPost({ action: 'post', topic: 'Sunday', reason: 'Why', notes: [2, 9, 'x'], media: null,
      captions: { threads: good, bluesky: 'a'.repeat(301), instagram: good, x: 'sneaky' } }, ctx);
    expect(p.ok && p.post).toMatchObject({
      captions: { threads: good }, notes: [1], media: null,
      dropped: { bluesky: 'Over 300 characters.', instagram: 'Needs a photo or video.' },
    });
  });
  it('lets Instagram in with a photo, and keeps a video off VK', () => {
    const p = readPost({ action: 'post', media: 1, captions: { instagram: good } }, ctx);
    expect(p.ok && p.post).toMatchObject({ media: 0, captions: { instagram: good } });
    expect(readPost({ action: 'post', media: 2, captions: { vk: good } }, { ...ctx, networks: [n('vk')] }).ok).toBe(false);
  });
  it('drops invented prices, banned words, unknown links and repeats', () => {
    const one = (t: string) => readPost({ action: 'post', captions: { threads: t } }, ctx);
    expect(one('Family set now RM10')).toMatchObject({ ok: false, reason: expect.stringMatching(/amount/) });
    expect(one('So cheap')).toMatchObject({ ok: false, reason: expect.stringMatching(/banned/) });
    expect(one('Order at https://bit.ly/zzz')).toMatchObject({ ok: false, reason: expect.stringMatching(/address/) });
    expect(one('We open early on Sunday for the breakfast crowd, so come hungry')).toMatchObject({ ok: false, reason: expect.stringMatching(/Repeats/) });
  });
  it('accepts "nothing" and refuses anything off the menu', () => {
    expect(readPost({ action: 'nothing', reason: 'No news' }, ctx)).toEqual({ ok: false, nothing: true, reason: 'No news' });
    expect(readPost({ action: 'publish', captions: { threads: good } }, ctx)).toMatchObject({ ok: false, nothing: false });
    expect(readPost(null, ctx).ok).toBe(false);
  });
  it('never drafts for X or shared communities', () => {
    for (const p of ['x', 'reddit', 'discord', 'slack', 'youtube', 'pinterest']) expect(POST_NETWORKS[p]).toBeUndefined();
  });
});
