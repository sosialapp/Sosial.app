import { describe, expect, it } from 'vitest';
import { linkedInPlain, mapDevto, mapDiscord, mapGhost, mapGmb, mapHashnode, mapLinkedIn, mapVk, mapWordPress, mapX } from './ownPostsMore';
import { linkedInPostUrl } from './linkedin';
import { mapMastodonStatuses, quotedIn } from './ownPosts';
import { blueskyRkey, DELETE_PROVIDERS, IN_APP_ONLY } from './remoteDelete';

describe('LinkedIn text and links', () => {
  it('shows mentions, hashtags and escaped characters as people read them', () => {
    expect(linkedInPlain("Testing tags. @[LinkedIn](urn:li:organization:1337) {hashtag|\\#|sosial} 50\\% \\(off\\)"))
      .toBe('Testing tags. LinkedIn #sosial 50\\% (off)');
  });
  it('links a sent post to its feed page', () => {
    expect(linkedInPostUrl('urn:li:share:7538059487551791104')).toBe('https://www.linkedin.com/feed/update/urn:li:share:7538059487551791104/');
    expect(linkedInPostUrl('linkedin-post')).toBe('');
  });
});

describe('mapMastodonStatuses', () => {
  it('leaves out direct messages and decodes the text', () => {
    const posts = mapMastodonStatuses([
      { id: '1', visibility: 'public', content: '<p>Sosial&#39;s post</p>', created_at: '2026-12-14T00:00:00Z', url: 'https://m.example/@a/1' },
      { id: '2', visibility: 'direct', content: '<p>@carol a DM</p>', created_at: '2026-12-14T00:01:00Z' },
      { id: '3', visibility: 'private', content: '<p>Followers only</p>', created_at: '2026-12-14T00:02:00Z' },
    ]);
    expect(posts.map((p) => p.externalId)).toEqual(['1', '3']);
    expect(posts[0].body).toBe("Sosial's post");
  });
});

describe('latest-posts mappers', () => {
  it('LinkedIn: likes and comments come from the batch answer, not zero', () => {
    const list = { elements: [{ id: 'urn:li:share:7' }, { id: 'urn:li:share:8' }] };
    const social = { results: { 'urn:li:share:7': {
      likesSummary: { totalLikes: 3, likedByCurrentUser: false },
      commentsSummary: { totalFirstLevelComments: 1, aggregatedTotalComments: 2 },
    } } };
    expect(mapLinkedIn(list, social).map((p) => [p.likes, p.comments])).toEqual([[3, 2], [0, 0]]);
    expect(mapLinkedIn(list, null, 'Reconnect LinkedIn')[0].note).toBe('Reconnect LinkedIn');
  });

  it('LinkedIn: urn id, feed url, epoch ms time', () => {
    const [p] = mapLinkedIn({ elements: [{ id: 'urn:li:share:7', commentary: 'Hello  there', publishedAt: 1765700000000 }] });
    expect(p.externalId).toBe('urn:li:share:7');
    expect(p.url).toBe('https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7/');
    expect(p.body).toBe('Hello there');
    expect(p.postedAt).toBe(new Date(1765700000000).toISOString());
  });

  it('LinkedIn: a post with no time keeps null instead of throwing', () => {
    expect(mapLinkedIn({ elements: [{ id: 'urn:li:ugcPost:1' }] })[0].postedAt).toBeNull();
  });

  it('Google Business: resource name is the id', () => {
    const [p] = mapGmb({ localPosts: [{ name: 'accounts/1/locations/2/localPosts/3', summary: 'Open late', createTime: '2026-12-01T10:00:00Z', media: [{ googleUrl: 'https://g/1.jpg' }] }] });
    expect(p.externalId).toBe('accounts/1/locations/2/localPosts/3');
    expect(p.mediaKind).toBe('image');
    expect(p.thumbnail).toBe('https://g/1.jpg');
  });

  it('VK: counts, wall url and largest photo', () => {
    const [p] = mapVk(
      {
        response: {
          items: [{
            id: 55, text: 'Hi', date: 1765700000, likes: { count: 3 }, comments: { count: 2 }, reposts: { count: 1 }, views: { count: 90 },
            attachments: [{ type: 'photo', photo: { sizes: [{ url: 's' }, { url: 'big' }] } }],
          }],
        },
      },
      '123',
    );
    expect(p.url).toBe('https://vk.com/wall-123_55');
    expect([p.likes, p.comments, p.shares, p.views]).toEqual([3, 2, 1, 90]);
    expect(p.thumbnail).toBe('big');
    expect(p.mediaKind).toBe('image');
  });

  it('WordPress: title text without html, gmt date', () => {
    const [p] = mapWordPress([{ id: 9, link: 'https://s/p', title: { rendered: '<b>Big</b> news' }, date_gmt: '2026-12-01T10:00:00' }]);
    expect(p.body).toBe('Big news');
    expect(p.postedAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('Ghost and Dev.to and Hashnode', () => {
    expect(mapGhost({ posts: [{ id: 'g1', title: 'T', url: 'u', published_at: '2026-12-01T00:00:00.000Z' }] })[0].externalId).toBe('g1');
    const d = mapDevto([{ id: 4, title: 'D', public_reactions_count: 6, comments_count: 2, page_views_count: 40 }])[0];
    expect([d.likes, d.comments, d.views]).toEqual([6, 2, 40]);
    const h = mapHashnode({ publication: { posts: { edges: [{ node: { id: 'h', title: 'H', reactionCount: 1, responseCount: 2, views: 3 } }] } } })[0];
    expect([h.likes, h.comments, h.views]).toEqual([1, 2, 3]);
  });

  it('Discord: only the bot’s own messages', () => {
    const rows = mapDiscord(
      [
        { id: '1', author: { id: 'bot' }, content: 'ours', timestamp: '2026-12-01T00:00:00Z', reactions: [{ count: 2 }, { count: 1 }] },
        { id: '2', author: { id: 'someone' }, content: 'theirs' },
      ],
      'bot',
      'g',
      'c',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe('https://discord.com/channels/g/c/1');
    expect(rows[0].likes).toBe(3);
  });

  it('X: media from includes, quotes count as shares', () => {
    const [p] = mapX(
      {
        data: [{ id: '10', text: 't', created_at: '2026-12-01T00:00:00Z', attachments: { media_keys: ['m'] }, public_metrics: { like_count: 5, reply_count: 1, retweet_count: 2, quote_count: 1, impression_count: 100 } }],
        includes: { media: [{ media_key: 'm', type: 'photo', url: 'https://img' }] },
      },
      'acme',
    );
    expect(p.url).toBe('https://x.com/acme/status/10');
    expect(p.shares).toBe(3);
    expect(p.thumbnail).toBe('https://img');
  });
});

describe('post delete helpers', () => {
  it('quotes ids for a PostgREST in() list', () => {
    expect(quotedIn(['at://did/app.bsky.feed.post/1', 'a,b', 'q"x'])).toBe('("at://did/app.bsky.feed.post/1","a,b","q\\"x")');
  });

  it('Bluesky rkey from a uri or a bare rkey', () => {
    expect(blueskyRkey('at://did:plc:1/app.bsky.feed.post/3kx')).toBe('3kx');
    expect(blueskyRkey('3kx')).toBe('3kx');
  });

  it('TikTok is in-app only and never in the delete list', () => {
    expect(IN_APP_ONLY.tiktok).toMatch(/TikTok app/);
    expect(DELETE_PROVIDERS.has('tiktok')).toBe(false);
    expect(DELETE_PROVIDERS.has('linkedin')).toBe(true);
  });
});
