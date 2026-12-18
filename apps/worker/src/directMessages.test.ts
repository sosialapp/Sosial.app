import { afterEach, describe, expect, it, vi } from 'vitest';
import { blueskyAuthorDid, blueskyHandle } from './adapters/bluesky';
import { mastodon, mastodonAcct } from './adapters/mastodon';
import { vk, vkScreenName } from './adapters/vk';
import { facebook } from './adapters/facebook';
import { instagram } from './adapters/instagram';
import { telegram } from './adapters/telegram';
import { commentActionOf, providerCanDmCommenter } from './autoReply';
import { transientSendError } from './sync';

const realFetch = globalThis.fetch;

function stub(handler: (url: string, body: any) => unknown, status = 200) {
  const calls: { url: string; body: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init?: any) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), body });
    return new Response(JSON.stringify(handler(String(url), body)), { status });
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('recipient parsing', () => {
  it('reads the author DID from a Bluesky post URI', () => {
    expect(blueskyAuthorDid('at://did:plc:abc123/app.bsky.feed.post/3kxyz')).toBe('did:plc:abc123');
    expect(blueskyAuthorDid('not-a-uri')).toBeNull();
  });

  it('normalises Bluesky handles', () => {
    expect(blueskyHandle('@Alice.bsky.social')).toBe('alice.bsky.social');
    expect(blueskyHandle('alice')).toBe('alice.bsky.social');
    expect(blueskyHandle('https://bsky.app/profile/bob.example.com')).toBe('bob.example.com');
    expect(blueskyHandle('did:plc:xyz')).toBe('did:plc:xyz');
    expect(blueskyHandle('  ')).toBe('');
  });

  it('normalises Mastodon accounts', () => {
    expect(mastodonAcct('@alice@mastodon.social')).toBe('alice@mastodon.social');
    expect(mastodonAcct('alice')).toBe('alice');
    expect(mastodonAcct('https://fosstodon.org/@bob')).toBe('bob@fosstodon.org');
    expect(mastodonAcct('not a handle!')).toBe('');
  });

  it('normalises VK screen names', () => {
    expect(vkScreenName('https://vk.com/durov')).toBe('durov');
    expect(vkScreenName('@id123')).toBe('id123');
    expect(vkScreenName('bad name')).toBe('');
  });
});

describe('send rules', () => {
  it('retries only network blips', () => {
    expect(transientSendError('HTTP 503 from upstream')).toBe(true);
    expect(transientSendError('fetch failed')).toBe(true);
    expect(transientSendError('Instagram private reply: (#10) outside the allowed window')).toBe(false);
  });

  it('reads the rule action, defaulting to a public reply', () => {
    expect(commentActionOf({})).toBe('reply');
    expect(commentActionOf({ comment_action: 'dm' })).toBe('dm');
    expect(commentActionOf({ comment_action: 'both' })).toBe('both');
    expect(commentActionOf({ comment_action: 'weird' })).toBe('reply');
  });

  it('knows which networks can DM a commenter', () => {
    expect(providerCanDmCommenter('instagram')).toBe(true);
    expect(providerCanDmCommenter('youtube')).toBe(false);
    expect(providerCanDmCommenter('threads')).toBe(false);
  });

  it('never offers to start a Meta DM', () => {
    expect(facebook.startConversation).toBeUndefined();
    expect(instagram.startConversation).toBeUndefined();
    expect(facebook.startUnavailable).toMatch(/wrote to it first/);
  });
});

describe('adapters', () => {
  const ig = { id: 'ch', workspaceId: 'w', provider: 'instagram', externalId: '1789', displayId: '@si.palatao', instanceUrl: null, token: 'tok' };

  it('Instagram comments keep the real author id and handle from from{}', async () => {
    const calls = stub((url) => {
      if (url.includes('/comments')) {
        return {
          data: [
            {
              id: 'c1',
              text: 'Salam',
              timestamp: '2026-12-15T08:16:10+00:00',
              from: { id: '98765', username: 'new_customer' },
              replies: {
                data: [
                  {
                    id: 'r1',
                    text: 'Waalaikumsalam',
                    timestamp: '2026-12-15T08:17:00+00:00',
                    from: { id: '1789', username: 'si.palatao' },
                  },
                ],
              },
            },
          ],
        };
      }
      return { profile_pic: 'https://cdn.example/pic.jpg' };
    });
    const page = await instagram.listComments(ig, 'post-1', null);
    expect(page.items[0]).toMatchObject({
      externalId: 'c1',
      authorName: '@new_customer',
      authorExternalId: '98765',
      isOwn: false,
    });
    expect(page.items[1]).toMatchObject({
      externalId: 'r1',
      parentExternalId: 'c1',
      authorName: '@si.palatao',
      authorExternalId: '1789',
      isOwn: true,
    });
    expect(calls[0].url).toContain('/post-1/comments');
  });

  it('Instagram private reply goes to the comment, not a user id', async () => {
    const calls = stub(() => ({ recipient_id: '55', message_id: 'm1' }));
    const r = await instagram.messageCommenter!(ig, { externalId: 'c-9' }, { text: 'Hi there' });
    expect(calls[0].url).toContain('/1789/messages');
    expect(calls[0].body).toEqual({ recipient: { comment_id: 'c-9' }, message: { text: 'Hi there' } });
    expect(r.externalId).toBe('m1');
    expect(r.conversation).toBeNull();
  });

  it('Telegram needs the author id and files the chat like the webhook does', async () => {
    const tg = { id: 'chan-uuid', workspaceId: 'w', provider: 'telegram', externalId: '-100', instanceUrl: null, token: '123:abc' };
    await expect(telegram.messageCommenter!(tg, { externalId: 'x:1:2' }, { text: 'Hi' })).rejects.toThrow(/does not know who wrote/);
    stub(() => ({ ok: true, result: { message_id: 7, date: 1765700000 } }));
    const r = await telegram.messageCommenter!(tg, { externalId: 'x:1:2', authorExternalId: '4242', authorName: 'Ana' }, { text: 'Hi' });
    expect(r.conversation).toMatchObject({ externalId: 'chan-uuid:4242', participantExternalId: '4242', participantName: 'Ana' });
    await expect(telegram.startConversation!(tg, '@someone', { text: 'Hi' })).rejects.toThrow(/started the bot/);
  });

  it('VK looks up the commenter, then messages them', async () => {
    const acc = { id: 'cv', workspaceId: 'w', provider: 'vk', externalId: '777', instanceUrl: null, token: 'k' };
    const calls = stub((url) => (url.includes('wall.getComment') ? { response: { items: [{ id: 10, from_id: 5 }] } } : { response: 99 }));
    const r = await vk.messageCommenter!(acc, { externalId: '777_40_10' }, { text: 'Hello' });
    expect(calls[0].url).toContain('wall.getComment');
    expect(calls[1].url).toContain('messages.send');
    expect(calls[1].url).toContain('peer_id=5');
    expect(r.conversation).toMatchObject({ externalId: '777_5', participantExternalId: '5' });
  });
});

