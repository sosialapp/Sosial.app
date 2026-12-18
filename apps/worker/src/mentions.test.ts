import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyMentionText,
  blueskyMentionFacets,
  handleFits,
  instagramUserTags,
  mastodonMention,
  normalizeHandle,
  parseTagInput,
  parseTags,
  planMentions,
  resolveBlueskyDid,
  resolveBlueskyDids,
  resolveDiscordUserId,
  resolveLinkedInOrg,
  resolveVkMention,
  tagBehaviour,
  utf8Length,
  type FetchLike,
} from './mentions';

const tags = (...h: string[]) => h.map((handle) => ({ handle }));

/** A fetch stub answering by URL substring; records every call. */
function stub(routes: [string, unknown][]): FetchLike & { calls: { url: string; init?: any }[] } {
  const calls: { url: string; init?: any }[] = [];
  const fn = (async (url: string, init?: any) => {
    calls.push({ url, init });
    const hit = routes.find(([k]) => url.includes(k) || (init?.body ?? '').includes(k));
    if (!hit) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => hit[1] };
  }) as FetchLike & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

describe('normalizeHandle', () => {
  it('strips @ and trailing punctuation', () => {
    expect(normalizeHandle('@alice')).toBe('alice');
    expect(normalizeHandle(' alice, ')).toBe('alice');
    expect(normalizeHandle('@alice.')).toBe('alice');
  });
  it('reads profile URLs', () => {
    expect(normalizeHandle('https://www.instagram.com/alice/')).toBe('alice');
    expect(normalizeHandle('https://x.com/alice?s=20')).toBe('alice');
    expect(normalizeHandle('tiktok.com/@alice')).toBe('alice');
    expect(normalizeHandle('https://bsky.app/profile/alice.bsky.social')).toBe('alice.bsky.social');
    expect(normalizeHandle('https://mastodon.social/@alice')).toBe('alice@mastodon.social');
    expect(normalizeHandle('https://www.linkedin.com/company/acme-inc/')).toBe('acme-inc');
    expect(normalizeHandle('https://vk.com/durov')).toBe('durov');
  });
  it('keeps fediverse, URN and Discord forms', () => {
    expect(normalizeHandle('@alice@Mastodon.Social')).toBe('alice@mastodon.social');
    expect(normalizeHandle('urn:li:organization:1337')).toBe('urn:li:organization:1337');
    expect(normalizeHandle('<@!123456789012>')).toBe('123456789012');
  });
  it('rejects junk', () => {
    expect(normalizeHandle('')).toBe('');
    expect(normalizeHandle('@')).toBe('');
    expect(normalizeHandle('hello world')).toBe('');
    expect(normalizeHandle('a@b')).toBe('');
  });
});

describe('parseTagInput / parseTags', () => {
  it('splits, normalizes and dedupes', () => {
    expect(parseTagInput('@alice, bob;@Alice  mastodon.social/@carol')).toEqual(['alice', 'bob', 'carol@mastodon.social']);
  });
  it('caps at 20', () => {
    expect(parseTagInput(Array.from({ length: 30 }, (_, i) => `u${i}`).join(' '))).toHaveLength(20);
  });
  it('reads strings and objects, clamps positions', () => {
    expect(parseTags(['@alice', { handle: 'bob', x: 2, y: '0.25' }, { username: 'carol', x: 0.1 }, 5, null])).toEqual([
      { handle: 'alice' },
      { handle: 'bob', x: 1, y: 0.25 },
      { handle: 'carol' },
      { handle: '5' },
    ]);
    expect(parseTags('alice')).toEqual([]);
  });
});

describe('tagBehaviour', () => {
  it('maps every connected provider', () => {
    expect(tagBehaviour('instagram')).toBe('photo');
    for (const p of ['x', 'threads', 'telegram', 'mastodon', 'bluesky', 'vk', 'discord']) expect(tagBehaviour(p)).toBe('link');
    expect(tagBehaviour('linkedin')).toBe('org');
    for (const p of ['youtube', 'tiktok', 'pinterest', 'facebook']) expect(tagBehaviour(p)).toBe('plain');
    for (const p of ['wordpress', 'ghost', 'devto', 'hashnode', 'gmb', 'nope']) expect(tagBehaviour(p)).toBe('none');
  });
});

