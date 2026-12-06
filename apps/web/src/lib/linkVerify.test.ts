import { describe, expect, it } from 'vitest';
import { functionSql, grantsTo, schemaSql } from './testSchema';
import { badgeText, normalizeUsername, profileOf, verifiedAccounts } from './linkVerify';
import { cleanProfile, hasProfile } from './linkProfile';

const social = (url: string, visible = true) => ({ kind: 'social' as const, url, visible });

describe('verified-owner badge', () => {
  it('reads the account a profile link points at, and nothing that isn’t a profile', () => {
    expect(profileOf('https://www.instagram.com/Batik.Co/')).toEqual({ provider: 'instagram', username: 'batik.co' });
    expect(profileOf('https://www.tiktok.com/@batik.co?lang=en')).toEqual({ provider: 'tiktok', username: 'batik.co' });
    expect(profileOf('https://x.com/batikco')).toEqual({ provider: 'x', username: 'batikco' });
    expect(profileOf('https://www.youtube.com/@BatikCo')).toEqual({ provider: 'youtube', username: 'batikco' });
    expect(profileOf('https://bsky.app/profile/batik.bsky.social')).toEqual({ provider: 'bluesky', username: 'batik.bsky.social' });
    expect(profileOf('https://www.threads.net/@batik.co')).toEqual({ provider: 'threads', username: 'batik.co' });
    // Posts, videos and other pages aren't profiles.
    expect(profileOf('https://www.instagram.com/p/C1a2B3/')).toBeNull();
    expect(profileOf('https://www.tiktok.com/batik.co')).toBeNull();
    expect(profileOf('https://www.youtube.com/watch?v=abc')).toBeNull();
    expect(profileOf('https://x.com/i/status/1')).toBeNull();
    expect(profileOf('https://instagram.com.evil.example/batik')).toBeNull();
    expect(profileOf('not a url')).toBeNull();
  });

  it('counts an account only when it is the page’s handle or linked from the page', () => {
    const accounts = [
      { provider: 'instagram', username: 'batik.co' },
      { provider: 'tiktok', username: 'batikshop' },
      { provider: 'x', username: 'someoneelse' },
    ];
    // The handle matches Instagram; TikTok is linked as an icon; X is neither.
    expect(verifiedAccounts('Batik.Co', [social('https://www.tiktok.com/@batikshop')], accounts)).toEqual(accounts.slice(0, 2));
    // A hidden icon doesn't count, and a link to someone else's profile doesn't either.
    expect(verifiedAccounts('other', [social('https://www.tiktok.com/@batikshop', false), social('https://x.com/nike')], accounts)).toEqual([]);
    // A plain link to the profile isn't a social icon.
    expect(verifiedAccounts('other', [{ kind: 'link', url: 'https://www.tiktok.com/@batikshop', visible: true }], accounts)).toEqual([]);
    expect(verifiedAccounts('batik.co', [], [])).toEqual([]);
  });

  it('says plainly what was checked', () => {
    expect(badgeText([{ provider: 'instagram', username: 'batik' }])).toBe('Owns @batik on Instagram.');
    expect(badgeText([{ provider: 'instagram', username: 'batik' }, { provider: 'tiktok', username: 'batik' }, { provider: 'x', username: 'batikco' }]))
      .toBe('Owns @batik on Instagram and TikTok and @batikco on X.');
    expect(normalizeUsername('@Batik')).toBe('batik');
  });

  it('keeps the switch in the profile without changing the header’s layout', () => {
    expect(cleanProfile({ badge: true })).toEqual({ badge: true });
    expect(cleanProfile({ badge: 'yes' })).toEqual({});
    expect(hasProfile({ badge: true })).toBe(false);
    expect(hasProfile({ badge: true, location: 'KL' })).toBe(true);
  });

  it('keeps the checked usernames where only the server can write them (p193)', () => {
    expect(schemaSql).toContain('ALTER TABLE public.channel_identities ENABLE ROW LEVEL SECURITY;');
    for (const role of ['anon', 'authenticated']) expect(grantsTo('TABLE public.channel_identities', role)).toEqual([]);
    expect(schemaSql).not.toMatch(/CREATE POLICY [^;]* ON public\.channel_identities/);
    // The public check: published, paid, connected, recent; callable by the server only.
    const fn = functionSql('link_page_identities');
    for (const rule of ['p.published', "workspace_plan(p.workspace_id) <> 'free'", "c.status = 'connected'", "interval '45 days'"]) expect(fn).toContain(rule);
    expect(schemaSql).toContain('REVOKE ALL ON FUNCTION public.link_page_identities(p_page_id uuid) FROM PUBLIC;');
    for (const role of ['anon', 'authenticated']) expect(grantsTo('FUNCTION public.link_page_identities(', role)).toEqual([]);
  });
});
