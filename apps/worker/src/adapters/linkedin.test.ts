import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const POST = 'urn:li:share:7000';
const ACT = 'urn:li:activity:9000';
const ORG = 'urn:li:organization:42';
const account = {
  id: 'cl', workspaceId: 'w1', provider: 'linkedin', externalId: 'urn:li:person:me',
  instanceUrl: null, displayId: 'Aina Studio', token: 'li-token', metadata: { liOrgId: '42' },
};

const realFetch = globalThis.fetch;
function stub(handler: (url: string, init: any) => [unknown, number?, Record<string, string>?]) {
  const calls: { url: string; init: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    const [body, status = 200, headers = {}] = handler(String(url), init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  }) as any;
  return calls;
}

const el = (id: string, actor: string, extra: Record<string, unknown> = {}) => ({
  id, actor, object: ACT, commentUrn: `urn:li:comment:(${ACT},${id})`,
  message: { text: `comment ${id}` }, created: { time: 1765500000000 }, ...extra,
});

// The adapter remembers whether LinkedIn accepts the name projection: fresh module per test.
let li: typeof import('./linkedin');
beforeEach(async () => {
  vi.resetModules();
  li = await import('./linkedin.js');
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('linkedin page comments adapter', () => {
  it('finds the post a comment sits on', () => {
    expect(li.commentObject(`urn:li:comment:(${ACT},55)`)).toBe(ACT);
    expect(li.commentObject('urn:li:share:1')).toBeNull();
  });

  it('reads comments with names, marks the Page own, and reads replies that exist', async () => {
    const calls = stub((url) => {
      if (url.includes(encodeURIComponent(POST))) {
        return [{ elements: [
          el('1', 'urn:li:person:a', { 'actor~': { localizedFirstName: 'Mei', localizedLastName: 'Ling' }, commentsSummary: { totalFirstLevelComments: 1 } }),
          el('2', ORG),
        ] }];
      }
      return [{ elements: [el('3', ORG, { parentComment: `urn:li:comment:(${ACT},1)` })] }];
    });
    const page = await li.linkedin.listComments(account, POST, null);
    expect(page.items.map((c) => [c.externalId, c.authorName, c.isOwn, c.parentExternalId])).toEqual([
      [`urn:li:comment:(${ACT},1)`, 'Mei Ling', false, null],
      [`urn:li:comment:(${ACT},2)`, 'Aina Studio', true, null],
      [`urn:li:comment:(${ACT},3)`, 'Aina Studio', true, `urn:li:comment:(${ACT},1)`],
    ]);
    expect(calls).toHaveLength(2);
    // LinkedIn refuses raw brackets in the path.
    expect(calls[1].url).toContain(`/socialActions/urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A9000%2C1%29/comments`);
    expect(calls[0].url).toContain('projection=');
    expect(calls[0].init.headers.Authorization).toBe('Bearer li-token');
    expect(calls[0].init.headers['LinkedIn-Version']).toMatch(/^\d{6}$/);
  });

  it('goes on without names when LinkedIn refuses the projection', async () => {
    const calls = stub((url) => (url.includes('projection=') ? [{ message: 'Projection not allowed' }, 403] : [{ elements: [el('1', 'urn:li:person:a')] }]));
    const page = await li.linkedin.listComments(account, POST, null);
    expect(page.items[0].authorName).toBe('LinkedIn member');
    expect(calls.map((c) => c.url.includes('projection='))).toEqual([true, false]);
    // Learnt once: the next read skips the projection.
    await li.linkedin.listComments(account, POST, null);
    expect(calls[2].url.includes('projection=')).toBe(false);
  });

  it('needs a Company Page, and replies as the Page under the comment', async () => {
    await expect(li.linkedin.listComments({ ...account, metadata: {} }, POST, null)).rejects.toThrow(/Company Page/);
    const parent = `urn:li:comment:(${ACT},1)`;
    const calls = stub(() => [{ created: { time: 1765600000000 } }, 201, { 'x-restli-id': '77' }]);
    const res = await li.linkedin.replyToComment(account, parent, { text: ' Thanks! ' });
    expect(res).toEqual({ externalId: `urn:li:comment:(${ACT},77)`, sentAt: new Date(1765600000000).toISOString() });
    expect(calls[0].url).toBe(`https://api.linkedin.com/rest/socialActions/urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A9000%2C1%29/comments`);
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body)).toEqual({ actor: ORG, object: ACT, message: { text: 'Thanks!' }, parentComment: parent });
  });

  it('a refused post is a plain error, never a channel-wide block', async () => {
    stub(() => [{ message: 'Not enough permissions to access: socialActions' }, 403]);
    // The projection read is retried bare, then the bare 403 is the post's error.
    await expect(li.linkedin.listComments(account, POST, null)).rejects.toThrow(/admin of the Page/);
    const { MissingScope } = await import('./http.js');
    await li.linkedin.listComments(account, POST, null).catch((e) => expect(e).not.toBeInstanceOf(MissingScope));
  });

  describe('a 403 when LinkedIn can tell which scopes the login has', () => {
    beforeEach(() => {
      vi.stubEnv('LI_CLIENT_ID', 'app');
      vi.stubEnv('LI_CLIENT_SECRET', 'secret');
    });
    afterEach(() => vi.unstubAllEnvs());
    const refused = (answer: [unknown, number?]) =>
      stub((url) => (url.includes('introspectToken') ? answer : [{ message: 'Not enough permissions to access: partnerApiSocialActions.GET_ALL' }, 403]));
    const read = () => li.linkedin.listComments(account, POST, null).then(() => null, (e) => e);

    it('asks to reconnect when the login has no comments scope', async () => {
      const calls = refused([{ active: true, scope: 'r_organization_social,w_organization_social' }]);
      const { MissingScope } = await import('./http.js');
      const e = await read();
      expect(e).toBeInstanceOf(MissingScope);
      expect(e.message).toMatch(/Reconnect LinkedIn/);
      const ask = calls.find((c) => c.url.includes('introspectToken'))!;
      expect(ask.init.method).toBe('POST');
      expect(ask.url).not.toContain('li-token');
    });

    it('blames only the post when the scope is there, and asks once per login', async () => {
      const calls = refused([{ active: true, scope: 'r_organization_social,r_organization_social_feed' }]);
      const { MissingScope } = await import('./http.js');
      for (let i = 0; i < 2; i++) expect(await read()).not.toBeInstanceOf(MissingScope);
      expect(calls.filter((c) => c.url.includes('introspectToken'))).toHaveLength(1);
    });

    it('never blocks the channel when LinkedIn gives no clear answer', async () => {
      const { MissingScope } = await import('./http.js');
      for (const answer of [[{ error: 'invalid_client' }, 401], [{ active: false }], [{ active: true }]] as [unknown, number?][]) {
        refused(answer);
        expect(await read()).not.toBeInstanceOf(MissingScope);
      }
    });
  });
});

