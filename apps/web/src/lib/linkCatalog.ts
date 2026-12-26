import type { LinkBlock, LinkBlockKind } from './linkPage';

/**
 * The Add sheet's catalogue: what people can put on a link page, by what they
 * want to do ("sell something", "show my TikToks") rather than by block kind.
 * Every entry is one of the real block kinds (lib/linkBlocks), sometimes with
 * its address started, so nothing here promises an integration Sosial doesn't
 * have. Pure: the editor and the tests read it.
 */

export type CatalogCategory = 'suggested' | 'basics' | 'shop' | 'social' | 'media' | 'contact';

export const CATALOG_CATEGORIES: { id: CatalogCategory | 'all'; label: string }[] = [
  { id: 'suggested', label: 'Suggested' },
  { id: 'basics', label: 'Links & text' },
  { id: 'shop', label: 'Shop' },
  { id: 'social', label: 'Social' },
  { id: 'media', label: 'Media' },
  { id: 'contact', label: 'Contact' },
  { id: 'all', label: 'View all' },
];

export interface CatalogItem {
  id: string;
  label: string;
  /** One line on what it does for the visitor. */
  desc: string;
  cats: CatalogCategory[];
  kind: LinkBlockKind;
  /** Fields the new block starts with (an address to finish, a title, its tab). */
  init?: Partial<Pick<LinkBlock, 'title' | 'url' | 'data' | 'layout'>>;
  /** A brand mark for its icon (components/BrandIcon), else the kind's icon. */
  brand?: string;
  /** A tint for its icon tile. */
  tint?: string;
}

