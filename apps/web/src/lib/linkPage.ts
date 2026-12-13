import type { PlanKey } from './billing/plans';
import type { PageProfile } from './linkProfile';
import type { LinkBlockData, LinkBlockKind } from './linkBlocks';
import type { BlockLayout, PageLayout } from './linkLayout';
import type { BlockStyle } from './linkBlockStyle';
import { cleanBgDesktop, cleanBgFx, overlayCss, type BgDesktop, type BgFx } from './linkBackground';
import { cleanPageMotion, type PageMotion } from './linkMotion';
import { blendHex, buildTokens, cleanTune, cssVars, isMaterial, MATERIALS, PILL, type DesignTokens, type Material, type Tune } from './linkDesign';
import { cleanStickers, type Sticker } from './linkStickers';
import { PARALLAX_SCENES } from './linkParallax';
import { asciiStill } from './linkAscii';

/**
 * Link pages (p184): a link-in-bio page per brand at <site>/@handle.
 * Shared by the public page (server), the editor and its live preview.
 * Pure: no I/O here.
 */

export type LinkTheme = keyof typeof THEMES;

// Block kinds and their data live in the block registry (lib/linkBlocks);
// link parsing in lib/linkUrls. Re-exported for existing imports.
export {
  BLOCK_ITEMS_MAX, BLOCK_KINDS, BLOCKS, blockSummary, cleanBlockData, FAQ_A_MAX, FAQ_Q_MAX,
  type BlockDef, type DropdownItem, type FaqItem, type FlipSide, type LinkBlockData, type LinkBlockKind,
} from './linkBlocks';
export { detectLink, embedFor, isShortSoundcloud, normalizeUrl, socialOf, type Embed } from './linkUrls';

/** A button's material (see lib/linkDesign). */
export type ButtonStyle = Material;
export type ButtonShape = 'square' | 'rounded' | 'pill';
/** flat / gradient / image / video, or a pattern drawn in CSS (color = base, color2 = the pattern). */
export type BgKind = 'flat' | 'gradient' | 'image' | 'video' | 'polka' | 'stripe' | 'waves' | 'zigzag' | 'grid' | 'liquid' | 'sand' | 'silk' | 'topo' | 'pixel' | 'tunnel' | 'ascii' | 'meadow' | 'cyber' | 'quest' | 'deep_space' | 'haunted_forest' | 'neon_city' | 'sakura' | 'sunny_meadow';
export const BG_PATTERNS = ['polka', 'stripe', 'waves', 'zigzag'] as const;
/** Backgrounds whose own point is movement: on by default, still frame where motion is off. */
export const BG_ALIVE = ['waves', 'liquid', 'sand', 'silk', 'topo', 'pixel', 'tunnel', 'ascii', 'deep_space', 'haunted_forest', 'neon_city', 'sakura', 'sunny_meadow'] as const;
export const BG_KINDS: { value: BgKind; label: string }[] = [
  { value: 'flat', label: 'Flat colour' },
  { value: 'gradient', label: 'Gradient' },
  { value: 'image', label: 'Image' },
  { value: 'video', label: 'Video' },
  { value: 'stripe', label: 'Stripes' },
  { value: 'waves', label: 'Waves' },
  { value: 'zigzag', label: 'Zigzag' },
  { value: 'grid', label: 'Grid' },
  { value: 'liquid', label: 'Liquid' },
  { value: 'sand', label: 'Sand' },
  { value: 'silk', label: 'Silk' },
  { value: 'topo', label: 'Topographic' },
  { value: 'pixel', label: 'Pixel scene' },
  { value: 'tunnel', label: '3D grid' },
  { value: 'ascii', label: 'ASCII' },
  { value: 'deep_space', label: 'Deep space' },
  { value: 'haunted_forest', label: 'Haunted forest' },
  { value: 'neon_city', label: 'Neon city' },
  { value: 'sakura', label: 'Sakura dusk' },
  { value: 'sunny_meadow', label: 'Sunny meadow' },
];
/** Scenes kept for existing styles/pages but no longer offered in the wallpaper picker. */
const HIDDEN_BG_KINDS: BgKind[] = ['meadow', 'cyber', 'quest'];
const ALL_BG_KINDS = new Set<BgKind>([...BG_KINDS.map((k) => k.value), ...HIDDEN_BG_KINDS]);

/** The user's overrides on top of the theme preset (link_pages.appearance). */
export interface LinkAppearance {
  /** media_id: the background picture (kind 'image') or clip (kind 'video'). motion: the
   *  background follows the phone's tilt (mouse on desktop); on by default for aurora and liquid. */
  bg?: {
    kind: BgKind;
    color: string;
    color2?: string;
    /** ASCII only: a second ink that flows into color2 like the Liquid colours; unset = one ink. */
    color3?: string;
    media_id?: string;
    motion?: boolean;
  };
  button?: { style?: ButtonStyle; shape?: ButtonShape; color?: string; text?: string };
  font?: string;
  text?: string;
  /** Cards and panels (FAQ, dropdown, product, flip text): their own material and colours; unset = the buttons'. */
  card?: { style?: Material; color?: string; text?: string };
  /** Fine-tune adjustments on top of the theme (lib/linkDesign Tune). */
  tune?: Tune;
  /** Overlay and blur over the background (lib/linkBackground). */
  bgFx?: BgFx;
  /** A different background on wide screens (lib/linkBackground). */
  bgDesktop?: BgDesktop;
  /** Entrance and hover animations (lib/linkMotion). */
  motion?: PageMotion;
  /** The name's own font and colour; unset = the page font and text colour. */
  title?: { font?: string; color?: string };
  /** Decorations over the page (lib/linkStickers). */
  stickers?: Sticker[];
}

export interface LinkPage {
  id: string;
  handle: string;
  title: string;
  bio: string;
  avatar_media_id: string | null;
  theme: string;
  appearance: LinkAppearance;
  published: boolean;
  show_branding: boolean;
  show_latest_posts: boolean;
  /** Stack or bento grid (p187, lib/linkLayout). Missing = the single column. */
  layout?: PageLayout;
  /** Headline, location, cover and header layout (p189, lib/linkProfile). Missing = the plain header. */
  profile?: PageProfile;
  /** The random code a form page is shared under, <site>/f/<code> (p242). Set by the database. */
  form_code?: string;
}

export interface LinkBlock {
  id: string;
  page_id: string;
  position: number;
  kind: LinkBlockKind;
  title: string;
  subtitle: string;
  url: string | null;
  price: string;
  media_id: string | null;
  /** Flip card: the back picture (media_id is the front). */
  media2_id: string | null;
  /** FAQ / dropdown items and flip card sides (p185); see cleanBlockData. */
  data: LinkBlockData;
  visible: boolean;
  /** Its size in a bento grid (p187, lib/linkLayout). Missing = its kind's default. */
  layout?: BlockLayout;
  /** Icon, alignment and a look of its own (p188, lib/linkBlockStyle). Missing = the page's. */
  style?: BlockStyle;
}

