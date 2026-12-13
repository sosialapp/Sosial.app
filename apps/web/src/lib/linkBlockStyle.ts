import { isMaterial, type Material, type TextAlign } from './linkDesign';
import { cleanBlockMotion, type BlockMotion } from './linkMotion';
import { socialOf } from './linkUrls';

/**
 * A block's own style (Sosial Pages phase 2, slice 2), stored in
 * link_blocks.style (p188): an icon beside its words, where the words sit,
 * and a look of its own instead of the page's buttons.
 *
 * Unset = the page's look, no icon: such a button renders exactly as before.
 * Pure: shared by the editor, the public page and the release schema.
 */

/** Icons offered from Lucide (rendered from lucide-react, by these names). */
export const LUCIDE_ICONS = [
  'Link', 'Globe', 'ExternalLink', 'ArrowRight', 'Play', 'Download', 'Send',
  'ShoppingBag', 'ShoppingCart', 'Store', 'Tag', 'Gift', 'CreditCard', 'DollarSign', 'Percent', 'Ticket',
  'Heart', 'Star', 'Sparkles', 'Zap', 'Flame', 'Crown', 'Diamond', 'Trophy', 'Rocket', 'Lightbulb',
  'Music', 'Headphones', 'Mic', 'Podcast', 'Radio', 'Video', 'Film', 'Tv', 'Camera', 'Image', 'Gamepad2',
  'BookOpen', 'Newspaper', 'PenLine', 'FileText', 'Bookmark', 'Megaphone',
  'Mail', 'MessageCircle', 'Phone', 'Bell', 'Calendar', 'CalendarCheck', 'Clock', 'MapPin', 'House',
  'User', 'Users', 'Briefcase', 'GraduationCap', 'Code', 'Palette', 'Wrench', 'Scissors', 'Shirt',
  'Coffee', 'Utensils', 'Plane', 'Car', 'Dumbbell', 'Leaf', 'Sun', 'Moon', 'Smile', 'ThumbsUp', 'Shield',
] as const;
export type LucideIconName = (typeof LUCIDE_ICONS)[number];

/** Brand marks offered (components/BrandIcon). */
export const BRAND_ICONS = [
  'instagram', 'tiktok', 'youtube', 'x', 'facebook', 'threads', 'linkedin', 'pinterest', 'bluesky',
  'telegram', 'discord', 'reddit', 'mastodon', 'whatsapp', 'email',
  'wordpress', 'devto', 'hashnode', 'ghost', 'vk', 'gmb', 'google',
  'vimeo', 'twitch', 'snapchat', 'spotify', 'soundcloud', 'applemusic', 'kick', 'medium', 'substack',
  'weibo', 'naver', 'kakaotalk', 'line', 'wechat', 'kuaishou', 'rednote', 'bilibili', 'qq', 'appstore', 'googleplay',
] as const;
export type BrandIconName = (typeof BRAND_ICONS)[number];

/** 'fill' takes the button's height and sits near its edge, like a channel pill's picture. */
export type IconSize = 'sm' | 'md' | 'lg' | 'xl' | 'fill';
export const ICON_SIZES: readonly IconSize[] = ['sm', 'md', 'lg', 'xl', 'fill'];
export type IconSide = 'left' | 'right';
/** How a social icon's brand mark is painted: the page text colour, black, white, or the platform's colour. */
export type BrandTone = 'brand' | 'black' | 'white';

export type BlockIcon =
  /** The brand of the site the button links to, when it's one we know. */
  | { kind: 'auto'; side?: IconSide; size?: IconSize }
  | { kind: 'lucide'; name: LucideIconName; side?: IconSide; size?: IconSize }
  | { kind: 'brand'; name: BrandIconName; side?: IconSide; size?: IconSize }
  /** A picture from the media library (its id; signed like other block pictures). */
  | { kind: 'image'; media_id: string; side?: IconSide; size?: IconSize };

/** An FAQ's own corners, like a link's shape; unset = the page's card corners. */
export type Corners = 'square' | 'semi' | 'round';
export const CORNERS_PX: Record<Corners, number> = { square: 0, semi: 12, round: 24 };
const isCorners = (v: unknown): v is Corners => typeof v === 'string' && v in CORNERS_PX;

export interface BlockStyle extends BlockMotion {
  icon?: BlockIcon;
  /** Where the words sit; unset = the page's alignment. */
  align?: TextAlign;
  /** A look of its own instead of the page's buttons. */
  material?: Material;
  color?: string;
  text?: string;
  /** Social icon: the platform's own colour, black, or white; unset = page text colour. */
  brand?: BrandTone;
  /** Picture icons: corner rounding, 0 = square, 50 = round. Unset = the old look. */
  iconRadius?: number;
  /** Own card look: background opacity, 0 = clear, 100 = solid. */
  opacity?: number;
  corners?: Corners;
}