export const CATALOG: CatalogItem[] = [
  // Links & text
  { id: 'link', label: 'Link', desc: 'A button to any website', cats: ['suggested', 'basics'], kind: 'link', tint: '#FFC62E' },
  { id: 'header', label: 'Title', desc: 'A heading that splits your page into sections', cats: ['basics'], kind: 'header', tint: '#E8E2D0' },
  { id: 'dropdown', label: 'Dropdown', desc: 'Several links folded under one button', cats: ['basics'], kind: 'dropdown', tint: '#D9E7FF' },
  { id: 'faq', label: 'FAQ', desc: 'Answer the questions people always ask', cats: ['suggested', 'basics', 'contact'], kind: 'faq', tint: '#E3F6EC' },
  { id: 'flip', label: 'Flip card', desc: 'A card that turns over: a picture, then the story', cats: ['basics'], kind: 'flip', tint: '#FCE7EE' },
  { id: 'banner', label: 'Banner', desc: 'A strip with words, a countdown or a picture', cats: ['suggested', 'basics', 'shop'], kind: 'banner', tint: '#FFE9B3' },
  { id: 'slides', label: 'Sliding banner', desc: 'Pictures visitors swipe through, each with its own words and link', cats: ['suggested', 'basics', 'shop', 'media'], kind: 'banner', init: { data: { look: 'slides', slides: [], auto: true, pin: 'top' } }, tint: '#FFE9B3' },
  { id: 'countdown', label: 'Countdown', desc: 'A timer to a launch, a sale or a live, in six styles', cats: ['suggested', 'basics', 'shop'], kind: 'countdown', tint: '#FFE1DA' },
  { id: 'image', label: 'Photo', desc: 'A picture from your device, with a caption and optional link', cats: ['suggested', 'basics', 'media'], kind: 'image', tint: '#F6E3C5' },

  // Shop
  { id: 'product', label: 'Product', desc: 'One thing for sale, with its photo and price', cats: ['suggested', 'shop'], kind: 'product', tint: '#FFD9C2' },
  { id: 'collection', label: 'Product collection', desc: 'Products with photos and prices: grid, carousel or showcase', cats: ['suggested', 'shop'], kind: 'collection', init: { layout: { tab: 'shop' } }, tint: '#FFD9C2' },
  { id: 'links-collection', label: 'Collection', desc: 'Group links as a list, grid, carousel or showcase', cats: ['suggested', 'basics'], kind: 'collection', init: { data: { items: [{ title: '', price: '', url: '' }], shop: 'list' }, layout: { tab: 'links' } }, tint: '#D9E7FF' },
  { id: 'shopee', label: 'Shopee or Lazada store', desc: 'Send people straight to your store', cats: ['shop'], kind: 'link', init: { title: 'Shop my store', url: 'https://shopee.com.my/' }, tint: '#FFD9C2' },

  // Social profiles: icons in the row under your bio.
  { id: 'instagram', label: 'Instagram', desc: 'Your profile, as an icon under your bio', cats: ['suggested', 'social'], kind: 'social', brand: 'instagram', init: { url: 'https://instagram.com/' } },
  { id: 'tiktok', label: 'TikTok', desc: 'Your profile, as an icon under your bio', cats: ['suggested', 'social'], kind: 'social', brand: 'tiktok', init: { url: 'https://tiktok.com/@' } },
  { id: 'youtube', label: 'YouTube', desc: 'Your channel, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'youtube', init: { url: 'https://youtube.com/@' } },
  { id: 'x', label: 'X', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'x', init: { url: 'https://x.com/' } },
  { id: 'facebook', label: 'Facebook', desc: 'Your page, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'facebook', init: { url: 'https://facebook.com/' } },
  { id: 'threads', label: 'Threads', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'threads', init: { url: 'https://threads.net/@' } },
  { id: 'linkedin', label: 'LinkedIn', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'linkedin', init: { url: 'https://linkedin.com/in/' } },
  { id: 'pinterest', label: 'Pinterest', desc: 'Your boards, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'pinterest', init: { url: 'https://pinterest.com/' } },
  { id: 'bluesky', label: 'Bluesky', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'bluesky', init: { url: 'https://bsky.app/profile/' } },
  { id: 'discord', label: 'Discord', desc: 'Your server invite, as an icon', cats: ['social', 'contact'], kind: 'social', brand: 'discord', init: { url: 'https://discord.gg/' } },
  { id: 'whatsapp-social', label: 'WhatsApp', desc: 'Your chat link, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'whatsapp', init: { url: 'https://wa.me/' } },
  { id: 'reddit-social', label: 'Reddit', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'reddit', init: { url: 'https://reddit.com/user/' } },
  { id: 'mastodon-social', label: 'Mastodon', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'mastodon', init: { url: 'https://mastodon.social/@' } },
  { id: 'telegram-social', label: 'Telegram icon', desc: 'Your channel, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'telegram', init: { url: 'https://t.me/' } },
  { id: 'snapchat', label: 'Snapchat', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'snapchat', init: { url: 'https://snapchat.com/add/' } },
  { id: 'twitch', label: 'Twitch', desc: 'Your channel, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'twitch', init: { url: 'https://twitch.tv/' } },
  { id: 'kick', label: 'Kick', desc: 'Your channel, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'kick', init: { url: 'https://kick.com/' } },
  { id: 'vimeo-social', label: 'Vimeo', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'vimeo', init: { url: 'https://vimeo.com/' } },
  { id: 'spotify-social', label: 'Spotify', desc: 'Your artist or podcast page, as an icon', cats: ['social'], kind: 'social', brand: 'spotify', init: { url: 'https://open.spotify.com/artist/' } },
  { id: 'soundcloud-social', label: 'SoundCloud', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'soundcloud', init: { url: 'https://soundcloud.com/' } },
  { id: 'applemusic-social', label: 'Apple Music', desc: 'Your artist page, as an icon', cats: ['social'], kind: 'social', brand: 'applemusic', init: { url: 'https://music.apple.com/' } },
  { id: 'medium', label: 'Medium', desc: 'Your blog, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'medium', init: { url: 'https://medium.com/@' } },
  { id: 'substack', label: 'Substack', desc: 'Your newsletter, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'substack', init: { url: 'https://substack.com/@' } },
  { id: 'vk', label: 'VK', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'vk', init: { url: 'https://vk.com/' } },
  { id: 'line', label: 'LINE', desc: 'Your LINE account, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'line', init: { url: 'https://line.me/R/ti/p/' } },
  { id: 'kakaotalk', label: 'KakaoTalk', desc: 'Your open chat or channel, as an icon', cats: ['social'], kind: 'social', brand: 'kakaotalk', init: { url: 'https://open.kakao.com/o/' } },
  { id: 'naver', label: 'Naver', desc: 'Your blog, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'naver', init: { url: 'https://blog.naver.com/' } },
  { id: 'wechat', label: 'WeChat', desc: 'Your WeChat link, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'wechat', init: { url: 'https://u.wechat.com/' } },
  { id: 'weibo', label: 'Weibo', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'weibo', init: { url: 'https://weibo.com/' } },
  { id: 'rednote', label: 'RedNote', desc: 'Your Xiaohongshu profile, as an icon', cats: ['social'], kind: 'social', brand: 'rednote', init: { url: 'https://www.xiaohongshu.com/user/profile/' } },
  { id: 'bilibili', label: 'bilibili', desc: 'Your space, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'bilibili', init: { url: 'https://space.bilibili.com/' } },
  { id: 'kuaishou', label: 'Kuaishou', desc: 'Your profile, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'kuaishou', init: { url: 'https://www.kuaishou.com/profile/' } },
  { id: 'qq', label: 'QQ', desc: 'Your QQ link, as an icon under your bio', cats: ['social'], kind: 'social', brand: 'qq', init: { url: 'https://qm.qq.com/' } },
  { id: 'email-social', label: 'Email', desc: 'Your inbox, as an icon under your bio', cats: ['social', 'contact'], kind: 'social', brand: 'email', tint: '#FFE1DA', init: { data: { email: '' } } },

  // Music & video: players that play right on the page.
  { id: 'video', label: 'Video clip', desc: 'Upload a short clip that plays on the page', cats: ['suggested', 'media'], kind: 'video', tint: '#E4E0FF' },
  { id: 'yt-video', label: 'YouTube video', desc: 'A video that plays without leaving your page', cats: ['media'], kind: 'embed', brand: 'youtube', init: { url: 'https://youtube.com/watch?v=' } },
  { id: 'tt-video', label: 'TikTok video', desc: 'One of your TikToks, playing on the page', cats: ['suggested', 'media'], kind: 'embed', brand: 'tiktok', init: { url: 'https://tiktok.com/@' } },
  { id: 'ig-post', label: 'Instagram post or reel', desc: 'A post or reel, playing on the page', cats: ['media'], kind: 'embed', brand: 'instagram', init: { url: 'https://instagram.com/p/' } },
  { id: 'spotify', label: 'Spotify', brand: 'spotify', desc: 'A track, album, playlist or podcast player', cats: ['media'], kind: 'embed', init: { url: 'https://open.spotify.com/' }, tint: '#D7F5E1' },
  { id: 'apple-music', label: 'Apple Music', brand: 'applemusic', desc: 'A song or album player', cats: ['media'], kind: 'embed', init: { url: 'https://music.apple.com/' }, tint: '#FFD6DD' },
  { id: 'soundcloud', label: 'SoundCloud', brand: 'soundcloud', desc: 'A track player', cats: ['media'], kind: 'embed', init: { url: 'https://soundcloud.com/' }, tint: '#FFE0CC' },
  { id: 'vimeo', label: 'Vimeo', brand: 'vimeo', desc: 'A video player', cats: ['media'], kind: 'embed', init: { url: 'https://vimeo.com/' }, tint: '#D6F0FA' },

  // Contact
  { id: 'whatsapp', label: 'WhatsApp', desc: 'A button that opens a chat with you', cats: ['suggested', 'contact'], kind: 'link', init: { title: 'Chat on WhatsApp', url: 'https://wa.me/' }, tint: '#D7F5E1' },
  { id: 'telegram', label: 'Telegram', desc: 'A button that opens a chat with you', cats: ['contact'], kind: 'link', brand: 'telegram', init: { title: 'Message me on Telegram', url: 'https://t.me/' } },
  { id: 'map', label: 'Google Maps', desc: 'A live map of your shop or studio, with directions', cats: ['suggested', 'contact'], kind: 'map', tint: '#D7F5E1' },
  { id: 'maps', label: 'Location link', desc: 'A button that opens your place on Google Maps', cats: ['contact'], kind: 'link', init: { title: 'Find us', url: 'https://maps.google.com/?q=' }, tint: '#D9E7FF' },
  { id: 'booking', label: 'Bookings', desc: 'Let people book a call or a session (Calendly, Cal.com…)', cats: ['contact', 'shop'], kind: 'link', init: { title: 'Book a session', url: 'https://calendly.com/' }, tint: '#E4E0FF' },
  { id: 'form', label: 'Form', desc: 'Collect sign-ups, orders, bookings or a survey, with answers saved for you', cats: ['suggested', 'basics', 'contact'], kind: 'form', tint: '#E4E0FF' },
  { id: 'contact-form', label: 'Contact form', desc: 'Name, email and a message, sent to your Responses', cats: ['contact'], kind: 'form', init: { title: 'Get in touch', data: { fields: [{ id: 'name01', type: 'short', label: 'Name', required: true }, { id: 'mail01', type: 'email', label: 'Email', required: true }, { id: 'msg001', type: 'long', label: 'Message', required: true }], submit: 'Send message' } }, tint: '#E4E0FF' },
  { id: 'gform', label: 'Google Form link', desc: 'A button to a Google Form you already have', cats: ['contact'], kind: 'link', init: { title: 'Fill in the form', url: 'https://forms.gle/' }, tint: '#E4E0FF' },
];

/** The big tiles across the top of Suggested: the four things most pages start with. */
export const QUICK_TILES = ['link', 'links-collection', 'product', 'header'] as const;

/** Catalogue entries for a category, or those matching a search (name or description). */
export function catalogFor(cat: CatalogCategory | 'all', query = ''): CatalogItem[] {
  const q = query.trim().toLowerCase();
  if (q) return CATALOG.filter((c) => c.label.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q) || c.kind.includes(q));
  return cat === 'all' ? CATALOG : CATALOG.filter((c) => c.cats.includes(cat));
}

/** True when the search box holds a web address rather than words to search for. */
export const looksLikeUrl = (s: string) => {
  const t = s.trim();
  return !!t && !/\s/.test(t) && (/^https?:\/\//i.test(t) || /^[\w-]+(\.[\w-]+)+(\/|$)/.test(t));
};