/** A recent post shown when "latest posts" is on. */
export interface LinkLatestPost {
  id: string;
  provider: string;
  text: string;
  url: string;
}

/** The page the editor opened last (its id), so the rail's sections stay on it. */
export const LINK_PAGE_COOKIE = 'sosial_link_page';

/** Mirrors plan_limits.link_pages (p224); the database enforces it. CHANGE TOGETHER. */
export const LINK_PAGE_LIMITS: Record<PlanKey, number | null> = { free: 2, solo: 5, team: 15, business: 50, ultimate: null };
/** How far back each plan's click stats go (days). */
/** Layers (blocks) one link page can hold, the same on every plan. The
 *  database enforces it too (link_block_limit trigger, p197). */
export const LINK_BLOCK_LIMIT = 15;

export const LINK_STATS_DAYS: Record<PlanKey, number> = { free: 7, solo: 90, team: 365, business: 365, ultimate: 365 };
/** Free pages always show the "Made with Sosial" footer. */
export const canHideBranding = (plan: PlanKey) => plan !== 'free';

export const HANDLE_RE = /^[a-z0-9][a-z0-9_.]{1,28}[a-z0-9_]$/;

/**
 * A new form page's handle: nobody types or sees it (the form is shared at
 * /f/<code>, p242), so it's random and says nothing about who made the form.
 */
export function randomFormHandle(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `form_${Array.from(bytes, (b) => abc[b % abc.length]).join('')}`;
}
/** A form's link code, <site>/f/<code>: eight letters and digits (p242). */
export const FORM_CODE_RE = /^[A-Za-z0-9]{8}$/;

/**
 * A new form's link code, made in the browser so the create dialog can show
 * the real link before the form exists. The database keeps it when it's well
 * formed and free, and makes its own otherwise (p245). Same alphabet as
 * link_form_code(); bytes of 248 and up are skipped so every character is
 * equally likely.
 */
export function randomFormCode(): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < 8) out += abc[b % abc.length];
    }
  }
  return out;
}

/** Mirrors the reserved list in link_page_check (p184). */
export const RESERVED_HANDLES = new Set([
  'admin', 'api', 'app', 'auth', 'billing', 'blog', 'compare', 'dashboard', 'docs', 'help', 'login',
  'logout', 'post', 'pricing', 'privacy', 'profile', 'settings', 'signup', 'sosial', 'support',
  'team', 'terms', 'www', 'mail', 'status', 'about', 'features', 'resources', 'answers', 'official', 'go',
]);

/** Three-character names are the reserved short space (p224): Ultimate only. */
export const SHORT_HANDLE_LENGTH = 3;

/** Why a handle can't be used, or null when it can. `plan` gates short names;
 *  callers without a plan pass nothing and the database decides. */
export function handleProblem(raw: string, plan: PlanKey = 'ultimate'): string | null {
  const h = raw.trim().toLowerCase().replace(/^@/, '');
  if (h.length < 3) return 'Use at least 3 characters.';
  if (h.length > 30) return 'Use 30 characters or fewer.';
  if (!HANDLE_RE.test(h)) return 'Use letters, numbers, dots and underscores. Start with a letter or number.';
  if (RESERVED_HANDLES.has(h)) return 'That name is reserved. Try another.';
  if (h.length === SHORT_HANDLE_LENGTH && plan !== 'ultimate') return 'Three-character names are reserved for Ultimate.';
  return null;
}

export function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, '');
}

/** Move the item at `from` to `to` (pure; drag-and-drop reordering). */
export function moveTo<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const out = list.slice();
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

interface ThemeDef {
  label: string;
  bg: string;
  /** Second colour: a top-to-bottom gradient, or the pattern's colour when `pattern` is set. */
  bg2?: string;
  pattern?: (typeof BG_PATTERNS)[number];
  fg: string;
  muted: string;
  /** Button fill (or outline colour for outline themes) and its text. */
  card: string;
  cardFg: string;
  accent: string;
  accentFg: string;
  style: ButtonStyle;
  shape: ButtonShape;
  font: string;
}