/** Kinds whose button can take an icon, an alignment and a look of its own. */
export const STYLABLE_KINDS = ['link', 'embed', 'dropdown'] as const;
export const isStylable = (kind: string) => (STYLABLE_KINDS as readonly string[]).includes(kind);

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keep only known, well-formed style values. */
export function cleanBlockStyle(raw: unknown): BlockStyle {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: BlockStyle = {};
  const icon = cleanIcon(r.icon);
  if (icon) out.icon = icon;
  if (r.align === 'left' || r.align === 'center' || r.align === 'right') out.align = r.align;
  if (isMaterial(r.material)) out.material = r.material;
  if (typeof r.color === 'string' && HEX.test(r.color)) out.color = r.color;
  if (typeof r.text === 'string' && HEX.test(r.text)) out.text = r.text;
  if (r.brand === true || r.brand === 'brand') out.brand = 'brand';
  else if (r.brand === 'black' || r.brand === 'white') out.brand = r.brand;
  if (typeof r.iconRadius === 'number' && Number.isFinite(r.iconRadius)) {
    out.iconRadius = Math.round(Math.min(50, Math.max(0, r.iconRadius)));
  }
  if (typeof r.opacity === 'number' && Number.isFinite(r.opacity)) {
    out.opacity = Math.round(Math.min(100, Math.max(0, r.opacity)));
  }
  if (isCorners(r.corners)) out.corners = r.corners;
  return { ...out, ...cleanBlockMotion(r) };
}

/** Kinds that take an alignment and a card look of their own (besides motion), no icon: FAQ. */
export const ALIGNABLE_KINDS = ['faq'] as const;
export const isAlignable = (kind: string) => (ALIGNABLE_KINDS as readonly string[]).includes(kind);

/** Motion, a valid alignment and a card look (material, colours, opacity), for the alignable kinds. */
export function alignAndMotion(style: unknown): BlockStyle {
  const { align, material, color, text, opacity, corners, ...rest } = cleanBlockStyle(style);
  return { ...cleanBlockMotion(rest), ...(align ? { align } : {}), ...(material ? { material } : {}), ...(color ? { color } : {}), ...(text ? { text } : {}), ...(opacity !== undefined ? { opacity } : {}), ...(corners ? { corners } : {}) };
}

/** Only the motion part of a style (every kind can move; only buttons take icons and looks). */
export function motionOnly(style: unknown): BlockStyle {
  return cleanBlockMotion(style);
}

function cleanIcon(raw: unknown): BlockIcon | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const extra = {
    ...(r.side === 'left' || r.side === 'right' ? { side: r.side } : {}),
    ...((ICON_SIZES as readonly unknown[]).includes(r.size) ? { size: r.size as IconSize } : {}),
  } as { side?: IconSide; size?: IconSize };
  if (r.kind === 'auto') return { kind: 'auto', ...extra };
  if (r.kind === 'lucide' && (LUCIDE_ICONS as readonly string[]).includes(r.name as string)) return { kind: 'lucide', name: r.name as LucideIconName, ...extra };
  if (r.kind === 'brand' && (BRAND_ICONS as readonly string[]).includes(r.name as string)) return { kind: 'brand', name: r.name as BrandIconName, ...extra };
  if (r.kind === 'image' && typeof r.media_id === 'string' && UUID.test(r.media_id)) return { kind: 'image', media_id: r.media_id, ...extra };
  return undefined;
}

/** What to draw for a block's icon: a resolved mark, or nothing. */
export type ResolvedIcon =
  | { kind: 'lucide'; name: LucideIconName; side: IconSide; size: IconSize }
  | { kind: 'brand'; name: BrandIconName; side: IconSide; size: IconSize }
  | { kind: 'image'; media_id: string; side: IconSide; size: IconSize };

/** The icon to draw: 'auto' becomes the link's brand, or nothing when we don't know the site. */
export function resolveIcon(style: BlockStyle | null | undefined, url: string | null): ResolvedIcon | null {
  const icon = cleanBlockStyle(style).icon;
  if (!icon) return null;
  const side = icon.side ?? 'left';
  const size = icon.size ?? 'md';
  if (icon.kind === 'auto') {
    const brand = socialOf(url);
    return brand && (BRAND_ICONS as readonly string[]).includes(brand) ? { kind: 'brand', name: brand as BrandIconName, side, size } : null;
  }
  return { ...icon, side, size };
}

/** Icon sizes, in em of the button's text. */
export const ICON_EM: Record<IconSize, number> = { sm: 1, md: 1.25, lg: 1.75, xl: 2.25, fill: 2.75 };
