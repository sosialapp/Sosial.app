import { afterEach, describe, expect, it, vi } from 'vitest';
import { MissingScope } from './http';
import { parseWpCommentId, toWpComment, wordpress } from './wordpress';

const realFetch = globalThis.fetch;

const account = {
  id: 'cw', workspaceId: 'w1', provider: 'wordpress', externalId: 'blog.example::editor',
  instanceUrl: 'https://blog.example', displayId: 'editor',
  metadata: { username: 'editor', wpUserId: 7 }, token: 'app pass',
};

function stub(handler: (url: string, init: any) => [unknown, number?]) {
  const calls: { url: string; init: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    const [payload, status = 200] = handler(String(url), init);
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('wordpress adapter', () => {
  it('is comments only', () => {
    expect(wordpress.capabilities()).toEqual({ inbox: false, comments: true, hideComment: false, deleteComment: false });
  });

  it('normalizes a comment with site-scoped ids, parent, avatar and own flag', () => {
    const c = toWpComment({
      id: 12, post: 40, parent: 9, author: 7, author_name: 'Editor',
      author_avatar_urls: { 48: 'https://gravatar/48', 96: 'https://gravatar/96' },
      content: { rendered: '<p>Thanks &amp; welcome</p>\n' }, date_gmt: '2026-12-01T10:00:00',
    }, 'blog.example', account);
    expect(c).toEqual({
      externalId: 'blog.example/40/12',
      parentExternalId: 'blog.example/40/9',
      authorName: 'Editor',
      authorAvatar: 'https://gravatar/96',
      body: 'Thanks & welcome',
      createdAt: '2026-12-01T10:00:00.000Z',
      isOwn: true,
    });
    const top = toWpComment({ id: 3, post: 40, parent: 0, author: 0, author_name: '', content: { rendered: 'hi' } }, 'blog.example', account);
    expect(top.parentExternalId).toBeNull();
    expect(top.authorName).toBe('WordPress reader');
    expect(top.isOwn).toBe(false);
  });

  it('parses stored ids even when the site lives under a path', () => {
    expect(parseWpCommentId('example.com/blog/40/12')).toEqual({ postId: '40', commentId: '12' });
    expect(() => parseWpCommentId('nope')).toThrow(/refresh/);
  });

  it('reads one page with Basic auth and pages on a full page', async () => {
    const calls = stub(() => [Array.from({ length: 100 }, (_, i) => ({ id: i + 1, post: 40, parent: 0, author: 2, author_name: 'A', content: { rendered: 'x' } }))]);
    const page = await wordpress.listComments(account, '40', null);
    expect(page.items).toHaveLength(100);
    expect(page.cursor).toBe('2');
    expect(calls[0].url).toContain('https://blog.example/wp-json/wp/v2/comments?post=40');
    expect(calls[0].init.headers.Authorization).toBe(`Basic ${Buffer.from('editor:app pass').toString('base64')}`);
  });

  it('replies to the right post and parent', async () => {
    const calls = stub(() => [{ id: 55, date_gmt: '2026-12-02T08:00:00' }, 201]);
    const res = await wordpress.replyToComment(account, 'blog.example/40/12', { text: ' Thank you ' });
    expect(JSON.parse(calls[0].init.body)).toEqual({ post: 40, parent: 12, content: 'Thank you' });
    expect(res).toEqual({ externalId: 'blog.example/40/55', sentAt: '2026-12-02T08:00:00.000Z' });
  });

  it('turns a refused password into a reconnect message', async () => {
    stub(() => [{ code: 'rest_not_logged_in', message: 'You are not currently logged in.' }, 401]);
    await expect(wordpress.listComments(account, '40', null)).rejects.toBeInstanceOf(MissingScope);
  });

  it('has no direct messages', async () => {
    await expect(wordpress.listConversations(account, null)).rejects.toThrow(/comments only/);
  });
});
