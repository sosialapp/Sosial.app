import { afterEach, describe, expect, it, vi } from 'vitest';
import { MissingScope } from './http';
import { gmb, reviewRows, starRating } from './gmb';

const realFetch = globalThis.fetch;
const LOC = 'accounts/1/locations/2';

const account = {
  id: 'cg', workspaceId: 'w1', provider: 'gmb', externalId: LOC,
  instanceUrl: null, displayId: 'Corner Cafe', token: 'g-token',
};

function stub(handler: (url: string, init: any) => [unknown, number?]) {
  const calls: { url: string; init: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    const [payload, status = 200] = handler(String(url), init);
    return new Response(JSON.stringify(payload), { status });
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('gmb adapter', () => {
  it('maps star enums to 1-5', () => {
    expect(starRating('FOUR')).toBe(4);
    expect(starRating('STAR_RATING_UNSPECIFIED')).toBeNull();
    expect(starRating(5)).toBe(5);
  });

  it('turns a review and the owner answer into a rated comment plus our reply', () => {
    const rows = reviewRows({
      name: `${LOC}/reviews/r1`,
      reviewer: { displayName: 'Sam', profilePhotoUrl: 'https://img/sam' },
      starRating: 'FIVE',
      comment: 'Best coffee',
      createTime: '2026-12-01T10:00:00Z',
      reviewReply: { comment: 'Thank you Sam', updateTime: '2026-12-01T12:00:00Z' },
    }, account);
    expect(rows).toEqual([
      { externalId: `${LOC}/reviews/r1`, parentExternalId: null, authorName: 'Sam', authorAvatar: 'https://img/sam', body: 'Best coffee', createdAt: '2026-12-01T10:00:00.000Z', isOwn: false, rating: 5 },
      { externalId: `${LOC}/reviews/r1/reply`, parentExternalId: `${LOC}/reviews/r1`, authorName: 'Corner Cafe', authorAvatar: null, body: 'Thank you Sam', createdAt: '2026-12-01T12:00:00.000Z', isOwn: true },
    ]);
    const starsOnly = reviewRows({ name: `${LOC}/reviews/r2`, reviewer: { isAnonymous: true }, starRating: 'TWO' }, account);
    expect(starsOnly).toHaveLength(1);
    expect(starsOnly[0]).toMatchObject({ authorName: 'Anonymous reviewer', body: '', rating: 2 });
  });

  it('the location is the one thread, its count the change signal', async () => {
    stub(() => [{ totalReviewCount: 17, averageRating: 4.6 }]);
    const posts = await gmb.listOwnPosts!(account, 20);
    expect(posts).toEqual([{ externalId: LOC, commentCount: 17, url: null, text: null, thumbnail: null, postedAt: null, mediaKind: 'text' }]);
  });

  it('local posts carry no reviews and cost no call', async () => {
    const calls = stub(() => [{}]);
    expect(await gmb.listComments(account, `${LOC}/localPosts/9`, null)).toEqual({ items: [], cursor: null });
    expect(calls).toHaveLength(0);
  });

  it('pages reviews', async () => {
    stub(() => [{ reviews: [{ name: `${LOC}/reviews/r1`, starRating: 'ONE' }], nextPageToken: 'n2' }]);
    const page = await gmb.listComments(account, LOC, null);
    expect(page.cursor).toBe('n2');
    expect(page.items[0].rating).toBe(1);
  });

  it('replies with PUT on the review, also when answering our own answer', async () => {
    const calls = stub(() => [{ comment: 'Thanks', updateTime: '2026-12-02T08:00:00Z' }]);
    const res = await gmb.replyToComment(account, `${LOC}/reviews/r1/reply`, { text: 'Thanks' });
    expect(calls[0].init.method).toBe('PUT');
    expect(calls[0].url).toBe(`https://mybusiness.googleapis.com/v4/${LOC}/reviews/r1/reply`);
    expect(res).toEqual({ externalId: `${LOC}/reviews/r1/reply`, sentAt: '2026-12-02T08:00:00.000Z' });
  });

  it('a refused account reads as a permission problem', async () => {
    stub(() => [{ error: { message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } }, 403]);
    await expect(gmb.listComments(account, LOC, null)).rejects.toBeInstanceOf(MissingScope);
  });
});
