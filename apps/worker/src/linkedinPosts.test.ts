import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkedinPosts } from './ownPostsMore';

vi.mock('./stats', async (orig) => ({ ...(await orig<typeof import('./stats')>()), accessToken: async () => 'li-token' }));

const channel = { id: 'c1', provider: 'linkedin', metadata: { liOrgId: '42' } } as any;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const LIST = { elements: [{ id: 'urn:li:share:7', commentary: 'Hi' }] };
let urls: string[] = [];
const answer = (body: unknown, status = 200) => {
  urls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    urls.push(String(url));
    return String(url).includes('/rest/posts?') ? json(LIST) : json(body, status);
  }));
};

describe('LinkedIn Page posts with their numbers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the numbers of all posts in one extra call', async () => {
    answer({ results: { 'urn:li:share:7': { likesSummary: { totalLikes: 4 }, commentsSummary: { aggregatedTotalComments: 2 } } } });
    expect(await linkedinPosts(channel, {} as any)).toMatchObject([{ likes: 4, comments: 2 }]);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toMatch(/socialActions\?ids=List\(urn%3Ali%3Ashare%3A7\)$/);
  });

  it('says to reconnect when the login may not read them', async () => {
    answer({ message: 'Not enough permissions' }, 403);
    expect((await linkedinPosts(channel, {} as any))[0].note).toMatch(/Reconnect LinkedIn/);
  });

  it('never returns zeros when LinkedIn is only busy', async () => {
    answer({ message: 'Too many requests' }, 429);
    await expect(linkedinPosts(channel, {} as any)).rejects.toThrow('Too many requests');
  });
});
