/**
 * Link parsing for link pages: tidy a typed address, recognise players
 * (Spotify, YouTube…) and social profiles. Pure; shared by the editor, the
 * public page and the block registry.
 */

/** Add https:// when the user typed a bare domain; null when it isn't a web link. */
export function normalizeUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!u.hostname.includes('.')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export interface Embed {
  provider: 'youtube' | 'spotify' | 'soundcloud' | 'apple_music' | 'vimeo' | 'tiktok' | 'instagram';
  src: string;
  /** A fixed height in px, or 0 for a box of the player's shape. */
  height: number;
  /** That shape, when it isn't 16:9 (CSS aspect-ratio); tall players are drawn narrower. */
  aspect?: string;
}

/**
 * A short share link from the SoundCloud app (on.soundcloud.com/AbC123). It
 * only says where to go once followed, so it is swapped for the address it
 * redirects to (lib/linkResolve) before it can become a player.
 */
export function isShortSoundcloud(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(/^https?:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    return u.hostname.toLowerCase() === 'on.soundcloud.com' && /^\/[A-Za-z0-9_-]{3,40}\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Where a short SoundCloud link landed, kept only when it is a SoundCloud
 * page: https://soundcloud.com/<path>, without the share tracking (?si=, utm_…).
 * A private track's secret token is part of the path, so it stays.
 */
export function soundcloudLanding(location: string | null | undefined): string | null {
  if (!location) return null;
  try {
    const u = new URL(location, 'https://on.soundcloud.com');
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (host !== 'soundcloud.com' || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
    const path = u.pathname.replace(/\/+$/, '');
    if (!path || path === '/') return null;
    return `https://soundcloud.com${path}`;
  } catch {
    return null;
  }
}

/** The player for a music or video link, or null when we can't embed it. */
export function embedFor(raw: string | null): Embed | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\.|^m\./, '');
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
    const id =
      host === 'youtu.be'
        ? u.pathname.slice(1)
        : u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/)?.[1] ?? '';
    return /^[\w-]{6,20}$/.test(id) ? { provider: 'youtube', src: `https://www.youtube-nocookie.com/embed/${id}`, height: 0 } : null;
  }
  if (host === 'open.spotify.com') {
    const m = u.pathname.match(/^\/(?:intl-[a-z]+\/)?(track|album|playlist|artist|episode|show)\/([A-Za-z0-9]+)/);
    if (!m) return null;
    const tall = m[1] !== 'track' && m[1] !== 'episode';
    return { provider: 'spotify', src: `https://open.spotify.com/embed/${m[1]}/${m[2]}`, height: tall ? 352 : 152 };
  }
  if (host === 'soundcloud.com') {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length < 1) return null;
    // A playlist (/artist/sets/name) or a whole profile plays as a list, so it
    // gets the tall player with its track list; a single track the short bar.
    const list = parts.length === 1 || parts[1] === 'sets';
    return {
      provider: 'soundcloud',
      src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(`https://soundcloud.com${u.pathname}`)}&color=%23ff5500&visual=false`,
      height: list ? 450 : 166,
    };
  }
  if (host === 'music.apple.com') {
    return { provider: 'apple_music', src: `https://embed.music.apple.com${u.pathname}${u.search}`, height: u.pathname.includes('/album/') && !u.searchParams.get('i') ? 450 : 175 };
  }
  if (host === 'vimeo.com') {
    const id = u.pathname.match(/^\/(\d{5,})/)?.[1];
    return id ? { provider: 'vimeo', src: `https://player.vimeo.com/video/${id}`, height: 0 } : null;
  }
  // A TikTok video (not a profile, which stays a social icon): TikTok's embed player.
  if (host === 'tiktok.com') {
    const id = u.pathname.match(/^\/@[\w.-]+\/video\/(\d{8,25})/)?.[1] ?? u.pathname.match(/^\/(?:embed\/v2|player\/v1)\/(\d{8,25})/)?.[1];
    return id ? { provider: 'tiktok', src: `https://www.tiktok.com/player/v1/${id}`, height: 0, aspect: '9 / 16' } : null;
  }
  // An Instagram post or reel (a profile stays a social icon).
  if (host === 'instagram.com') {
    const m = u.pathname.match(/^\/(p|reel|tv)\/([\w-]{5,40})/);
    return m ? { provider: 'instagram', src: `https://www.instagram.com/${m[1] === 'tv' ? 'p' : m[1]}/${m[2]}/embed`, height: 0, aspect: '4 / 6' } : null;
  }
  return null;
}

