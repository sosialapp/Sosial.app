import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetupNeeded } from './http';
import { flattenVkComments, parseVkCommentId, toVkConversation, toVkMessage, vk, vkPeople, VK_MESSAGES_SETUP } from './vk';

const realFetch = globalThis.fetch;

const account = {
  id: 'cv', workspaceId: 'w1', provider: 'vk', externalId: '777',
  instanceUrl: 'https://vk.com/club777', displayId: 'Club', metadata: { vkConfirmation: 'abc' }, token: 'vk-key',
};

function stub(handler: (url: string) => unknown) {
  const urls: string[] = [];
  globalThis.fetch = vi.fn(async (url: any) => {
    urls.push(String(url));
    return new Response(JSON.stringify(handler(String(url))), { status: 200 });
  }) as typeof fetch;
  return urls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('vk adapter', () => {
  it('flattens wall comments with thread replies, names and our own replies', () => {
    const resp = {
      items: [{
        id: 10, from_id: 5, date: 1764583200, text: 'Hello',
        thread: { count: 2, items: [
          { id: 11, from_id: -777, date: 1764586800, text: 'Hi back', reply_to_comment: 10 },
          { id: 12, from_id: 6, date: 1764590400, text: 'Me too', reply_to_comment: 11 },
        ] },
      }, { id: 13, deleted: true }],
      profiles: [{ id: 5, first_name: 'Ivan', last_name: 'P', photo_100: 'https://img/ivan' }, { id: 6, first_name: 'Olga' }],
      groups: [{ id: 777, name: 'Club', photo_100: 'https://img/club' }],
    };
    const rows = flattenVkComments(resp, '777', '40');
    expect(rows.map((r) => [r.externalId, r.parentExternalId, r.authorName, r.isOwn])).toEqual([
      ['777_40_10', null, 'Ivan P', false],
      ['777_40_11', '777_40_10', 'Club', true],
      ['777_40_12', '777_40_11', 'Olga', false],
    ]);
    expect(rows[0]).toMatchObject({ authorAvatar: 'https://img/ivan', body: 'Hello', createdAt: '2025-12-01T10:00:00.000Z' });
  });

  it('parses stored comment ids', () => {
    expect(parseVkCommentId('777_40_11')).toEqual({ gid: '777', postId: '40', commentId: '11' });
    expect(() => parseVkCommentId('11')).toThrow(/refresh/);
  });

  it('normalizes conversations and messages, community-scoped', () => {
    const people = vkPeople({ profiles: [{ id: 5, first_name: 'Ivan', last_name: 'P' }] });
    expect(toVkConversation({ conversation: { peer: { id: 5 }, unread_count: 2 }, last_message: { date: 1764583200 } }, '777', people)).toEqual({
      externalId: '777_5', participantExternalId: '5', participantName: 'Ivan P', participantAvatar: null,
      lastMessageAt: '2025-12-01T10:00:00.000Z', unreadCount: 2,
    });
    expect(toVkMessage({ id: 90, from_id: 5, out: 0, text: 'q', date: 1764583200, attachments: [
      { type: 'photo', photo: { sizes: [{ url: 'small', width: 75 }, { url: 'big', width: 604 }] } },
    ] }, '777')).toEqual({ externalId: '90', direction: 'in', body: 'q', attachments: [{ url: 'big' }], sentAt: '2025-12-01T10:00:00.000Z' });
    expect(toVkMessage({ id: 91, from_id: -777, text: 'a', date: 1 }, '777').direction).toBe('out');
  });

  it('missing messages permission becomes a plain setup step', async () => {
    stub(() => ({ error: { error_code: 15, error_msg: 'Access denied: no access to call this method' } }));
    const err = await vk.listConversations(account, null).catch((e) => e);
    expect(err).toBeInstanceOf(SetupNeeded);
    expect(err.message).toBe(VK_MESSAGES_SETUP);
  });

  it('replies on the wall as the community', async () => {
    const urls = stub(() => ({ response: { comment_id: 99 } }));
    const res = await vk.replyToComment(account, '777_40_11', { text: 'Thanks' });
    const q = new URL(urls[0]).searchParams;
    expect(urls[0]).toContain('/wall.createComment?');
    expect([q.get('owner_id'), q.get('post_id'), q.get('from_group'), q.get('reply_to_comment'), q.get('message')]).toEqual(['-777', '40', '777', '11', 'Thanks']);
    expect(res.externalId).toBe('777_40_99');
  });

  it('sends a community message to the conversation peer', async () => {
    const urls = stub(() => ({ response: 321 }));
    const res = await vk.sendMessage(account, '777_5', { text: 'Hello' }, null);
    const q = new URL(urls[0]).searchParams;
    expect([q.get('group_id'), q.get('peer_id'), q.get('message')]).toEqual(['777', '5', 'Hello']);
    expect(Number(q.get('random_id'))).toBeGreaterThanOrEqual(0);
    expect(res.externalId).toBe('321');
  });
});
