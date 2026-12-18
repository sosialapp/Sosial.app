import { afterEach, describe, expect, it, vi } from 'vitest';
import { MissingScope } from './http';
import { flattenHashnodeComments, hashnode } from './hashnode';

const realFetch = globalThis.fetch;

const account = {
  id: 'ch', workspaceId: 'w1', provider: 'hashnode', externalId: 'pub1',
  instanceUrl: 'https://blog.hashnode.dev', displayId: null,
  metadata: { publicationId: 'pub1', hashnodeUserId: 'me' }, token: 'pat',
};

function stub(payload: unknown, status = 200) {
  const calls: any[] = [];
  globalThis.fetch = vi.fn(async (_url: any, init: any) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify(payload), { status });
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('hashnode adapter', () => {
  it('flattens comments and their replies, replies keyed under the comment', () => {
    const rows = flattenHashnodeComments({
      edges: [{
        node: {
          id: 'c1', dateAdded: '2026-12-01T10:00:00Z', content: { markdown: 'Nice **one**' },
          author: { id: 'u1', name: 'Lin', profilePicture: 'https://img/lin' },
          replies: { edges: [{ node: { id: 'r1', dateAdded: '2026-12-01T12:00:00Z', content: { markdown: 'Thanks' }, author: { id: 'me', username: 'sosial' } } }] },
        },
      }],
    }, account);
    expect(rows).toEqual([
      { externalId: 'c1', parentExternalId: null, authorName: 'Lin', authorAvatar: 'https://img/lin', body: 'Nice **one**', createdAt: '2026-12-01T10:00:00.000Z', isOwn: false },
      { externalId: 'c1:r1', parentExternalId: 'c1', authorName: 'sosial', authorAvatar: null, body: 'Thanks', createdAt: '2026-12-01T12:00:00.000Z', isOwn: true },
    ]);
  });

  it('pages with the GraphQL cursor', async () => {
    stub({ data: { post: { comments: { edges: [], pageInfo: { hasNextPage: true, endCursor: 'abc' } } } } });
    expect((await hashnode.listComments(account, 'p1', null)).cursor).toBe('abc');
  });

  it('answers a reply on its comment (Hashnode threads are two deep)', async () => {
    const calls = stub({ data: { addReply: { reply: { id: 'r9', dateAdded: '2026-12-02T09:00:00Z' } } } });
    const res = await hashnode.replyToComment(account, 'c1:r1', { text: 'Sure' });
    expect(calls[0].variables).toEqual({ input: { commentId: 'c1', contentMarkdown: 'Sure' } });
    expect(res).toEqual({ externalId: 'c1:r9', sentAt: '2026-12-02T09:00:00.000Z' });
  });

  it('counts comments plus replies on own posts', async () => {
    stub({ data: { publication: { posts: { edges: [{ node: { id: 'p1', title: 'T', url: 'u', responseCount: 2, replyCount: 3 } }] } } } });
    const posts = await hashnode.listOwnPosts!(account, 10);
    expect(posts[0]).toMatchObject({ externalId: 'p1', commentCount: 5 });
  });

  it('a refused token reads as a reconnect', async () => {
    stub({ errors: [{ message: 'Unauthenticated', extensions: { code: 'UNAUTHENTICATED' } }] });
    await expect(hashnode.listComments(account, 'p1', null)).rejects.toBeInstanceOf(MissingScope);
  });
});