/** Social icons recognised from a profile link. */
export function socialOf(url: string | null): string | null {
  if (!url) return null;
  if (/^mailto:/i.test(url)) return 'email';
  try {
    const host = new URL(url).hostname.replace(/^www\.|^m\./, '');
    const map: Record<string, string> = {
      'instagram.com': 'instagram', 'tiktok.com': 'tiktok', 'x.com': 'x', 'twitter.com': 'x', 'threads.net': 'threads',
      'threads.com': 'threads', 'facebook.com': 'facebook', 'youtube.com': 'youtube', 'linkedin.com': 'linkedin',
      'pinterest.com': 'pinterest', 'bsky.app': 'bluesky', 'spotify.com': 'spotify', 'open.spotify.com': 'spotify',
      'wa.me': 'whatsapp', 'whatsapp.com': 'whatsapp', 't.me': 'telegram', 'discord.gg': 'discord', 'discord.com': 'discord',
      'reddit.com': 'reddit', 'old.reddit.com': 'reddit', 'vk.com': 'vk', 'vk.ru': 'vk',
      'vimeo.com': 'vimeo', 'twitch.tv': 'twitch', 'snapchat.com': 'snapchat', 'story.snapchat.com': 'snapchat',
      'soundcloud.com': 'soundcloud', 'on.soundcloud.com': 'soundcloud', 'music.apple.com': 'applemusic',
      'kick.com': 'kick', 'medium.com': 'medium', 'substack.com': 'substack',
      'weibo.com': 'weibo', 'weibo.cn': 'weibo', 'naver.me': 'naver', 'naver.com': 'naver',
      'open.kakao.com': 'kakaotalk', 'pf.kakao.com': 'kakaotalk', 'line.me': 'line', 'lin.ee': 'line',
      'weixin.qq.com': 'wechat', 'u.wechat.com': 'wechat', 'wechat.com': 'wechat',
      'kuaishou.com': 'kuaishou', 'xiaohongshu.com': 'rednote', 'xhslink.com': 'rednote', 'rednote.com': 'rednote',
      'bilibili.com': 'bilibili', 'b23.tv': 'bilibili', 'qq.com': 'qq',
      'apps.apple.com': 'appstore', 'itunes.apple.com': 'appstore', 'play.google.com': 'googleplay',
    };
    if (map[host]) return map[host];
    // Profiles on a subdomain: name.substack.com, blog.naver.com, space.bilibili.com, qm.qq.com…
    const parent = SUBDOMAIN_HOSTS.find((h) => host.endsWith(`.${h}`));
    return parent ? map[parent] : null;
  } catch {
    return null;
  }
}

/** Sites whose profiles live on a subdomain (checked after the exact hosts, so weixin.qq.com stays WeChat). */
const SUBDOMAIN_HOSTS = ['substack.com', 'medium.com', 'naver.com', 'bilibili.com', 'kuaishou.com', 'line.me', 'qq.com', 'weibo.com', 'xiaohongshu.com'];

const SOCIAL_NAMES: Record<string, string> = {
  instagram: 'Instagram', tiktok: 'TikTok', x: 'X', threads: 'Threads', facebook: 'Facebook', youtube: 'YouTube',
  linkedin: 'LinkedIn', pinterest: 'Pinterest', bluesky: 'Bluesky', spotify: 'Spotify', whatsapp: 'WhatsApp',
  telegram: 'Telegram', email: 'Email', discord: 'Discord', reddit: 'Reddit', vk: 'VK',
  vimeo: 'Vimeo', twitch: 'Twitch', snapchat: 'Snapchat', soundcloud: 'SoundCloud', applemusic: 'Apple Music',
  kick: 'Kick', medium: 'Medium', substack: 'Substack', weibo: 'Weibo', naver: 'Naver', kakaotalk: 'KakaoTalk',
  line: 'LINE', wechat: 'WeChat', kuaishou: 'Kuaishou', rednote: 'RedNote', bilibili: 'bilibili', qq: 'QQ',
  appstore: 'App Store', googleplay: 'Google Play',
};

/**
 * What a pasted link should become: a player (Spotify, YouTube…), a social
 * icon (a profile on Instagram, TikTok…), or a plain button. Video and track
 * links on YouTube/Spotify become players; a channel or artist page that
 * can't play inline becomes a social icon.
 */
export function detectLink(raw: string): { kind: 'embed' | 'social' | 'link'; url: string; title: string } | null {
  const url = normalizeUrl(raw);
  if (!url) return null;
  if (embedFor(url)) {
    const e = embedFor(url)!;
    const names: Record<Embed['provider'], string> = { youtube: 'YouTube', spotify: 'Spotify', soundcloud: 'SoundCloud', apple_music: 'Apple Music', vimeo: 'Vimeo', tiktok: 'TikTok', instagram: 'Instagram' };
    return { kind: 'embed', url, title: names[e.provider] };
  }
  // The app's short share link: a player once it is followed (addBlock does that).
  if (isShortSoundcloud(url)) return { kind: 'embed', url, title: 'SoundCloud' };
  const social = socialOf(url);
  if (social) return { kind: 'social', url, title: SOCIAL_NAMES[social] ?? social };
  // The site's own name: shop.batik.example → "Batik".
  const parts = new URL(url).hostname.replace(/^www\./, '').split('.');
  const name = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  return { kind: 'link', url, title: name.charAt(0).toUpperCase() + name.slice(1) };
}
