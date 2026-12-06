import { describe, expect, it } from 'vitest';
import { normalizeUsername, tiktokUsernameFromShareUrl } from './identity';

describe('account usernames for the verified-owner badge', () => {
  it('keeps usernames as handles: lowercased, no @, nothing else', () => {
    expect(normalizeUsername('@Batik.Co')).toBe('batik.co');
    expect(normalizeUsername('  maker_99 ')).toBe('maker_99');
    expect(normalizeUsername('name.bsky.social')).toBe('name.bsky.social');
    expect(normalizeUsername('two words')).toBe('');
    expect(normalizeUsername('')).toBe('');
    expect(normalizeUsername(null)).toBe('');
  });

  it('reads TikTok usernames from a video share link only', () => {
    expect(tiktokUsernameFromShareUrl('https://www.tiktok.com/@Batik.Co/video/7312345678901234567?utm=x')).toBe('batik.co');
    expect(tiktokUsernameFromShareUrl('https://evil.example/@nike/video/1')).toBe('');
    expect(tiktokUsernameFromShareUrl('https://www.tiktok.com/video/1')).toBe('');
    expect(tiktokUsernameFromShareUrl(undefined)).toBe('');
  });
});
