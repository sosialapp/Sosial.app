import { describe, expect, it } from 'vitest';
import { linkArticle } from './linkedin';

describe('linkArticle', () => {
  it('builds the card from the link and the post title', () => {
    expect(linkArticle({ linkUrl: ' https://example.com/blog/x ' }, 'My post')).toEqual({
      source: 'https://example.com/blog/x',
      title: 'My post',
    });
  });
  it('prefers an explicit title and keeps a description', () => {
    expect(linkArticle({ linkUrl: 'https://a.com/p', linkTitle: 'T', linkDescription: 'D' }, 'Post')).toEqual({
      source: 'https://a.com/p',
      title: 'T',
      description: 'D',
    });
  });
  it('falls back to the hostname when there is no title at all', () => {
    expect(linkArticle({ linkUrl: 'https://example.com/a' }, '')?.title).toBe('example.com');
  });
  it('rejects anything that is not an http(s) link', () => {
    for (const bad of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://x.com/a', 'not a url', 'a'.repeat(2100)]) {
      expect(linkArticle({ linkUrl: bad }, 'T')).toBeNull();
    }
    expect(linkArticle(null, 'T')).toBeNull();
    expect(linkArticle({}, 'T')).toBeNull();
  });
});