/** Presets. Every one is free; the user can override any part in Appearance. */
export const THEMES = {
  light: { label: 'Paper', bg: '#F7F6F2', fg: '#17150F', muted: '#6B675C', card: '#FFFFFF', cardFg: '#17150F', accent: '#FFC62E', accentFg: '#17150F', style: 'soft', shape: 'rounded', font: 'Plus Jakarta Sans' },
  dark: { label: 'Night', bg: '#121212', fg: '#F5F2EA', muted: '#A8A397', card: '#1E1D1A', cardFg: '#F5F2EA', accent: '#FFC62E', accentFg: '#17150F', style: 'fill', shape: 'rounded', font: 'Plus Jakarta Sans' },
  bolt: { label: 'Bolt', bg: '#FFC62E', fg: '#17150F', muted: '#5A4A14', card: '#17150F', cardFg: '#FFF7DC', accent: '#17150F', accentFg: '#FFC62E', style: 'fill', shape: 'pill', font: 'Plus Jakarta Sans' },
  sand: { label: 'Sand', bg: '#EFE6D6', fg: '#2B2216', muted: '#7A6A52', card: '#FBF6EC', cardFg: '#2B2216', accent: '#C2652A', accentFg: '#FFFFFF', style: 'soft', shape: 'rounded', font: 'DM Serif Display' },
  ink: { label: 'Ink', bg: '#0F1B2D', fg: '#EAF1FB', muted: '#93A4BD', card: '#18283F', cardFg: '#EAF1FB', accent: '#5EA8FF', accentFg: '#0F1B2D', style: 'fill', shape: 'rounded', font: 'Inter' },
  mono: { label: 'Mono', bg: '#FFFFFF', fg: '#111111', muted: '#666666', card: '#111111', cardFg: '#111111', accent: '#111111', accentFg: '#FFFFFF', style: 'hard', shape: 'square', font: 'Space Grotesk' },
  mint: { label: 'Mint', bg: '#E3F6EC', fg: '#0F3B27', muted: '#4E7A64', card: '#0F3B27', cardFg: '#0F3B27', accent: '#0F3B27', accentFg: '#E3F6EC', style: 'outline', shape: 'pill', font: 'DM Sans' },
  blush: { label: 'Blush', bg: '#FCE7EE', fg: '#4A1630', muted: '#8C5670', card: '#FFFFFF', cardFg: '#4A1630', accent: '#E0457B', accentFg: '#FFFFFF', style: 'soft', shape: 'pill', font: 'Poppins' },
  sky: { label: 'Sky', bg: '#DDEEFF', bg2: '#F4F9FF', fg: '#0D2A4A', muted: '#4F6B8A', card: '#FFFFFF', cardFg: '#0D2A4A', accent: '#2F7BF5', accentFg: '#FFFFFF', style: 'soft', shape: 'rounded', font: 'DM Sans' },
  sunset: { label: 'Sunset', bg: '#FF8A5B', bg2: '#FFD166', fg: '#3A1405', muted: '#6B3418', card: '#FFF6EC', cardFg: '#3A1405', accent: '#3A1405', accentFg: '#FFF6EC', style: 'fill', shape: 'pill', font: 'Poppins' },
  grape: { label: 'Grape', bg: '#5B2A86', bg2: '#C04FD1', fg: '#FFFFFF', muted: '#EBD7F5', card: '#FFFFFF', cardFg: '#FFFFFF', accent: '#FFFFFF', accentFg: '#5B2A86', style: 'outline', shape: 'pill', font: 'Space Grotesk' },
  forest: { label: 'Forest', bg: '#14281D', bg2: '#2E5A3E', fg: '#F1F5EC', muted: '#B9C9B0', card: '#F1F5EC', cardFg: '#14281D', accent: '#D9F26B', accentFg: '#14281D', style: 'fill', shape: 'rounded', font: 'DM Serif Display' },
  leaf: { label: 'Leaf', bg: '#FFFFFF', fg: '#12301C', muted: '#5C7364', card: '#3DDC6E', cardFg: '#0B2614', accent: '#3DDC6E', accentFg: '#0B2614', style: 'fill', shape: 'rounded', font: 'Inter' },
  cobalt: { label: 'Cobalt', bg: '#FFFFFF', fg: '#0E1B3D', muted: '#5A6788', card: '#2A62D8', cardFg: '#FFFFFF', accent: '#2A62D8', accentFg: '#FFFFFF', style: 'fill', shape: 'rounded', font: 'Inter' },
  charcoal: { label: 'Charcoal', bg: '#2A3034', fg: '#F4F5F5', muted: '#A9B1B5', card: '#FFFFFF', cardFg: '#2A3034', accent: '#FFFFFF', accentFg: '#2A3034', style: 'fill', shape: 'rounded', font: 'Inter' },
  fog: { label: 'Fog', bg: '#E8EBEE', fg: '#1D2228', muted: '#69727C', card: '#FFFFFF', cardFg: '#1D2228', accent: '#1D2228', accentFg: '#FFFFFF', style: 'fill', shape: 'rounded', font: 'DM Sans' },
  dusk: { label: 'Dusk', bg: '#7A8592', bg2: '#1E232B', fg: '#FFFFFF', muted: '#D2D7DD', card: '#FFFFFF', cardFg: '#FFFFFF', accent: '#FFFFFF', accentFg: '#1E232B', style: 'outline', shape: 'pill', font: 'Inter' },
  bloom: { label: 'Bloom', bg: '#E83DF0', bg2: '#7B23A6', fg: '#FFFFFF', muted: '#F6D3FA', card: '#FFFFFF', cardFg: '#FFFFFF', accent: '#FFFFFF', accentFg: '#7B23A6', style: 'outline', shape: 'pill', font: 'Poppins' },
  ember: { label: 'Ember', bg: '#C8200E', bg2: '#7A0A1E', fg: '#FFFFFF', muted: '#F6CFC9', card: '#FFFFFF', cardFg: '#FFFFFF', accent: '#FFFFFF', accentFg: '#7A0A1E', style: 'outline', shape: 'pill', font: 'Inter' },
  ocean: { label: 'Ocean', bg: '#4AA6C9', bg2: '#0C2C8F', fg: '#FFFFFF', muted: '#D4ECF5', card: '#FFFFFF', cardFg: '#FFFFFF', accent: '#FFFFFF', accentFg: '#0C2C8F', style: 'outline', shape: 'pill', font: 'Inter' },
  dots: { label: 'Dots', bg: '#B9A6F5', bg2: '#D6CAFA', pattern: 'polka', fg: '#2A1B5C', muted: '#4D3F82', card: '#FFFFFF', cardFg: '#2A1B5C', accent: '#2A1B5C', accentFg: '#FFFFFF', style: 'hard', shape: 'rounded', font: 'Space Grotesk' },
  candy: { label: 'Candy', bg: '#FFE3EC', bg2: '#FFCFDE', pattern: 'stripe', fg: '#5A1231', muted: '#8E4A66', card: '#FFFFFF', cardFg: '#5A1231', accent: '#E0457B', accentFg: '#FFFFFF', style: 'soft', shape: 'pill', font: 'Poppins' },
  lagoon: { label: 'Lagoon', bg: '#E4F6FB', bg2: '#8FD3E8', pattern: 'waves', fg: '#0B3442', muted: '#3F6B7A', card: '#0B3442', cardFg: '#FFFFFF', accent: '#0B3442', accentFg: '#FFFFFF', style: 'fill', shape: 'pill', font: 'DM Sans' },
  zigzag: { label: 'Zigzag', bg: '#3A3F47', bg2: '#4A505A', pattern: 'zigzag', fg: '#FFFFFF', muted: '#C9CDD3', card: '#FFC62E', cardFg: '#17150F', accent: '#FFC62E', accentFg: '#17150F', style: 'hard', shape: 'square', font: 'Space Grotesk' },
} satisfies Record<string, ThemeDef>;

