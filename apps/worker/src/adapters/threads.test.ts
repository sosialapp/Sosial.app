import { afterEach, describe, expect, it, vi } from 'vitest';
import { threads } from './threads';

const realFetch = globalThis.fetch;

const account = {
  id: 'c9', workspaceId: 'w1', provider: 'threads', externalId: '900',
  instanceUrl: null, displayId: '@sosial', token: 'th-token',
};

function stubRoutes(handler: (url: string, init: any) => [unknown, number?]) {
  const calls: { url: string; init: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    const [payload, status = 200] = handler(String(url), init);
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('threads adapter', () => {
  it('is comments-only', () => {
    expect(threads.capabilities()).toEqual({
      inbox: false, comments: true, hideComment: false, deleteComment: false,
    });
  });

  it('keeps our own replies as is_own and roots replies to the post', async () => {
    stubRoutes((url) =>
      url.includes('/me?')
        ? [{ id: '900', username: 'sosial' }]
        : [{
            data: [
              {
                id: 'r_fan',
                text: 'love this',
                timestamp: '2026-10-22T10:00:00+0000',
                username: 'fan',
                profile_picture_url: 'https://cdn.example/fan.jpg',
                replied_to: { id: 'p1' },
                has_replies: false,
              },
              {
                id: 'r_own',
                text: 'thanks!',
                timestamp: '2026-10-22T10:05:00+0000',
                username: 'sosial',
                replied_to: { id: 'r_fan' },
                has_replies: false,
              },
            ],
          }],
    );
    const page = await threads.listComments(account, 'p1', null);
    expect(page.items.map((c) => c.externalId)).toEqual(['r_fan', 'r_own']);
    expect(page.items[0]).toMatchObject({
      parentExternalId: null,
      authorName: '@fan',
      authorAvatar: 'https://cdn.example/fan.jpg',
      body: 'love this',
      createdAt: '2026-10-22T10:00:00.000Z',
      isOwn: false,
    });
    expect(page.items[1]).toMatchObject({
      parentExternalId: 'r_fan',
      authorName: '@sosial',
      isOwn: true,
    });
  });

  it('walks one level down for replies to replies', async () => {
    const calls = stubRoutes((url) => {
      if (url.includes('/me?')) return [{ id: '900', username: 'sosial' }];
      if (url.includes('/r_fan/replies')) {
        return [{
          data: [{
            id: 'r_deep',
            text: 'deep reply',
            timestamp: '2026-10-22T10:10:00+0000',
            username: 'other',
            replied_to: { id: 'r_fan' },
            has_replies: false,
          }],
        }];
      }
      return [{
        data: [{
          id: 'r_fan',
          text: 'love this',
          timestamp: '2026-10-22T10:00:00+0000',
          username: 'fan',
          replied_to: { id: 'p1' },
          has_replies: true,
        }],
      }];
    });
    const page = await threads.listComments(account, 'p1', null);
    expect(page.items.map((c) => c.externalId)).toEqual(['r_fan', 'r_deep']);
    expect(page.items[1]).toMatchObject({ parentExternalId: 'r_fan', body: 'deep reply' });
    expect(calls.some((c) => c.url.includes('/p1/replies'))).toBe(true);
  });

  it('enumerates own threads with the post context the inbox shows', async () => {
    stubRoutes((url) => url.includes('/900/replies') ? [{ data: [] }] : [{
      data: [
        {
          id: 'p1',
          has_replies: true,
          text: 'Launch day',
          permalink: 'https://www.threads.net/post/p1',
          timestamp: '2026-10-22T10:00:00+0000',
          media_type: 'VIDEO',
          thumbnail_url: 'https://cdn.example/p1.jpg',
        },
        { id: 'p2', has_replies: false },
      ],
    }]);
    await expect(threads.listOwnPosts?.(account, 10)).resolves.toEqual([
      {
        externalId: 'p1',
        commentCount: 1,
        url: 'https://www.threads.net/post/p1',
        text: 'Launch day',
        thumbnail: 'https://cdn.example/p1.jpg',
        postedAt: '2026-10-22T10:00:00.000Z',
        mediaKind: 'video',
      },
      {
        externalId: 'p2',
        commentCount: 0,
        url: null,
        text: null,
        thumbnail: null,
        postedAt: null,
        mediaKind: 'text',
      },
    ]);
  });

  it('also sweeps our answered replies on other people\'s posts', async () => {
    const calls = stubRoutes((url) => {
      if (url.includes('/900/replies')) {
        return [{
          data: [
            // Answered, on someone else's post: swept.
            {
              id: 'r1', has_replies: true, text: 'Great tip, thanks',
              permalink: 'https://www.threads.net/post/r1',
              timestamp: '2026-12-12T09:00:00+0000', root_post: { id: 'theirs' },
            },
            // Nobody answered: skipped.
            { id: 'r2', has_replies: false, text: 'Nice', root_post: { id: 'theirs2' } },
            // Under our own post: that post's sweep already reads it.
            { id: 'r3', has_replies: true, text: 'Thanks all', root_post: { id: 'p1' } },
          ],
        }];
      }
      return [{ data: [{ id: 'p1', has_replies: true, text: 'Launch day' }] }];
    });
    const own = await threads.listOwnPosts?.(account, 10);
    expect(own?.map((p) => p.externalId)).toEqual(['p1', 'r1']);
    expect(own?.[1]).toMatchObject({
      commentCount: 1,
      url: 'https://www.threads.net/post/r1',
      text: 'Your reply: Great tip, thanks',
      postedAt: '2026-12-12T09:00:00.000Z',
    });
    expect(calls.some((c) => c.url.includes('/900/replies'))).toBe(true);
  });

  it('keeps our own posts when the replies read fails', async () => {
    stubRoutes((url) => url.includes('/900/replies')
      ? [{ error: { message: 'nope' } }, 400]
      : [{ data: [{ id: 'p1', has_replies: true }] }]);
    const own = await threads.listOwnPosts?.(account, 10);
    expect(own?.map((p) => p.externalId)).toEqual(['p1']);
  });

  it('roots answers to our reply at the top of its thread', async () => {
    stubRoutes(() => [{
      data: [{
        id: 'a1', text: 'Glad it helped', username: 'fan',
        timestamp: '2026-12-12T10:00:00+0000', replied_to: { id: 'r1' }, has_replies: false,
      }],
    }]);
    const page = await threads.listComments(account, 'r1', null);
    expect(page.items[0]).toMatchObject({ externalId: 'a1', parentExternalId: null, isOwn: false });
  });

  it('replies through a TEXT container with reply_to_id, then publishes', async () => {
    const calls = stubRoutes((url) => {
      if (url.includes('/threads_publish')) return [{ id: 'r_new' }];
      if (url.includes('fields=status')) return [{ status: 'FINISHED' }];
      return [{ id: 'container_1' }];
    });
    const res = await threads.replyToComment(account, 'r_fan', { text: 'thanks!' });
    expect(res.externalId).toBe('r_new');
    const container = calls.find((c) => c.url.includes('/900/threads?'));
    expect(container?.url).toContain('media_type=TEXT');
    expect(container?.url).toContain('reply_to_id=r_fan');
    expect(container?.url).toContain('text=thanks!');
    expect(calls.some((c) => c.url.includes('threads_publish?creation_id=container_1'))).toBe(true);
  });

  it('refuses replies over 500 characters before calling the API', async () => {
    stubRoutes(() => [{}]);
    await expect(
      threads.replyToComment(account, 'r_fan', { text: 'x'.repeat(501) }),
    ).rejects.toThrow(/limited to 500/);
  });
});
