/**
 * Where a short-link click came from. Keep it privacy-light: only the
 * derived source bucket is stored, never the IP or full Referer URL.
 *
 * Priority: ?utm_source= on the short link (aliases normalised) > Referer
 * host mapped to a familiar network > "direct" when no referrer is sent.
 */
const ALIASES: Record<string, string> = {
  fb: 'facebook',
  facebook: 'facebook',
  ig: 'instagram',
  insta: 'instagram',
  instagram: 'instagram',
  x: 'x',
  twitter: 'x',
  tiktok: 'tiktok',
  google: 'google',
  yt: 'youtube',
  youtube: 'youtube',
  li: 'linkedin',
  linkedin: 'linkedin',
  wa: 'whatsapp',
  whatsapp: 'whatsapp',
  tg: 'telegram',
  telegram: 'telegram',
  threads: 'threads',
  pinterest: 'pinterest',
  reddit: 'reddit',
  bing: 'bing',
  yahoo: 'yahoo',
};

function cleanToken(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9 _.-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function fromHost(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, '');
  if (!h) return 'direct';
  const of = (domain: string) => h === domain || h.endsWith(`.${domain}`);
  if (of('facebook.com') || of('fb.com') || of('fb.me')) return 'facebook';
  if (of('instagram.com')) return 'instagram';
  if (of('threads.net') || of('threads.com')) return 'threads';
  // google.com, google.co.uk, google.com.my...
  if (/^google\.[a-z.]+$/.test(h) || of('google.com')) return 'google';
  if (of('t.co') || of('x.com') || of('twitter.com')) return 'x';
  if (of('linkedin.com') || of('lnkd.in')) return 'linkedin';
  if (of('whatsapp.com') || of('whatsapp.net') || of('wa.me')) return 'whatsapp';
  if (of('t.me') || of('telegram.me') || of('telegram.org')) return 'telegram';
  if (of('tiktok.com')) return 'tiktok';
  if (of('youtube.com') || of('youtu.be')) return 'youtube';
  if (of('pinterest.com') || of('pin.it')) return 'pinterest';
  if (of('reddit.com')) return 'reddit';
  if (of('bing.com')) return 'bing';
  if (of('duckduckgo.com')) return 'duckduckgo';
  if (of('yahoo.com')) return 'yahoo';
  return cleanToken(h) || 'direct';
}

export function clickSource(shortUrl: URL, referer: string | null | undefined): string {
  const rawUtm = (shortUrl.searchParams.get('utm_source') ?? '').trim();
  if (rawUtm) {
    const token = cleanToken(rawUtm);
    if (token) return ALIASES[token] ?? token;
  }
  if (!referer) return 'direct';
  try {
    return fromHost(new URL(referer).hostname);
  } catch {
    return 'direct';
  }
}