describe('linkedin post links', () => {
  it('links a published post, never a comment', () => {
    expect(li.liPostUrl('urn:li:share:7000')).toBe('https://www.linkedin.com/feed/update/urn:li:share:7000/');
    expect(li.liPostUrl('urn:li:ugcPost:12')).toBe('https://www.linkedin.com/feed/update/urn:li:ugcPost:12/');
    expect(li.liPostUrl(`urn:li:comment:(${ACT},1)`)).toBeNull();
  });
});

describe('linkedin page posts (outside Sosial too)', () => {
  const posts = { elements: [
    { id: 'urn:li:share:1', commentary: 'Hi @[Mei Ling](urn:li:person:x) \\(new\\)', publishedAt: 1765500000000, lifecycleState: 'PUBLISHED', content: { media: { id: 'urn:li:image:9' } } },
    { id: 'urn:li:ugcPost:2', commentary: 'Quiet one', createdAt: 1765400000000, lifecycleState: 'PUBLISHED' },
    { id: 'urn:li:share:3', commentary: 'Draft', lifecycleState: 'DRAFT' },
  ] };

  it('lists the Page posts with comment counts from one batch read', async () => {
    const calls = stub((url) => {
      if (url.includes('/rest/posts?')) return [posts];
      return [{ results: {
        'urn:li:share:1': { commentsSummary: { aggregatedTotalComments: 3, totalFirstLevelComments: 2 } },
        'urn:li:ugcPost:2': { commentsSummary: { aggregatedTotalComments: 0 } },
      } }];
    });
    const own = await li.linkedin.listOwnPosts!(account, 20);
    expect(calls[0].url).toContain(`author=${encodeURIComponent(ORG)}&q=author`);
    expect(calls[1].url).toContain(`socialActions?ids=List(${encodeURIComponent('urn:li:share:1')},`);
    expect(own.map((p) => [p.externalId, p.commentCount, p.text, p.mediaKind])).toEqual([
      ['urn:li:share:1', 3, 'Hi Mei Ling (new)', 'image'],
      ['urn:li:ugcPost:2', 0, 'Quiet one', 'text'],
    ]);
    expect(own[0].url).toBe('https://www.linkedin.com/feed/update/urn:li:share:1/');
    expect(own[0].postedAt).toBe(new Date(1765500000000).toISOString());
  });

  it('reads every post by age when LinkedIn refuses the counts', async () => {
    stub((url) => (url.includes('/rest/posts?') ? [posts] : [{ message: 'nope' }, 403]));
    const own = await li.linkedin.listOwnPosts!(account, 20);
    expect(own.map((p) => p.commentCount)).toEqual([1, 1]);
  });

  it('lists nothing for a channel that posts as the member', async () => {
    const calls = stub(() => [posts]);
    expect(await li.linkedin.listOwnPosts!({ ...account, metadata: {} }, 20)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