describe('planMentions', () => {
  it('X, Threads and Telegram use plain @handle; misfits stay unlinked', () => {
    expect(planMentions('x', tags('alice', 'alice.bsky.social')).tags).toEqual([
      { handle: 'alice', kind: 'link', text: '@alice' },
      { handle: 'alice.bsky.social', kind: 'plain', text: 'alice.bsky.social' },
    ]);
    expect(planMentions('threads', tags('al.ice')).tags[0]).toEqual({ handle: 'al.ice', kind: 'link', text: '@al.ice' });
    expect(planMentions('telegram', tags('ab')).tags[0].kind).toBe('plain');
  });
  it('Mastodon adds the instance', () => {
    expect(planMentions('mastodon', tags('alice', 'bob@fosstodon.org'), { instanceHost: 'https://mastodon.social/' }).tags.map((t) => t.text)).toEqual([
      '@alice@mastodon.social',
      '@bob@fosstodon.org',
    ]);
    expect(mastodonMention('alice')).toBe('@alice');
  });
  it('Bluesky uses full handles', () => {
    expect(planMentions('bluesky', tags('alice', 'Bob.example.com')).tags.map((t) => t.text)).toEqual(['@alice.bsky.social', '@bob.example.com']);
  });
  it('Instagram photo-tags fitting names and drops the rest', () => {
    expect(planMentions('instagram', tags('alice', 'bob@mastodon.social')).tags).toEqual([
      { handle: 'alice', kind: 'photo', text: null },
      { handle: 'bob@mastodon.social', kind: 'skip', text: null },
    ]);
  });
  it('LinkedIn plans org mentions with an escaped fallback', () => {
    expect(planMentions('linkedin', tags('acme')).tags[0]).toEqual({ handle: 'acme', kind: 'org', text: '\\@acme' });
  });
  it('Discord ids link straight away', () => {
    expect(planMentions('discord', tags('123456789')).tags[0].text).toBe('<@123456789>');
  });
  it('plain and unused networks', () => {
    expect(planMentions('facebook', tags('alice')).tags[0]).toEqual({ handle: 'alice', kind: 'plain', text: '@alice' });
    expect(planMentions('wordpress', tags('alice')).tags[0]).toEqual({ handle: 'alice', kind: 'skip', text: null });
  });
  it('handleFits knows each network', () => {
    expect(handleFits('x', 'way_too_long_for_x_handles')).toBe(false);
    expect(handleFits('instagram', 'a.b_c')).toBe(true);
    expect(handleFits('youtube', 'anything')).toBe(true);
  });
});

describe('applyMentionText', () => {
  it('appends tags the caption does not mention', () => {
    expect(applyMentionText('Hello world  ', planMentions('x', tags('alice', 'bob')))).toBe('Hello world\n\n@alice @bob');
    expect(applyMentionText('', planMentions('x', tags('alice')))).toBe('@alice');
  });
  it('rewrites a tag already written in place, without touching longer names', () => {
    const plan = planMentions('mastodon', tags('al'), { instanceHost: 'mastodon.social' });
    expect(applyMentionText('Thanks @al and @alice!', plan)).toBe('Thanks @al@mastodon.social and @alice!');
    expect(applyMentionText('mail al@x.com', plan)).toBe('mail al@x.com\n\n@al@mastodon.social');
  });
  it('is case-insensitive and leaves existing full forms alone', () => {
    expect(applyMentionText('Hi @Alice', planMentions('x', tags('alice')))).toBe('Hi @alice');
    const bsky = planMentions('bluesky', tags('alice.bsky.social'));
    expect(applyMentionText('Hi @alice.bsky.social', bsky)).toBe('Hi @alice.bsky.social');
  });
  it('uses resolved forms and is safe with $ in replacements', () => {
    const plan = planMentions('vk', tags('durov'));
    expect(applyMentionText('Hi @durov', plan, { durov: '[id1|Pavel $1]' })).toBe('Hi [id1|Pavel $1]');
  });
  it('does nothing for photo tags and unused networks', () => {
    expect(applyMentionText('Hi', planMentions('instagram', tags('alice')))).toBe('Hi');
    expect(applyMentionText('Hi', planMentions('ghost', tags('alice')))).toBe('Hi');
  });
});

describe('instagramUserTags', () => {
  it('centres one tag, spreads several, keeps explicit positions', () => {
    expect(instagramUserTags(tags('alice'))).toEqual([{ username: 'alice', x: 0.5, y: 0.5 }]);
    expect(instagramUserTags([...tags('a', 'b', 'c'), { handle: 'd', x: 0.1, y: 0.9 }])).toEqual([
      { username: 'a', x: 0.5, y: 0.3 },
      { username: 'b', x: 0.5, y: 0.433 },
      { username: 'c', x: 0.5, y: 0.567 },
      { username: 'd', x: 0.1, y: 0.9 },
    ]);
  });
  it('drops positions for reels and stories, skips misfits', () => {
    expect(instagramUserTags(tags('alice', 'x@y.org'), false)).toEqual([{ username: 'alice' }]);
  });
});

