import { describe, expect, it } from 'vitest';
import { resolveShortLink } from './linkResolve';
import { detectLink, embedFor, isShortSoundcloud, soundcloudLanding } from './linkUrls';

const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

describe('short SoundCloud links', () => {
  it('knows a short share link', () => {
    expect(isShortSoundcloud('https://on.soundcloud.com/AbC123xyz')).toBe(true);
    expect(isShortSoundcloud('on.soundcloud.com/AbC123xyz')).toBe(true);
    expect(isShortSoundcloud('https://soundcloud.com/artist/track')).toBe(false);
    expect(isShortSoundcloud('https://on.soundcloud.com/')).toBe(false);
    expect(isShortSoundcloud('https://on.soundcloud.com.evil.example/AbC123')).toBe(false);
    expect(isShortSoundcloud(null)).toBe(false);
  });

  it('keeps only a soundcloud.com landing, without share tracking', () => {
    expect(soundcloudLanding('https://soundcloud.com/artist/track?si=abc&utm_source=clipboard')).toBe('https://soundcloud.com/artist/track');
    expect(soundcloudLanding('https://m.soundcloud.com/artist/sets/mix/')).toBe('https://soundcloud.com/artist/sets/mix');
    expect(soundcloudLanding('https://soundcloud.com/artist/track/s-SeCrEt')).toBe('https://soundcloud.com/artist/track/s-SeCrEt');
    expect(soundcloudLanding('https://evil.example/artist/track')).toBe(null);
    expect(soundcloudLanding('https://soundcloud.com/')).toBe(null);
  });

  it('adds a pasted short link as a SoundCloud player', () => {
    expect(detectLink('https://on.soundcloud.com/AbC123xyz')).toMatchObject({ kind: 'embed', title: 'SoundCloud' });
  });

  it('follows the redirect to the track', async () => {
    const seen: string[] = [];
    const fake = (async (u: string) => {
      seen.push(u);
      return redirect('https://soundcloud.com/artist/track?si=1&utm_medium=text');
    }) as unknown as typeof fetch;
    expect(await resolveShortLink('https://on.soundcloud.com/Hop1aaa', fake)).toBe('https://soundcloud.com/artist/track');
    expect(seen).toEqual(['https://on.soundcloud.com/Hop1aaa']);
  });

  it('follows SoundCloud hops but no other site', async () => {
    const hops = (async (u: string) => (u.includes('on.soundcloud.com')
      ? redirect('https://soundcloud.app.goo.gl/xyz')
      : redirect('https://soundcloud.com/artist/sets/mix'))) as unknown as typeof fetch;
    expect(await resolveShortLink('https://on.soundcloud.com/Hop2aaa', hops)).toBe('https://soundcloud.com/artist/sets/mix');
    const away = (async () => redirect('https://evil.example/next')) as unknown as typeof fetch;
    expect(await resolveShortLink('https://on.soundcloud.com/Hop3aaa', away)).toBe(null);
  });

  it('reads og:url when the stop is a page', async () => {
    const page = (async () => new Response('<html><head><meta property="og:url" content="https://soundcloud.com/artist/track"></head></html>', { status: 200 })) as unknown as typeof fetch;
    expect(await resolveShortLink('https://on.soundcloud.com/Page1aa', page)).toBe('https://soundcloud.com/artist/track');
  });

  it('ignores anything that is not a short SoundCloud link', async () => {
    const never = (async () => { throw new Error('fetched'); }) as unknown as typeof fetch;
    expect(await resolveShortLink('https://example.com/AbC123', never)).toBe(null);
  });
});

describe('SoundCloud player height', () => {
  it('gives playlists and profiles the tall player with the track list', () => {
    expect(embedFor('https://soundcloud.com/artist/track')?.height).toBe(166);
    expect(embedFor('https://soundcloud.com/artist/sets/summer-mix')?.height).toBe(450);
    expect(embedFor('https://soundcloud.com/artist')?.height).toBe(450);
  });
});
