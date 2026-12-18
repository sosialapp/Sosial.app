import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEVTO_NO_REPLY, devto, flattenDevComments } from './devto';

const realFetch = globalThis.fetch;

const account = {
  id: 'cd', workspaceId: 'w1', provider: 'devto', externalId: '991',
  instanceUrl: null, displayId: '@sosial', metadata: { username: 'sosial' }, token: 'dev-key',
};

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('devto adapter', () => {
  it('flattens the comment tree with parents and our own replies', () => {
    const rows = flattenDevComments([
      {
        id_code: 'a1', created_at: '2026-12-01T10:00:00Z', body_html: '<p>Great post</p>',
        user: { name: 'Ada', username: 'ada', profile_image_90: 'https://img/ada' },
        children: [
          { id_code: 'b2', created_at: '2026-12-01T11:00:00Z', body_html: '<p>Thanks!</p>', user: { name: 'Sosial', username: 'Sosial' }, children: [] },
        ],
      },
    ], account);
    expect(rows).toEqual([
      { externalId: 'a1', parentExternalId: null, authorName: 'Ada', authorAvatar: 'https://img/ada', body: 'Great post', createdAt: '2026-12-01T10:00:00.000Z', isOwn: false },
      { externalId: 'b2', parentExternalId: 'a1', authorName: 'Sosial', authorAvatar: null, body: 'Thanks!', createdAt: '2026-12-01T11:00:00.000Z', isOwn: true },
    ]);
  });

  it('lists own articles with their comment counts', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify([
      { id: 5, title: 'Hello', url: 'https://dev.to/s/hello', comments_count: 3, published_at: '2026-11-01T00:00:00Z', cover_image: 'https://img/c' },
    ]), { status: 200 })) as typeof fetch;
    const posts = await devto.listOwnPosts!(account, 20);
    expect(posts[0]).toMatchObject({ externalId: '5', commentCount: 3, url: 'https://dev.to/s/hello', mediaKind: 'image' });
  });

  it('refuses replies with the reason', async () => {
    expect(devto.replyUnavailable).toBe(DEVTO_NO_REPLY);
    await expect(devto.replyToComment(account, 'a1', { text: 'hi' })).rejects.toThrow(DEVTO_NO_REPLY);
    expect(DEVTO_NO_REPLY).not.toContain(String.fromCharCode(0x2014));
  });
});