describe('blueskyMentionFacets', () => {
  it('uses UTF-8 byte offsets', () => {
    const text = 'Café ☕ with @alice.bsky.social and @nobody.bsky.social';
    const facets = blueskyMentionFacets(text, { 'alice.bsky.social': 'did:plc:alice' });
    expect(facets).toHaveLength(1);
    const start = utf8Length('Café ☕ with ');
    expect(start).toBe(Buffer.byteLength('Café ☕ with '));
    expect(facets[0]).toEqual({
      index: { byteStart: start, byteEnd: start + Buffer.byteLength('@alice.bsky.social') },
      features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:alice' }],
    });
  });
  it('ignores emails and counts astral characters as 4 bytes', () => {
    expect(blueskyMentionFacets('me@alice.bsky.social', { 'alice.bsky.social': 'did:plc:a' })).toEqual([]);
    expect(utf8Length('😀')).toBe(4);
    const f = blueskyMentionFacets('😀 (@a.bsky.social)', { 'a.bsky.social': 'did:plc:a' });
    expect(f[0].index).toEqual({ byteStart: 6, byteEnd: 6 + 14 });
  });
});

describe('resolvers', () => {
  it('Bluesky handle to DID', async () => {
    const f = stub([['handle=alice.bsky.social', { did: 'did:plc:abc' }]]);
    expect(await resolveBlueskyDid('alice', f)).toBe('did:plc:abc');
    expect(f.calls[0].url).toBe('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=alice.bsky.social');
    expect(await resolveBlueskyDid('ghost', f)).toBeNull();
    const dids = await resolveBlueskyDids(planMentions('bluesky', tags('alice', 'ghost', 'x@y.org')), f, 'https://pds.example');
    expect(dids).toEqual({ 'alice.bsky.social': 'did:plc:abc' });
  });
  it('Bluesky survives a throwing fetch', async () => {
    const boom = (async () => {
      throw new Error('offline');
    }) as FetchLike;
    expect(await resolveBlueskyDid('alice', boom)).toBeNull();
  });
  it('LinkedIn org by vanity name and by id; people stay null', async () => {
    const f = stub([
      ['vanityName=acme', { elements: [{ id: 42, localizedName: 'Acme [Inc]' }] }],
      ['/rest/organizations/7', { id: 7, localizedName: 'Seven' }],
    ]);
    expect(await resolveLinkedInOrg('acme', f, { Authorization: 'Bearer t' })).toBe('@[Acme Inc](urn:li:organization:42)');
    expect(f.calls[0].init.headers).toEqual({ Authorization: 'Bearer t' });
    expect(await resolveLinkedInOrg('urn:li:organization:7', f, {})).toBe('@[Seven](urn:li:organization:7)');
    expect(await resolveLinkedInOrg('jane-doe', f, {})).toBeNull();
  });
  it('VK users and communities', async () => {
    const f = stub([
      ['screen_name=durov', { response: { type: 'user', object_id: 1 } }],
      ['screen_name=apiclub', { response: { type: 'group', object_id: 99 } }],
      ['user_ids=1', { response: [{ id: 1, first_name: 'Pavel', last_name: 'Durov' }] }],
      ['group_id=99', { response: { groups: [{ id: 99, name: 'API | Club' }] } }],
      ['user_ids=5', { response: [{ id: 5, first_name: 'Ivan' }] }],
    ]);
    expect(await resolveVkMention('durov', 'tok', f)).toBe('[id1|Pavel Durov]');
    expect(await resolveVkMention('apiclub', 'tok', f)).toBe('[club99|API Club]');
    expect(await resolveVkMention('id5', 'tok', f)).toBe('[id5|Ivan]');
    expect(await resolveVkMention('nobody', 'tok', f)).toBeNull();
    expect(f.calls[0].init.body).toContain('access_token=tok');
  });
  it('Discord ids pass through, names search the guild', async () => {
    const f = stub([['members/search?query=alice', [{ user: { id: '555', username: 'alice2' } }, { user: { id: '777', username: 'Alice' } }]]]);
    expect(await resolveDiscordUserId('123456', 'bot', null, f)).toBe('123456');
    expect(await resolveDiscordUserId('alice', 'bot', null, f)).toBeNull();
    expect(await resolveDiscordUserId('alice', 'bot', 'g1', f)).toBe('777');
    expect(f.calls[0].init.headers).toEqual({ Authorization: 'Bot bot' });
    expect(await resolveDiscordUserId('bob', 'bot', 'g1', f)).toBeNull();
  });
});