/** Deterministic pseudo-random in 0..1, for the painted scenes. */
const rnd = (n: number) => {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};
const svgUrl = (svg: string, c1: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / cover no-repeat, ${c1}`;

/** A bright pixel meadow, like a friendly old desktop. */
function meadowScene(c1: string, c2: string): string {
  const s1 = c1.slice(0, 7);
  const s2 = c2.slice(0, 7);
  const skyTop = blendHex(s1, '#FFFFFF', 0.24);
  const skyLow = blendHex(s1, '#FFFFFF', 0.62);
  const grass = s2;
  const grassLight = blendHex(s2, '#FFFFFF', 0.32);
  const grassDark = blendHex(s2, '#000000', 0.26);
  const far = blendHex(s2, s1, 0.55);
  const leaf = blendHex(s2, '#FFFFFF', 0.12);
  let flowers = '';
  for (let i = 0; i < 20; i += 1) {
    const x = Math.round(12 + rnd(i + 2) * 374);
    const y = Math.round(506 + rnd(i + 30) * 172);
    const col = i % 3 === 0 ? '#FFE36E' : i % 3 === 1 ? '#FF9EC4' : '#FFFFFF';
    flowers += `<rect x='${x}' y='${y}' width='3' height='3' fill='${col}'/><rect x='${x + 4}' y='${y + 2}' width='2' height='2' fill='${col}' opacity='.7'/>`;
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 700' preserveAspectRatio='xMidYMid slice' shape-rendering='crispEdges'>
    <defs>
      <linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='${skyTop}'/><stop offset='1' stop-color='${skyLow}'/></linearGradient>
      <linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='${grassLight}'/><stop offset='1' stop-color='${grass}'/></linearGradient>
      <radialGradient id='sun'><stop offset='0' stop-color='#FFFDF0'/><stop offset='1' stop-color='#FFD86B'/></radialGradient>
    </defs>
    <rect width='400' height='700' fill='url(#s)'/>
    <circle cx='312' cy='118' r='66' fill='#FFF6C4' opacity='.17'/>
    <circle cx='312' cy='118' r='38' fill='url(#sun)'/>
    <g fill='#FFFFFF' opacity='.92'>
      <rect x='34' y='162' width='100' height='18'/><rect x='50' y='148' width='64' height='16'/><rect x='68' y='136' width='30' height='14'/>
      <rect x='232' y='92' width='82' height='15'/><rect x='246' y='80' width='48' height='12'/>
      <rect x='300' y='212' width='66' height='13'/><rect x='314' y='202' width='32' height='10'/>
    </g>
    <g fill='#CFE9FF' opacity='.55'><rect x='40' y='180' width='88' height='7'/><rect x='238' y='107' width='70' height='5'/><rect x='306' y='225' width='54' height='4'/></g>
    <path d='M0 444 C 56 414 108 430 154 448 C 208 468 250 430 300 438 C 346 446 380 430 400 438 L400 700 L0 700Z' fill='${far}' opacity='.6'/>
    <path d='M0 524 C 66 464 138 508 208 486 C 286 462 338 502 400 478 L400 700 L0 700Z' fill='url(#g)'/>
    <path d='M0 596 C 82 560 166 612 246 582 C 318 556 362 584 400 568 L400 700 L0 700Z' fill='${grassDark}' opacity='.5'/>
    <g><rect x='58' y='470' width='7' height='38' fill='#6B4A2C'/><rect x='40' y='440' width='42' height='30' fill='${leaf}'/><rect x='48' y='426' width='26' height='18' fill='${leaf}'/><rect x='34' y='452' width='54' height='10' fill='${leaf}'/></g>
    ${flowers}
  </svg>`;
  return svgUrl(svg, s1);
}