describe('mentions', () => {
  it('Mastodon keeps mentions, drops replies to our own posts, and moves the cursor', async () => {
    const acc = { id: 'm', workspaceId: 'w', provider: 'mastodon', externalId: '42', instanceUrl: 'mastodon.social', token: 't' };
    const calls = stub(() => [
      { id: '1002', type: 'mention', created_at: '2026-12-14T10:00:00Z', account: { id: '7', acct: 'ana', display_name: 'Ana' },
        status: { id: 's2', content: '<p>Hey @me look</p>', url: 'https://x/s2', in_reply_to_account_id: null, created_at: '2026-12-14T10:00:00Z' } },
      { id: '1001', type: 'mention', account: { id: '8', acct: 'bo' },
        status: { id: 's1', content: '<p>reply</p>', in_reply_to_account_id: '42', created_at: '2026-12-14T09:00:00Z' } },
    ]);
    const page = await mastodon.listMentions!(acc, '1000');
    expect(calls[0].url).toContain('since_id=1000');
    expect(page.items.map((m) => [m.externalId, m.body, m.authorExternalId])).toEqual([['s2', 'Hey @me look', '7']]);
    expect(page.newestId).toBe('1002');
  });

  it('Instagram mentions are read only', async () => {
    expect(instagram.mentionReplyUnavailable).toMatch(/Open it in Instagram/);
  });
});

describe('Mastodon start DM', () => {
  it('finds the new conversation so the inbox can open it at once', async () => {
    const acc = { id: 'm', workspaceId: 'w', provider: 'mastodon', externalId: '42', instanceUrl: 'mastodon.social', token: 't' };
    const calls = stub((url) => {
      if (url.includes('/accounts/lookup')) return { id: '7', acct: 'carol' };
      if (url.includes('/statuses')) return { id: 's9' };
      if (url.includes('/conversations')) {
        return [
          { id: 'c1', last_status: { id: 'old' }, accounts: [{ id: '8', acct: 'bo' }] },
          { id: 'c2', last_status: { id: 's9' }, accounts: [{ id: '7', acct: 'carol', avatar: 'https://a/av.png' }] },
        ];
      }
      return {};
    });
    const res = await mastodon.startConversation!(acc, 'carol@mastodon.social', { text: 'Hi' });
    expect(calls.find((c) => c.url.endsWith('/api/v1/statuses'))?.body).toEqual({ status: '@carol Hi', visibility: 'direct' });
    expect(res.conversation).toEqual({
      externalId: 'c2', participantExternalId: '7', participantName: '@carol', participantAvatar: 'https://a/av.png',
    });
  });
});

describe('Mastodon text', () => {
  it('decodes entities and keeps line breaks', async () => {
    const { mastodonText } = await import('./adapters/mastodon.js');
    expect(mastodonText('<p>Sosial&#39;s <a href="x">@me</a> &amp; you</p><p>line&nbsp;2<br />end &#x1F600;</p>')).toBe("Sosial's @me & you\n\nline 2\nend 😀");
    expect(mastodonText('&bogus; &#0;')).toBe('&bogus; &#0;');
  });
});

describe('Mastodon start DM, filed late', () => {
  it('retries until Mastodon has filed the conversation', async () => {
    vi.useFakeTimers();
    const acc = { id: 'm', workspaceId: 'w', provider: 'mastodon', externalId: '42', instanceUrl: 'mastodon.social', token: 't' };
    let reads = 0;
    stub((url) => {
      if (url.includes('/accounts/lookup')) return { id: '7', acct: 'carol' };
      if (url.includes('/statuses')) return { id: 's10' };
      if (url.includes('/conversations')) {
        reads += 1;
        return reads < 3 ? [] : [{ id: 'c3', last_status: { id: 's10' }, accounts: [{ id: '7', acct: 'carol' }] }];
      }
      return {};
    });
    const p = mastodon.startConversation!(acc, '@carol@mastodon.social', { text: 'Hi' });
    await vi.runAllTimersAsync();
    const res = await p;
    vi.useRealTimers();
    expect(reads).toBe(3);
    expect(res.conversation?.externalId).toBe('c3');
  });
});
