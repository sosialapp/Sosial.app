import { describe, expect, it } from 'vitest';
import { resolveMapsLink } from './linkResolve';
import { isShortMapsLink, placeFromInput } from './linkBlocks';

/** A fetch that answers each address with the next redirect in a chain. */
const chain = (hops: Record<string, string>): typeof fetch =>
  (async (input: RequestInfo | URL) => {
    const to = hops[String(input)];
    return new Response(null, to ? { status: 302, headers: { location: to } } : { status: 200 });
  }) as typeof fetch;

describe('short Google Maps links', () => {
  it('knows a short link when it sees one', () => {
    expect(isShortMapsLink('https://maps.app.goo.gl/AbC123xyz')).toBe(true);
    expect(isShortMapsLink('maps.app.goo.gl/AbC123xyz')).toBe(true);
    expect(isShortMapsLink('https://goo.gl/maps/AbC123xyz')).toBe(true);
    expect(isShortMapsLink('https://goo.gl/AbC123xyz')).toBe(false);
    expect(isShortMapsLink('Pavilion KL')).toBe(false);
  });

  it('reads search links too', () => {
    expect(placeFromInput('https://www.google.com/maps/search/kedai+kopi+bangsar/@3.13,101.67,15z')).toBe('kedai kopi bangsar');
  });

  it('follows a short link to a place page', async () => {
    const f = chain({ 'https://maps.app.goo.gl/AbC123': 'https://www.google.com/maps/place/Pavilion+Kuala+Lumpur/@3.149,101.713,17z/data=!3m1?entry=tts' });
    expect(await resolveMapsLink('https://maps.app.goo.gl/AbC123', f)).toBe('Pavilion Kuala Lumpur');
  });

  it('follows a phone share link to its q= address', async () => {
    const f = chain({ 'https://maps.app.goo.gl/Phone1': 'https://maps.google.com?q=168+Jalan+Bukit+Bintang,+Kuala+Lumpur&ftid=0x31cc:0x1&entry=gps' });
    expect(await resolveMapsLink('maps.app.goo.gl/Phone1', f)).toBe('168 Jalan Bukit Bintang, Kuala Lumpur');
  });

  it('goes through an old goo.gl link and a consent page', async () => {
    const f = chain({
      'https://goo.gl/maps/Old1': 'https://maps.app.goo.gl/New1',
      'https://maps.app.goo.gl/New1': `https://consent.google.com/ml?continue=${encodeURIComponent('https://www.google.com/maps/@3.1579,101.7116,16z')}`,
    });
    expect(await resolveMapsLink('https://goo.gl/maps/Old1', f)).toBe('3.1579,101.7116');
  });

  it('never follows a link off Google, and gives up on a dead one', async () => {
    expect(await resolveMapsLink('https://maps.app.goo.gl/Evil1', chain({ 'https://maps.app.goo.gl/Evil1': 'https://evil.example/maps/place/X' }))).toBeNull();
    expect(await resolveMapsLink('https://maps.app.goo.gl/Dead1', chain({}))).toBeNull();
    expect(await resolveMapsLink('https://example.com/x', chain({}))).toBeNull();
  });
});