/** A neon city: dark towers, lit windows, signs and rain. */
function cyberScene(c1: string, c2: string): string {
  const s1 = c1.slice(0, 7);
  const s2 = c2.slice(0, 7);
  const skyTop = blendHex(s1, '#000000', 0.25);
  const skyLow = blendHex(s1, '#3A0B5E', 0.7);
  const far = blendHex('#1B1433', s1, 0.12);
  const near = blendHex('#2B204E', s1, 0.08);
  const neon = s2;
  const neon2 = blendHex(s2, '#FF2BD6', 0.55);
  let farBlocks = '';
  let windows = '';
  let rain = '';
  for (let i = 0; i < 14; i += 1) {
    const w = Math.round(24 + rnd(i) * 26);
    const h = Math.round(70 + rnd(i + 20) * 110);
    const x = Math.round(i * 32 - 18);
    farBlocks += `<rect x='${x}' y='${470 - h}' width='${w}' height='${h}' fill='${far}'/>`;
    if (i % 2 === 0) {
      for (let y = 470 - h + 8; y < 458; y += 10) {
        windows += `<rect x='${x + 5 + (y % 3)}' y='${y}' width='3' height='2' fill='${neon2}' opacity='.55'/>`;
      }
    }
  }
  const nearBlocks: string[] = [];
  const nearWindows: string[] = [];
  const blocks: [number, number, number, number][] = [
    [-8, 214, 64, 264], [46, 330, 44, 150], [92, 300, 34, 180],
    [270, 288, 46, 190], [308, 250, 52, 228], [352, 316, 48, 160],
  ];
  for (const [x, y, w, h] of blocks) {
    nearBlocks.push(`<rect x='${x}' y='${y}' width='${w}' height='${h}' fill='${near}'/>`);
    nearBlocks.push(`<rect x='${x}' y='${y}' width='2' height='${h}' fill='${neon}' opacity='.55'/>`);
    nearBlocks.push(`<rect x='${x + w - 2}' y='${y}' width='2' height='${h}' fill='${neon2}' opacity='.22'/>`);
    nearBlocks.push(`<rect x='${x}' y='${y}' width='${w}' height='2' fill='${neon}' opacity='.35'/>`);
    for (let wy = y + 8; wy < y + h - 8; wy += 12) {
      for (let wx = x + 6; wx < x + w - 4; wx += 9) {
        if (rnd(wx + wy) > 0.2) nearWindows.push(`<rect x='${wx}' y='${wy}' width='3' height='4' fill='${rnd(wx * wy) > 0.5 ? neon : neon2}' opacity='.85'/>`);
      }
    }
  }
  for (let i = 0; i < 46; i += 1) {
    const x = Math.round(rnd(i + 70) * 420 - 10);
    const y = Math.round(rnd(i + 120) * 560 + 40);
    rain += `<line x1='${x}' y1='${y}' x2='${x - 7}' y2='${y + 26}' stroke='#A8E9FF' stroke-width='1' opacity='.12'/>`;
  }
  // A lit tower on the left edge stays visible beside the page content.
  let leftWindows = '';
  for (let wy = 238; wy < 448; wy += 13) {
    for (let wx = 6; wx < 50; wx += 11) {
      if (rnd(wx * 3 + wy) > 0.22) leftWindows += `<rect x='${wx}' y='${wy}' width='3' height='4' fill='${rnd(wx + wy) > 0.45 ? neon : neon2}' opacity='.85'/>`;
    }
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 700' preserveAspectRatio='xMidYMid slice'>
    <defs>
      <linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='${skyTop}'/><stop offset='1' stop-color='${skyLow}'/></linearGradient>
      <linearGradient id='r' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='${near}'/><stop offset='1' stop-color='#05020C'/></linearGradient>
      <filter id='glow' x='-60%' y='-60%' width='220%' height='220%'><feGaussianBlur stdDeviation='5' result='b'/><feMerge><feMergeNode in='b'/><feMergeNode in='SourceGraphic'/></feMerge></filter>
    </defs>
    <rect width='400' height='700' fill='url(#s)'/>
    <circle cx='200' cy='152' r='72' fill='none' stroke='${neon}' stroke-width='1.5' opacity='.35' filter='url(#glow)'/>
    <ellipse cx='200' cy='152' rx='104' ry='34' fill='none' stroke='${neon2}' stroke-width='2' opacity='.35' transform='rotate(-18 200 152)' filter='url(#glow)'/>
    ${farBlocks}
    ${nearBlocks.join('')}
    <rect x='0' y='216' width='62' height='254' fill='${near}'/>
    <rect x='0' y='216' width='2' height='254' fill='${neon}' opacity='.6'/>
    <rect x='0' y='204' width='62' height='10' fill='${neon2}' opacity='.28' filter='url(#glow)'/>
    ${leftWindows}
    <rect x='0' y='470' width='400' height='230' fill='url(#r)'/>
    <ellipse cx='200' cy='468' rx='230' ry='30' fill='${neon}' opacity='.1' filter='url(#glow)'/>
    <rect x='14' y='248' width='26' height='142' fill='${neon2}' opacity='.18' filter='url(#glow)'/>
    <rect x='20' y='258' width='12' height='118' fill='${neon2}' opacity='.72'/>
    <rect x='24' y='266' width='2' height='100' fill='#FFFFFF' opacity='.8'/>
    <rect x='350' y='286' width='26' height='138' fill='${neon}' opacity='.18' filter='url(#glow)'/>
    <rect x='356' y='296' width='14' height='116' fill='${neon}' opacity='.78'/>
    <rect x='362' y='304' width='2' height='96' fill='#FFFFFF' opacity='.85'/>
    <rect x='0' y='474' width='400' height='2' fill='${neon}' opacity='.4' filter='url(#glow)'/>
    <rect x='120' y='470' width='80' height='4' fill='${neon2}' opacity='.22' filter='url(#glow)'/>
    <rect x='250' y='470' width='90' height='4' fill='${neon}' opacity='.22' filter='url(#glow)'/>
    ${windows}
    ${nearWindows.join('')}
    ${rain}
  </svg>`;
  return svgUrl(svg, s1);
}

/** A pixel sky-island quest: floating grass, a castle, a glowing portal. */
function questScene(c1: string, c2: string): string {
  const s1 = c1.slice(0, 7);
  const s2 = c2.slice(0, 7);
  const skyTop = blendHex(s1, '#2347B8', 0.35);
  const skyLow = blendHex(s1, '#FFFFFF', 0.48);
  const grass = s2;
  const grassLight = blendHex(s2, '#FFFFFF', 0.35);
  const grassDark = blendHex(s2, '#000000', 0.28);
  const rock = '#4B3A78';
  const rockDark = '#2E244F';
  let stars = '';
  for (let i = 0; i < 42; i += 1) {
    const x = Math.round(rnd(i + 5) * 390);
    const y = Math.round(20 + rnd(i + 44) * 300);
    stars += `<rect x='${x}' y='${y}' width='${i % 7 === 0 ? 3 : 2}' height='${i % 7 === 0 ? 3 : 2}' fill='#FFFFFF' opacity='${i % 3 === 0 ? 0.9 : 0.5}'/>`;
  }
  const island = (x: number, y: number, w: number, h: number, withCastle: boolean, withPortal: boolean) => `
    <rect x='${x}' y='${y}' width='${w}' height='8' fill='${grassLight}'/>
    <rect x='${x}' y='${y + 8}' width='${w}' height='4' fill='${grass}'/>
    <polygon points='${x},${y + 12} ${x + w},${y + 12} ${x + w - 10},${y + h} ${x + 10},${y + h}' fill='${rock}'/>
    <polygon points='${x + 10},${y + h} ${x + w - 10},${y + h} ${x + w - 18},${y + h - 18} ${x + 18},${y + h - 18}' fill='${rockDark}'/>
    <rect x='${x + 16}' y='${y + 18}' width='3' height='${Math.round(h * 0.4)}' fill='${rockDark}' opacity='.55'/>
    ${withCastle ? `
      <rect x='${x + 18}' y='${y - 30}' width='12' height='34' fill='#C9BDF5'/>
      <rect x='${x + 34}' y='${y - 46}' width='18' height='50' fill='#D8CEFF'/>
      <rect x='${x + 58}' y='${y - 26}' width='10' height='30' fill='#C9BDF5'/>
      <polygon points='${x + 54},${y - 26} ${x + 63},${y - 42} ${x + 72},${y - 26}' fill='${grassDark}'/>
      <polygon points='${x + 30},${y - 46} ${x + 43},${y - 66} ${x + 56},${y - 46}' fill='#8B5CD6'/>
      <rect x='${x + 42}' y='${y - 68}' width='2' height='12' fill='#FFE36E'/>
      <rect x='${x + 44}' y='${y - 68}' width='9' height='5' fill='#FF5C9E'/>
    ` : ''}
    ${withPortal ? `
      <g filter='url(#glow)'>
        <ellipse cx='${x + Math.round(w * 0.72)}' cy='${y - 10}' rx='20' ry='30' fill='none' stroke='#8FE9FF' stroke-width='5'/>
        <ellipse cx='${x + Math.round(w * 0.72)}' cy='${y - 10}' rx='13' ry='22' fill='none' stroke='#FFFFFF' stroke-width='2'/>
        <rect x='${x + Math.round(w * 0.72) - 13}' y='${y - 12}' width='26' height='30' fill='#7FE3FF' opacity='.22'/>
      </g>
    ` : ''}
  `;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 700' preserveAspectRatio='xMidYMid slice' shape-rendering='crispEdges'>
    <defs>
      <linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='${skyTop}'/><stop offset='1' stop-color='${skyLow}'/></linearGradient>
      <filter id='glow' x='-80%' y='-80%' width='260%' height='260%'><feGaussianBlur stdDeviation='4' result='b'/><feMerge><feMergeNode in='b'/><feMergeNode in='SourceGraphic'/></feMerge></filter>
      <radialGradient id='planet'><stop offset='0' stop-color='#BFE6FF'/><stop offset='1' stop-color='#6E8CE8'/></radialGradient>
    </defs>
    <rect width='400' height='700' fill='url(#s)'/>
    ${stars}
    <circle cx='322' cy='92' r='52' fill='url(#planet)'/>
    <ellipse cx='322' cy='92' rx='78' ry='18' fill='none' stroke='#D9ECFF' stroke-width='4' opacity='.55' transform='rotate(-18 322 92)'/>
    <g fill='#FFFFFF' opacity='.88'>
      <rect x='30' y='150' width='88' height='16'/><rect x='46' y='138' width='54' height='14'/><rect x='60' y='128' width='24' height='12'/>
      <rect x='250' y='210' width='76' height='14'/><rect x='264' y='200' width='44' height='12'/>
    </g>
    ${island(8, 150, 112, 90, true, false)}
    ${island(292, 140, 106, 84, false, true)}
    <rect x='72' y='240' width='6' height='74' fill='#9FE8FF' opacity='.55'/>
    <rect x='76' y='258' width='3' height='52' fill='#E6FBFF' opacity='.8'/>
    ${island(24, 520, 92, 66, false, false)}
    ${island(300, 512, 86, 62, false, false)}
    <g fill='#FFFFFF' opacity='.9'><rect x='148' y='470' width='12' height='2'/><rect x='153' y='465' width='2' height='12'/><rect x='240' y='540' width='10' height='2'/><rect x='244' y='535' width='2' height='10'/></g>
  </svg>`;
  return svgUrl(svg, s1);
}

/**
 * CSS background for a kind and its two colours. Patterns are pure CSS (no
 * image files); 'image' is the colour here, the view layers the picture on top.
 */
export function bgCss(kind: BgKind, c1: string, c2: string, c3: string = c2): string {
  switch (kind) {
    case 'ascii':
      return `url("data:image/svg+xml,${encodeURIComponent(asciiStill(c1, c2, c3))}") center / cover no-repeat, ${c1}`;
    case 'gradient':
      return `linear-gradient(180deg, ${c1} 0%, ${c2} 100%)`;
    case 'polka':
      return `radial-gradient(circle, ${c2} 5px, transparent 5.5px) 0 0 / 26px 26px, ${c1}`;
    case 'stripe':
      return `repeating-linear-gradient(135deg, ${c2} 0 16px, ${c1} 16px 32px)`;
    case 'zigzag':
      return [
        `linear-gradient(135deg, ${c2} 25%, transparent 25%) -16px 0 / 32px 32px`,
        `linear-gradient(225deg, ${c2} 25%, transparent 25%) -16px 0 / 32px 32px`,
        `linear-gradient(315deg, ${c2} 25%, transparent 25%) 0 0 / 32px 32px`,
        `linear-gradient(45deg, ${c2} 25%, transparent 25%) 0 0 / 32px 32px`,
        c1,
      ].join(', ');
    case 'grid': {
      // Graph paper: fine 24px ruling with a bolder 120px line over it.
      const fine = `color-mix(in srgb, ${c2} 34%, transparent)`;
      const bold = `color-mix(in srgb, ${c2} 68%, transparent)`;
      return [
        `linear-gradient(${bold} 1px, transparent 1px) 0 0 / 120px 120px`,
        `linear-gradient(90deg, ${bold} 1px, transparent 1px) 0 0 / 120px 120px`,
        `linear-gradient(${fine} 1px, transparent 1px) 0 0 / 24px 24px`,
        `linear-gradient(90deg, ${fine} 1px, transparent 1px) 0 0 / 24px 24px`,
        c1,
      ].join(', ');
    }
    case 'silk':
      // Soft fabric: a white sheen over the folds.
      return [
        `radial-gradient(70% 50% at 28% 22%, #FFFFFFAA 0%, transparent 62%)`,
        `radial-gradient(60% 45% at 72% 70%, color-mix(in srgb, ${liquidShine(c2)} 53%, transparent) 0%, transparent 60%)`,
        `linear-gradient(160deg, ${liquidShine(c1)} 0%, ${c1} 45%, ${c2} 100%)`,
        c1,
      ].join(', ');
    case 'liquid':
      // The still frame (thumbnails, motion off); LinkLiquidBackground draws the moving fluid.
      return [
        `radial-gradient(190% 85% at 40% 100%, ${c2} 0%, ${c2} 60%, transparent 61%)`,
        `radial-gradient(70% 40% at 92% 70%, ${liquidShine(c2)} 0%, transparent 70%)`,
        `radial-gradient(60% 35% at 12% 12%, ${liquidShine(c1)} 0%, transparent 70%)`,
        c1,
      ].join(', ');
    case 'sand': {
      // The still frame (thumbnails, motion off): the fade from one colour to the other, under a fine grain.
      const grain = `<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'><filter id='g'><feTurbulence type='fractalNoise' baseFrequency='2.4' numOctaves='1' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .8 0 0 0 -.22'/></filter><rect width='140' height='140' filter='url(#g)'/></svg>`;
      return [
        `url("data:image/svg+xml,${encodeURIComponent(grain)}") 0 0 / 140px 140px`,
        `linear-gradient(180deg, ${c1} 0%, ${c2} 100%)`,
      ].join(', ');
    }
    case 'waves': {
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 200' preserveAspectRatio='none'><path d='M0 60 C80 20 160 100 240 60 S360 20 400 50 V200 H0Z' fill='${c2}' opacity='.55'/><path d='M0 100 C90 60 170 140 260 95 S370 70 400 90 V200 H0Z' fill='${c2}'/></svg>`;
      return `url("data:image/svg+xml,${encodeURIComponent(svg)}") bottom / 100% 45% no-repeat, ${c1}`;
    }
    case 'topo': {
      // Wandering contour lines for the first paint; the shader draws the
      // living map once the page is interactive.
      const paths = [
        'M-20 58 C 54 22 118 92 188 60 S 318 18 420 66',
        'M-20 128 C 42 98 96 158 172 126 S 304 92 420 140',
        'M-20 206 C 54 166 120 240 198 204 S 330 168 420 216',
        'M-20 288 C 48 252 126 318 208 282 S 338 250 420 300',
        'M-20 368 C 60 332 128 402 214 366 S 342 334 420 380',
        'M-20 452 C 48 416 120 482 204 448 S 334 416 420 462',
        'M-20 536 C 58 500 132 566 220 532 S 348 500 420 548',
        'M118 84 C 156 54 212 64 232 96 C 252 128 218 160 178 148 C 138 136 96 112 118 84',
        'M262 324 C 302 292 352 304 366 336 C 380 368 344 396 306 384 C 268 372 240 352 262 324',
      ];
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 600' preserveAspectRatio='none'><rect width='400' height='600' fill='${c1}'/><g fill='none' stroke='${c2}' stroke-width='1.4' opacity='.82'><path d='${paths.join("'/><path d='")}'/></g></svg>`;
      return `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / cover no-repeat, ${c1}`;
    }
    case 'tunnel': {
      // A still perspective grid for the first paint; the shader scrolls it.
      const rays: string[] = [];
      for (let i = 0; i <= 10; i += 1) {
        const x = i * 40;
        rays.push(`<line x1='200' y1='300' x2='${x}' y2='600'/><line x1='200' y1='300' x2='${x}' y2='0'/>`);
      }
      for (const d of [18, 32, 54, 88, 140, 220, 330]) {
        rays.push(`<line x1='0' y1='${300 + d}' x2='400' y2='${300 + d}'/><line x1='0' y1='${300 - d}' x2='400' y2='${300 - d}'/>`);
      }
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 600' preserveAspectRatio='none'><rect width='400' height='600' fill='${c1}'/><g stroke='${c2}' stroke-width='1' opacity='.62' fill='none'>${rays.join('')}</g></svg>`;
      return `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / cover no-repeat, ${c1}`;
    }
    case 'pixel': {
      // A still pixel landscape: sky, sea and grass bands.
      return [
        `linear-gradient(180deg, ${c1} 0 52%, color-mix(in srgb, ${c1} 58%, ${c2}) 52% 68%, color-mix(in srgb, ${c2} 88%, #000000) 68% 100%)`,
      ].join(', ');
    }
    case 'meadow':
      return meadowScene(c1, c2);
    case 'cyber':
      return cyberScene(c1, c2);
    case 'quest':
      return questScene(c1, c2);
    case 'deep_space':
    case 'haunted_forest':
    case 'neon_city':
    case 'sakura':
    case 'sunny_meadow': {
      const scene = PARALLAX_SCENES[kind];
      return `url("/link-bg/${scene.folder}/composite.png") center / cover no-repeat, ${scene.edge}`;
    }
    default:
      return c1;
  }
}

/** A lighter shade of a liquid's colour, for its sheen. */
export const liquidShine = (c: string) => `color-mix(in srgb, ${c} 70%, #ffffff)`;

/** A seamless wave tile, repeated and slid sideways by the moving Waves wallpaper. */
export function waveTile(c2: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 200' preserveAspectRatio='none'><path d='M0 70 C80 30 160 110 240 70 S360 30 400 70 V200 H0Z' fill='${c2}' opacity='.45'/><path d='M0 110 C90 75 170 145 260 105 S370 80 400 110 V200 H0Z' fill='${c2}' opacity='.7'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** Kinds that can follow the phone's tilt (a flat colour has nothing to move; a video moves already). */
export const canMove = (kind: BgKind) => kind !== 'flat' && kind !== 'video';

/** Background videos play on every visit, often on mobile data: keep them short. */
export const BG_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
/** Kinds whose background is a file from the media library. */
export const bgUsesMedia = (kind: BgKind) => kind === 'image' || kind === 'video';

/** Fonts offered in Appearance (Google Fonts, loaded only on pages that use them). */
export const FONTS = [
  'Plus Jakarta Sans', 'Inter', 'DM Sans', 'Poppins', 'Space Grotesk', 'DM Serif Display', 'Playfair Display', 'Caveat', 'Archivo Black', 'Space Mono',
  'Outfit', 'Manrope', 'Syne', 'Unbounded', 'Bricolage Grotesque', 'Rubik', 'Fraunces', 'Lora', 'Instrument Serif', 'Bebas Neue',
  'VT323', 'Press Start 2P', 'Verdana',
] as const;
/** How the font picker groups them. */
export const FONT_GROUPS: { label: string; fonts: (typeof FONTS)[number][] }[] = [
  { label: 'Clean', fonts: ['Plus Jakarta Sans', 'Inter', 'DM Sans', 'Manrope', 'Outfit', 'Poppins', 'Rubik'] },
  { label: 'Bold', fonts: ['Space Grotesk', 'Syne', 'Unbounded', 'Bricolage Grotesque', 'Archivo Black', 'Bebas Neue'] },
  { label: 'Serif', fonts: ['DM Serif Display', 'Playfair Display', 'Fraunces', 'Lora', 'Instrument Serif'] },
  { label: 'Character', fonts: ['Caveat', 'Space Mono', 'VT323', 'Press Start 2P', 'Verdana'] },
];
/** Fonts that don't come in every weight (Google Fonts refuses a request for one they lack). */
const FONT_WEIGHTS: Partial<Record<string, string>> = {
  'Archivo Black': '400', 'Space Mono': '400;700', 'Instrument Serif': '400', 'Bebas Neue': '400', Lora: '400;600;700', Syne: '400;600;700;800', Manrope: '400;600;700;800', 'Bricolage Grotesque': '400;600;700;800',
  VT323: '400', 'Press Start 2P': '400',
};
const isFont = (f: unknown): f is string => typeof f === 'string' && (FONTS as readonly string[]).includes(f);

export const BUTTON_STYLES: { value: ButtonStyle; label: string }[] = MATERIALS;
export const BUTTON_SHAPES: ButtonShape[] = ['square', 'rounded', 'pill'];

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hex = (v: unknown, fallback: string) => (typeof v === 'string' && HEX.test(v) ? v : fallback);

/** Everything the page needs to draw itself: the preset plus the user's overrides. */
export interface ResolvedLook {
  background: string;
  fg: string;
  muted: string;
  btnBg: string;
  btnFg: string;
  btnBorder: string;
  btnShadow: string;
  radius: string;
  accent: string;
  accentFg: string;
  font: string;
  /** Google Fonts stylesheet for the font, or null for the app's own. */
  fontHref: string | null;
  bgKind: BgKind;
  bgColor: string;
  /** Gradient end, or the pattern's colour. */
  bgColor2: string;
  /** The ASCII wallpaper's second ink (the first ink when it has one). */
  bgColor3: string;
  /** Background picture (kind 'image'); the view layers its signed URL over `background`. */
  bgImageId: string | null;
  /** Background clip (kind 'video'); signed as `bg:<id>`, its still frame as `poster:<id>`. */
  bgVideoId: string | null;
  /** Frosted glass behind buttons (style 'glass'), else 'none'. */
  btnBackdrop: string;
  /** The background follows tilt / the mouse (LinkMotionBackground draws it). */
  bgMotion: boolean;
  /** The full design: what the page's CSS variables are made from. */
  tokens: DesignTokens;
  /** CSS variables for the page root (components/linkPage.css reads them). */
  vars: Record<string, string>;
  /** An overlay over the background (a CSS background), or null. */
  bgOverlay: string | null;
  /** Blur of a picture or video background, px (0 = none). */
  bgBlur: number;
  /** The wide-screen background, or null; its picture is signed as `bgd:<id>`. */
  bgDesktop: BgDesktop | null;
  /** The name's font (the page font unless the title has its own) and its stylesheet when it differs. */
  titleFont: string;
  titleFontHref: string | null;
  titleColor: string;
  stickers: Sticker[];
}

export function resolveLook(themeKey: string, appearance: LinkAppearance | null | undefined): ResolvedLook {
  const t: ThemeDef = (THEMES as Record<string, ThemeDef>)[themeKey] ?? THEMES.light;
  const a = appearance ?? {};
  const style: ButtonStyle = BUTTON_STYLES.some((s) => s.value === a.button?.style) ? a.button!.style! : t.style;
  const shape: ButtonShape = BUTTON_SHAPES.includes(a.button?.shape as ButtonShape) ? a.button!.shape! : t.shape;
  const fg = hex(a.text, t.fg);
  const bgColor = hex(a.bg?.color, t.bg);
  const themeKind: BgKind = t.pattern ?? (t.bg2 ? 'gradient' : 'flat');
  const bgKind: BgKind = a.bg && ALL_BG_KINDS.has(a.bg.kind) ? a.bg.kind : themeKind;
  // Pattern colour: the user's, else the theme's, else the text colour faintly.
  const bgColor2 = hex(a.bg?.color2, t.bg2 ?? (bgKind === 'gradient' ? bgColor : `${fg}29`));
  const bgColor3 = bgKind === 'ascii' ? hex(a.bg?.color3, bgColor2) : bgColor2;
  const bgMedia = a.bg?.media_id && UUID.test(a.bg.media_id) ? a.bg.media_id : null;
  const bgImageId = bgKind === 'image' ? bgMedia : null;
  const bgVideoId = bgKind === 'video' ? bgMedia : null;
  const btnColor = hex(a.button?.color, t.card);
  const btnText = hex(a.button?.text, t.cardFg);
  const font = isFont(a.font) ? a.font : t.font;
  const titleFont = isFont(a.title?.font) ? a.title!.font! : font;
  const titleColor = hex(a.title?.color, fg);
  const tokens = buildTokens({
    font,
    text: fg,
    muted: hex(a.text, t.muted),
    accent: t.accent,
    accentText: t.accentFg,
    background: bgColor,
    button: { material: style, color: btnColor, text: btnText, radius: shape === 'square' ? 0 : shape === 'rounded' ? 14 : PILL },
    card: { material: isMaterial(a.card?.style) ? a.card.style : style, color: hex(a.card?.color, btnColor), text: hex(a.card?.text, btnText) },
    tune: cleanTune(a.tune),
  });
  const b = tokens.button;
  const fx = cleanBgFx(a.bgFx);
  return {
    background: bgCss(bgKind, bgColor, bgColor2, bgColor3),
    bgKind,
    bgColor,
    bgColor2,
    bgColor3,
    bgImageId,
    bgVideoId,
    bgMotion: canMove(bgKind) && (a.bg?.motion ?? (BG_ALIVE as readonly BgKind[]).includes(bgKind)),
    fg,
    muted: hex(a.text, t.muted),
    btnBg: b.bg,
    btnFg: b.fg,
    btnBorder: b.border,
    btnShadow: b.shadow,
    btnBackdrop: b.backdrop,
    radius: `${b.radius}px`,
    accent: t.accent,
    accentFg: t.accentFg,
    font,
    fontHref: fontHref(font),
    tokens,
    vars: {
      ...cssVars(tokens),
      ...(titleFont !== font ? { '--lp-title-font': `'${titleFont}', ui-sans-serif, system-ui, sans-serif` } : {}),
      ...(titleColor !== fg ? { '--lp-title': titleColor } : {}),
    },
    bgOverlay: fx.overlay ? overlayCss(fx.overlay) : null,
    bgBlur: (bgKind === 'image' || bgKind === 'video') && fx.blur ? fx.blur : 0,
    bgDesktop: cleanBgDesktop(a.bgDesktop) ?? null,
    titleFont,
    titleFontHref: titleFont !== font ? fontHref(titleFont) : null,
    titleColor,
    stickers: cleanStickers(a.stickers),
  };
}

/** Google Fonts stylesheet for a link page font (null for the app's own font). */
export function fontHref(font: string): string | null {
  // Plus Jakarta Sans is the site's own font; Verdana is a system font.
  if (font === 'Plus Jakarta Sans' || font === 'Verdana') return null;
  return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font).replace(/%20/g, '+')}:wght@${FONT_WEIGHTS[font] ?? '400;600;700;800'}&display=swap`;
}

/** Keep only known, well-formed appearance values (before saving). */
export function cleanAppearance(a: LinkAppearance): LinkAppearance {
  const out: LinkAppearance = {};
  if (a.bg && ALL_BG_KINDS.has(a.bg.kind) && HEX.test(a.bg.color)) {
    const kind = a.bg.kind;
    out.bg = {
      kind,
      color: a.bg.color,
      ...(kind !== 'flat' && !bgUsesMedia(kind) && a.bg.color2 && HEX.test(a.bg.color2) ? { color2: a.bg.color2 } : {}),
      ...(kind === 'ascii' && a.bg.color3 && HEX.test(a.bg.color3) ? { color3: a.bg.color3 } : {}),
      ...(bgUsesMedia(kind) && a.bg.media_id && UUID.test(a.bg.media_id) ? { media_id: a.bg.media_id } : {}),
      ...(canMove(kind) && typeof a.bg.motion === 'boolean' ? { motion: a.bg.motion } : {}),
    };
  }
  if (a.button) {
    const b: NonNullable<LinkAppearance['button']> = {};
    if (BUTTON_STYLES.some((s) => s.value === a.button!.style)) b.style = a.button.style;
    if (BUTTON_SHAPES.includes(a.button.shape as ButtonShape)) b.shape = a.button.shape;
    if (a.button.color && HEX.test(a.button.color)) b.color = a.button.color;
    if (a.button.text && HEX.test(a.button.text)) b.text = a.button.text;
    if (Object.keys(b).length) out.button = b;
  }
  if (isFont(a.font)) out.font = a.font;
  if (a.text && HEX.test(a.text)) out.text = a.text;
  const card = {
    ...(isMaterial(a.card?.style) ? { style: a.card.style } : {}),
    ...(a.card?.color && HEX.test(a.card.color) ? { color: a.card.color } : {}),
    ...(a.card?.text && HEX.test(a.card.text) ? { text: a.card.text } : {}),
  };
  if (Object.keys(card).length) out.card = card;
  const tune = cleanTune(a.tune);
  if (Object.keys(tune).length) out.tune = tune;
  const fx = cleanBgFx(a.bgFx);
  if (Object.keys(fx).length) out.bgFx = fx;
  const desk = cleanBgDesktop(a.bgDesktop);
  if (desk) out.bgDesktop = desk;
  const motion = cleanPageMotion(a.motion);
  if (Object.keys(motion).length) out.motion = motion;
  const title = {
    ...(isFont(a.title?.font) ? { font: a.title!.font } : {}),
    ...(a.title?.color && HEX.test(a.title.color) ? { color: a.title.color } : {}),
  };
  if (Object.keys(title).length) out.title = title;
  const stickers = cleanStickers(a.stickers);
  if (stickers.length) out.stickers = stickers;
  return out;
}

/** Click-through rate as "12%" (or "—" with no views). */
export function ctr(views: number, clicks: number): string {
  if (!views) return '—';
  return `${Math.round((clicks / views) * 100)}%`;
}

/** Readable message for the database's checks. */
export function linkWriteError(message: string | undefined, pageLimit?: number | null): string {
  const m = message ?? '';
  if (m.includes('link_page_limit')) return pageLimit != null ? `Your plan includes ${pageLimit} link ${pageLimit === 1 ? 'page' : 'pages'}. Upgrade to add more.` : 'You can’t add more link pages on this plan.';
  if (m.includes('link_block_limit')) return `A page holds up to ${LINK_BLOCK_LIMIT} layers. Delete one to add another.`;
  if (m.includes('handle_reserved')) return 'That name is reserved. Try another.';
  if (m.includes('handle_ultimate')) return 'Three-character names are reserved for Ultimate.';
  if (m.includes('handle_premium')) return 'That’s a premium handle. Buy it to use it.';
  if (m.includes('link_pages_handle_key') || m.includes('duplicate key')) return 'That name is taken. Try another.';
  if (m.includes('handle_check')) return 'Use 3–30 letters, numbers, dots or underscores.';
  if (m.includes('url_check')) return 'Links must start with http:// or https://.';
  if (m.includes('media_mismatch')) return 'That image isn’t in this workspace’s media.';
  return 'Couldn’t save. Try again.';
}
