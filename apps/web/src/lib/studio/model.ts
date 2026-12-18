/**
 * Canvas studio model, faithful port of the mobile design engine
 * (types.ts + constants + presets). Unit system: canvas units where the
 * design width is 340 (matches mobile CANVAS_W, so all sizing math ports).
 */

import type { CSSProperties } from 'react';
import type { ImageCrop } from './crop';
import type { FreeElement } from './freeLayer';

export type PostSizeId = 'square' | 'portrait' | 'story' | 'landscape' | 'a4';

export interface PostSize {
  id: PostSizeId;
  label: string;
  hint: string;
  width: number;
  height: number;
  ratio: number;
}

export const POST_SIZES: PostSize[] = [
  { id: 'square', label: '1:1 Square', hint: 'IG / FB post · 1080×1080', width: 1080, height: 1080, ratio: 1 },
  { id: 'portrait', label: '4:5 Portrait', hint: 'IG portrait · 1080×1350', width: 1080, height: 1350, ratio: 1.25 },
  { id: 'story', label: '9:16 Story', hint: 'Story / Reel / TikTok · 1080×1920', width: 1080, height: 1920, ratio: 16 / 9 },
  { id: 'landscape', label: '16:9 Wide', hint: 'YouTube / X · 1920×1080', width: 1920, height: 1080, ratio: 9 / 16 },
  { id: 'a4', label: 'A4 Flyer', hint: 'Print / carousel · 1240×1754', width: 1240, height: 1754, ratio: 1.414 },
];

export const PALETTE = [
  '#111111', '#FFFFFF', '#F5F1E8', '#FFE45E', '#FF5C5C',
  '#4D7CFE', '#22C55E', '#A855F7', '#EC4899', '#0EA5E9',
  '#F97316', '#14B8A6', '#EAB308', '#1F2937',
  '#7C2D12', '#92400E', '#1F6C9F', '#346538', '#9F2F2D',
  '#6B7280', '#F9E2CF', '#E1F3FE', '#EDF3EC', '#FDEBEC',
];

export const BG_PRESETS = [
  { label: 'Minimal light', color: '#F5F1E8', patternColor: '#111111' },
  { label: 'Midnight', color: '#111111', patternColor: '#FFE45E' },
  { label: 'Paper dots', color: '#FFFFFF', patternColor: '#CBD5E1' },
  { label: 'Ocean grid', color: '#0EA5E9', patternColor: '#FFFFFF' },
];

export type BgType =
  | 'solid' | 'grid' | 'dots' | 'stripes' | 'zigzag' | 'waves'
  | 'hearts' | 'stars' | 'crosses' | 'doodle' | 'image';

export interface BackgroundStyle {
  type: BgType;
  color: string;
  patternColor: string;
  patternSize: number;
  patternOpacity: number;
  imageUri?: string;
  imageOpacity?: number;
  mixEnabled: boolean;
  mixType?: BgType;
  mixColor?: string;
  mixOpacity?: number;
}

export type TitlePosition = 'top' | 'bottom' | 'none';

/** Free placement on top of the auto-flow layout (canvas editing). Every
 *  field is optional: absent = where the layout puts it, upright, opaque. */
export interface Placement {
  /** Offset from the layout spot, design units (the canvas is 340 wide). */
  dx?: number;
  dy?: number;
  /** Degrees, -180..180. */
  rotate?: number;
  /** 0.1-1. */
  opacity?: number;
  /** Stacking among siblings, higher draws on top (blocks: inside the card;
   *  title / profile row: against the card, which sits at 0). */
  z?: number;
}

export interface PostTitle {
  text: string;
  position: TitlePosition;
  color: string;
  size: number;
  align: 'left' | 'center' | 'right';
  font: FontId;
  bold: boolean;
  italic: boolean;
  subtitle?: string;
  subtitleSize?: number;
  subtitleColor?: string;
  place?: Placement;
}

export type FontId =
  | 'inter' | 'jakarta' | 'space-grotesk' | 'playfair' | 'crimson'
  | 'poppins' | 'mono' | 'anton' | 'system';

/** Web font stacks (loaded in layout; system fallbacks always last). */
export const FONT_STACKS: Record<FontId, string> = {
  inter: 'Inter, system-ui, sans-serif',
  jakarta: '"Plus Jakarta Sans", Inter, system-ui, sans-serif',
  'space-grotesk': '"Space Grotesk", Inter, system-ui, sans-serif',
  playfair: '"Playfair Display", Georgia, serif',
  crimson: '"Crimson Pro", Georgia, serif',
  poppins: 'Poppins, Inter, system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, monospace',
  anton: 'Anton, "Arial Narrow", sans-serif',
  system: 'system-ui, sans-serif',
};

export const FONT_OPTIONS: { value: FontId; label: string }[] = [
  { value: 'jakarta', label: 'Jakarta' },
  { value: 'inter', label: 'Inter' },
  { value: 'space-grotesk', label: 'Space Grotesk' },
  { value: 'playfair', label: 'Playfair' },
  { value: 'crimson', label: 'Crimson' },
  { value: 'poppins', label: 'Poppins' },
  { value: 'mono', label: 'Mono' },
  { value: 'anton', label: 'Anton' },
  { value: 'system', label: 'System' },
];

export interface PfpStyle {
  uri?: string;
  hidden?: boolean;
  /** Hide only the social badges (photo stays). */
  socialsHidden?: boolean;
  pfpY: 'top' | 'bottom';
  size: number;
  shape: 'circle' | 'rounded';
  socialPos: 'below' | 'top' | 'right' | 'left';
  badgeBg: boolean;
  badgeRows: 1 | 2;
  handleColor: string;
  handleSize: number;
  iconSize: number;
  iconOutline: boolean;
  /** Social icon colour: the network's own colour (default), black or white. */
  iconColor?: SocialIconColor;
  socialGap: number;
  /** Icons without the per-icon side padding (only socialGap spaces them). */
  tightIcons?: boolean;
  align: 'left' | 'center' | 'right';
  borderW: number;
  username?: string;
  /** Line under the photo; defaults to the username (header name stays the username). */
  footerText?: string;
  /** Overrides the handle shown in the card header (FB/X/Bluesky/…). */
  customHandle?: string;
  /** Placement of the whole profile + socials row. */
  place?: Placement;
}

export type SocialIconColor = 'brand' | 'black' | 'white';

export type SocialPlatform =
  | 'instagram' | 'tiktok' | 'threads' | 'x' | 'facebook' | 'youtube'
  | 'whatsapp' | 'linkedin' | 'bluesky' | 'mastodon' | 'pinterest';

export const ALL_SOCIALS: SocialPlatform[] = [
  'instagram', 'tiktok', 'threads', 'facebook', 'youtube',
  'x', 'bluesky', 'mastodon', 'pinterest',
];

export interface SocialLink {
  id: string;
  platform: SocialPlatform;
  handle: string;
  visible: boolean;
  font: FontId;
  bold: boolean;
  italic: boolean;
}

export type BlockType = 'bullets' | 'numbered' | 'table' | 'bar' | 'pie' | 'vbar' | 'free' | 'image';

/** Per-block presentation overrides. Every field is optional, absent means
 *  "use the block type's default", so old designs keep rendering as-is. */
export interface BlockStyle extends Placement {
  /** fraction of the content width the block occupies (0.2–1) */
  width?: number;
  align?: 'left' | 'center' | 'right';
  /** Sit in the same row as the previous block (side by side) instead of
   *  starting a new row. Ignored on the first block. */
  beside?: boolean;
  /** Per-block content scale on top of the page's contentScale (0.5–2.5). */
  scale?: number;
  /** Box fill behind the block (padded + rounded); absent = no box. */
  boxBg?: string;
  /** Extra space above the block's row, design units (0–60). */
  spaceAbove?: number;
  /** chart orientation, overrides the block type's default */
  chartVariant?: 'hbar' | 'vbar' | 'pie';
  /** bar/donut thickness, relative (0.25–1) */
  chartThickness?: number;
  /** bar corner rounding (0–1) */
  chartRadius?: number;
  chartShowValues?: boolean;
  chartShowLabels?: boolean;
  /** pie legend placement */
  chartLegend?: 'right' | 'bottom' | 'none';
  /** Values inside the bar fill (contrast-inked) or outside (default). */
  chartValuePos?: 'out' | 'in';
  /** Labels inside the bar fill or outside (default). */
  chartLabelPos?: 'out' | 'in';
  /** Bar decoration: fill the bar with the row image, or a small tile. */
  chartBarImg?: 'none' | 'fill' | 'tile';
  /** Where the tile sits on a vertical column (fill ignores this). */
  chartBarImgPos?: 'top' | 'middle' | 'bottom';
  /** Show the row photo as a small thumb beside/below the label (default on). */
  chartLabelImg?: boolean;
  /** Multiplier on the label thumb size (0.5-2). */
  chartLabelImgSize?: number;
  /** vertical-bar column height, relative (0.4–1.6) */
  chartHeight?: number;
  /** image: fill the frame vs letterbox */
  imageFit?: 'cover' | 'contain';
  /** image corner rounding, fraction of width (0–0.5) */
  imageRadius?: number;
  /** table: relative column weights, one per column */
  tableColWidths?: number[];
  /** table text+padding scale (0.6–1.6) */
  tableScale?: number;
  tableHeaderBg?: boolean;
  tableZebra?: boolean;
}

export interface ContentBlock {
  id: string;
  type: BlockType;
  heading?: string;
  items: string[];
  table?: string[][];
  chart?: { label: string; value: number; color?: string; img?: string }[];
  imageUri?: string;
  imageH?: number;
  imageAspect?: 'square' | 'wide' | 'custom';
  imageFocus?: number;
  /** Manual crop, see lib/studio/crop.ts (v2 anchor model; no `v` = legacy). */
  imageCrop?: ImageCrop;
  textColor?: string;
  style?: BlockStyle;
}

export type CardStyle =
  | 'minimal' | 'facebook' | 'x' | 'instagram' | 'threads'
  | 'bluesky';

/** Optional inks for the social card chrome. Any part left unset follows the card's automatic ink. */
export interface CardColors {
  /** Header handle or name. */
  username?: string;
  /** Network wordmark or logo in the card header. */
  logo?: string;
  /** Action row glyphs. */
  glyphs?: string;
  /** Replies line, timestamps and secondary meta text. */
  replies?: string;
  /** Text in the made-with watermark. */
  watermark?: string;
}

/** Optional counts shown beside the action glyphs. Strings allow values such as 1.2K or 48. */
export interface CardCounts {
  likes?: string;
  comments?: string;
  reposts?: string;
  shares?: string;
  saves?: string;
  views?: string;
}

/** A count value when the user set one, otherwise undefined. */
export function cardCount(counts: CardCounts | undefined, key: keyof CardCounts): string | undefined {
  const raw = counts?.[key];
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  return value ? value : undefined;
}

export const CARD_STYLES: { id: CardStyle; label: string }[] = [
  { id: 'minimal', label: 'Minimal' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'threads', label: 'Threads' },
  { id: 'x', label: 'X' },
  { id: 'bluesky', label: 'Bluesky' },
];

export interface PostPage {
  id: string;
  background: BackgroundStyle;
  title: PostTitle;
  pfp: PfpStyle;
  socials: SocialLink[];
  blocks: ContentBlock[];
  font: FontId;
  cardStyle: CardStyle;
  fullCard?: boolean;
  /** Full-card extras, when on, the card itself renders the title row,
   *  avatar header and/or socials footer (mainly for Minimal full-card). */
  fullCardTitle?: boolean;
  fullCardAvatar?: boolean;
  fullCardSocials?: boolean;
  /** Full-card outline: thickness in design px (0/absent = none) and colour.
   *  Drawn by the card itself, so canvas, tiles and the PNG all match. */
  cardOutlineWidth?: number;
  cardOutlineColor?: string;
  cardColor?: string;
  cardH?: number | null;
  cardAuto?: boolean;
  /** Fixed-height card placement in the leftover space. */
  cardY?: 'top' | 'middle' | 'bottom';
  stickToCard?: boolean;
  contentScale?: number;
  verified?: boolean;
  showWatermark?: boolean;
  caption?: string;
  /** Optional per-part inks and counts for the social card chrome. */
  cardColors?: CardColors;
  cardCounts?: CardCounts;
  /** Canva-style free elements drawn above the template (lib/studio/freeLayer.ts). */
  elements?: FreeElement[];
}

export interface StudioProject {
  id: string;
  name: string;
  sizeId: PostSizeId;
  font: FontId;
  createdAt: number;
  pages: PostPage[];
}

/** Chart accent cycle (matches mobile DATA). */
export const DATA = ['#4D7CFE', '#22C55E', '#A855F7', '#EC4899', '#0EA5E9', '#F97316', '#14B8A6', '#EAB308'];

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** Detect the first number anywhere in the line, "$45000", "Jan $40", "40%" all work. */
export function parseChartLine(line: string): { label: string; value: number } {
  const m = line.match(/-?[\d,]*\.?\d+/);
  if (!m || m[0].replace(/[.,-]/g, '') === '') return { label: line.trim() || 'Item', value: 0 };
  const value = parseFloat(m[0].replace(/,/g, '')) || 0;
  const label = line.replace(m[0], '').replace(/^[,\s]+|[,\s]+$/g, '').trim() || 'Item';
  return { label, value };
}

/**
 * Tallest a card may be (design units) while the title + profile/socials
 * rows still fit on a canvas of design height `designH`. Same estimate as
 * the renderers' px `cardMax` (which is this × k, floored at 90px), used
 * to clamp the Fixed-height stepper so raising px can never shove the
 * profile/socials rows off the canvas. Unfloored; callers apply floors.
 */
export function maxCardHeightDesign(page: PostPage, designH: number): number {
  const hasTitle = page.title.position !== 'none' && page.title.text.trim().length > 0;
  const titleLines = hasTitle ? Math.max(1, Math.ceil(page.title.text.trim().length / 26)) : 0;
  const titleH = hasTitle
    ? page.title.size * 1.3 * titleLines + ((page.title.subtitle ?? '').trim() ? (page.title.subtitleSize ?? 15) * 1.35 : 0)
    : 0;
  const pfpVisible = !(page.pfp.hidden ?? false);
  const socialsOn = !(page.pfp.socialsHidden ?? false) && page.socials.some((s) => s.visible);
  const socialsBelow = socialsOn && (page.pfp.socialPos ?? 'below') === 'below';
  const socialsAbove = socialsOn && (page.pfp.socialPos ?? 'below') === 'top';
  const photoH = pfpVisible
    ? page.pfp.size + 4 + ((page.pfp.footerText ?? page.pfp.username)?.trim() ? (page.pfp.handleSize ?? 8.5) + 2 : 0)
    : 0;
  const socialsH = (socialsBelow || socialsAbove) ? (page.pfp.iconSize ?? 17) + 6 : 0;
  const pfpH = (pfpVisible || socialsOn) ? photoH + socialsH : 0;
  return designH - 16 * 2 - titleH - pfpH - 10 * 2;
}

export function blankBackground(): BackgroundStyle {
  return {
    type: 'dots',
    color: '#F5F1E8',
    patternColor: '#111111',
    patternSize: 22,
    patternOpacity: 0.12,
    mixEnabled: false,
    mixType: 'grid',
    mixColor: '#4D7CFE',
    mixOpacity: 0.12,
    imageOpacity: 0.35,
  };
}

export function blankTitle(): PostTitle {
  return {
    text: 'My Sosial title',
    position: 'top',
    color: '#111111',
    size: 28,
    align: 'center',
    font: 'jakarta',
    bold: true,
    italic: false,
    subtitle: '',
    subtitleSize: 15,
    subtitleColor: '#57534E',
  };
}

export function blankPfp(): PfpStyle {
  return {
    pfpY: 'bottom',
    size: 40,
    shape: 'circle',
    socialPos: 'right',
    badgeBg: true,
    badgeRows: 1,
    handleColor: '#FFFFFF',
    handleSize: 7.5,
    iconSize: 24,
    iconOutline: false,
    socialGap: 6,
    align: 'center',
    borderW: 0,
    username: '',
  };
}

export function defaultSocials(): SocialLink[] {
  return [
    { id: uid('s'), platform: 'instagram', handle: '@yourhandle', visible: true, font: 'jakarta', bold: true, italic: false },
    { id: uid('s'), platform: 'tiktok', handle: '@yourhandle', visible: false, font: 'jakarta', bold: true, italic: false },
    { id: uid('s'), platform: 'x', handle: '@yourhandle', visible: false, font: 'jakarta', bold: true, italic: false },
  ];
}

export function defaultBlocks(): ContentBlock[] {
  return [
    { id: uid('b'), type: 'bullets', heading: '3 quick wins', items: ['One clear idea per slide', 'Big text, lots of whitespace', 'End with your handle'], textColor: '#111111' },
  ];
}

export function blankPage(): PostPage {
  return {
    id: uid('page'),
    background: blankBackground(),
    title: blankTitle(),
    pfp: blankPfp(),
    socials: defaultSocials(),
    blocks: defaultBlocks(),
    font: 'jakarta',
    cardStyle: 'minimal',
    cardColor: '#FFFFFFF2',
    cardH: null,
    verified: true,
    showWatermark: true,
    caption: '',
  };
}

export function blankProject(name = 'Untitled design'): StudioProject {
  return {
    id: uid('design'),
    name,
    sizeId: 'portrait',
    font: 'inter',
    createdAt: Date.now(),
    pages: [blankPage()],
  };
}

/** Group blocks into rows: a row starts at the first block and at every
 *  block that isn't `beside` its predecessor. Returns index lists. */
export function blockRows(blocks: ContentBlock[]): number[][] {
  const rows: number[][] = [];
  blocks.forEach((b, i) => {
    if (i > 0 && b.style?.beside && rows.length) rows[rows.length - 1].push(i);
    else rows.push([i]);
  });
  return rows;
}

/** Width fractions for the blocks of one row: explicit widths win, the rest
 *  share what's left (min 20%), then everything is scaled to fit in 1. */
export function rowFractions(blocks: ContentBlock[]): number[] {
  const set = blocks.map((b) => (b.style?.width != null ? Math.min(1, Math.max(0.2, b.style.width)) : null));
  const used = set.reduce<number>((a, v) => a + (v ?? 0), 0);
  const free = set.filter((v) => v == null).length;
  const share = free ? Math.max(0.2, (1 - used) / free) : 0;
  const raw = set.map((v) => v ?? share);
  const sum = raw.reduce((a, v) => a + v, 0);
  return sum > 1 ? raw.map((v) => v / sum) : raw;
}

/** Copy a block with a style patch, the base of every block op below. The
 *  ops mirror mobile src/utils/blockLayout.ts, keep in sync. */
export const withStyle = (b: ContentBlock, patch: Partial<BlockStyle>): ContentBlock => ({ ...b, style: { ...(b.style ?? {}), ...patch } });

/** Pull a block out, the next block inherits its row start if needed. */
export function detachBlock(blocks: ContentBlock[], id: string): { rest: ContentBlock[]; x: ContentBlock | null } {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) return { rest: blocks, x: null };
  const x = blocks[i];
  const rest = blocks.filter((_, j) => j !== i);
  if ((i === 0 || !x.style?.beside) && rest[i]?.style?.beside) rest[i] = withStyle(rest[i], { beside: false });
  return { rest, x };
}

/** Remove a block, the next one inherits its row start if needed. */
export function removeBlock(blocks: ContentBlock[], id: string): ContentBlock[] {
  return detachBlock(blocks, id).rest;
}

/** Swap with the neighbour, beside flags stay with the slots so row shapes hold. */
export function hopBlock(blocks: ContentBlock[], id: string, dir: -1 | 1): ContentBlock[] {
  const i = blocks.findIndex((b) => b.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= blocks.length) return blocks;
  const next = [...blocks];
  const a = next[i];
  const b = next[j];
  next[i] = withStyle(b, { beside: a.style?.beside });
  next[j] = withStyle(a, { beside: b.style?.beside });
  return next;
}

/** Copy right after the original, staying in its row if it has one. */
export function duplicateBlock(blocks: ContentBlock[], id: string): { blocks: ContentBlock[]; id: string | null } {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) return { blocks, id: null };
  const copy: ContentBlock = { ...structuredClone(blocks[i]), id: uid('b') };
  const inRow = !!blocks[i].style?.beside || !!blocks[i + 1]?.style?.beside;
  const next = [...blocks];
  next.splice(i + 1, 0, withStyle(copy, { beside: inRow }));
  return { blocks: next, id: copy.id };
}

/** Frame aspect (w/h) of an image block as the canvas draws it: square 1:1,
 *  wide 16:9, custom = real frame width : imageH. Content width is 282
 *  design units; rows, width % and a box fill narrow the frame. Mirrors
 *  mobile src/utils/blockLayout.ts, keep in sync. */
export function imageFrameAspect(b: ContentBlock, blocks: ContentBlock[]): number {
  const asp = b.imageAspect ?? (b.imageH !== undefined ? 'custom' : 'wide');
  if (asp === 'square') return 1;
  if (asp === 'wide') return 16 / 9;
  const row = blockRows(blocks).find((r) => r.some((i) => blocks[i].id === b.id)) ?? [];
  let cell = b.style?.width != null ? Math.min(1, Math.max(0.2, b.style.width)) : 1;
  if (row.length > 1) {
    const fr = rowFractions(row.map((i) => blocks[i]));
    cell = fr[row.findIndex((i) => blocks[i].id === b.id)] * (1 - (10 * (row.length - 1)) / 282);
  }
  const w = 282 * cell - (b.style?.boxBg ? 20 : 0);
  return Math.max(20, w) / Math.max(60, b.imageH ?? 140);
}

export function newBlock(type: BlockType): ContentBlock {
  if (type === 'table')
    return { id: uid('b'), type, heading: 'Comparison', items: [], table: [['Feature', 'A', 'B'], ['Price', '$9', '$19'], ['Rating', '4.8', '4.5']] };
  if (type === 'bar' || type === 'vbar')
    return { id: uid('b'), type, heading: 'Stats', items: [], chart: [{ label: 'Jan', value: 40 }, { label: 'Feb', value: 65 }, { label: 'Mar', value: 50 }] };
  if (type === 'pie')
    return { id: uid('b'), type, heading: 'Split', items: [], chart: [{ label: 'A', value: 50 }, { label: 'B', value: 30 }, { label: 'C', value: 20 }] };
  if (type === 'numbered')
    return { id: uid('b'), type, heading: 'Steps', items: ['First step', 'Second step', 'Third step'] };
  if (type === 'free') return { id: uid('b'), type, heading: '', items: ['Write anything here…'] };
  if (type === 'image') return { id: uid('b'), type, heading: '', items: [], imageH: 140 };
  return { id: uid('b'), type: 'bullets', heading: 'Points', items: ['Point one', 'Point two'] };
}

/* ------------------------------- placement -------------------------------- */

const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** True when the element sits somewhere other than its layout spot. */
export const isPlaced = (p?: Placement) => !!(p && (p.dx || p.dy || p.rotate || (p.opacity != null && p.opacity < 1) || p.z));

/** CSS for a placement; k = canvas px per design unit. Mobile placeStyle
 *  (src/utils/blockLayout.ts) mirrors this, keep in sync. */
export function placeCss(p: Placement | undefined, k: number): CSSProperties | undefined {
  if (!p) return undefined;
  const out: CSSProperties = {};
  const t: string[] = [];
  if (p.dx || p.dy) t.push(`translate(${(p.dx ?? 0) * k}px, ${(p.dy ?? 0) * k}px)`);
  if (p.rotate) t.push(`rotate(${clampN(p.rotate, -180, 180)}deg)`);
  if (t.length) out.transform = t.join(' ');
  if (p.opacity != null && p.opacity < 1) out.opacity = clampN(p.opacity, 0.1, 1);
  if (p.z) {
    out.position = 'relative';
    out.zIndex = p.z;
  }
  return out;
}

/** Patch that clears the move and rotation (opacity and layer stay). */
export const RESET_PLACE: Placement = { dx: undefined, dy: undefined, rotate: undefined };

/** What the canvas can place: one block, the title, or the profile row. */
export type PlaceTarget = { kind: 'block'; id: string } | { kind: 'title' } | { kind: 'pfp' };

export function placeOf(pg: PostPage, t: PlaceTarget): Placement {
  if (t.kind === 'block') return pg.blocks.find((b) => b.id === t.id)?.style ?? {};
  return (t.kind === 'title' ? pg.title.place : pg.pfp.place) ?? {};
}

export function patchPlace(pg: PostPage, t: PlaceTarget, patch: Placement): PostPage {
  if (t.kind === 'block') return { ...pg, blocks: pg.blocks.map((b) => (b.id === t.id ? withStyle(b, patch) : b)) };
  if (t.kind === 'title') return { ...pg, title: { ...pg.title, place: { ...(pg.title.place ?? {}), ...patch } } };
  return { ...pg, pfp: { ...pg.pfp, place: { ...(pg.pfp.place ?? {}), ...patch } } };
}

/** Default layer of the title and profile row: above the card (0), so a
 *  moved title slides over the card, not under it. */
export const PART_Z = 1;

/** z that puts an element in front of / behind every sibling. */
export function layerZ(others: (number | undefined)[], where: 'front' | 'back'): number {
  const zs = others.map((z) => z ?? 0);
  return where === 'front' ? Math.max(0, ...zs) + 1 : Math.min(0, ...zs) - 1;
}

/** Bring an element to the front, or send it to the back: a block among
 *  the card's blocks, the title / profile row against each other and the
 *  card (which counts as 0). */
export function layerPlace(pg: PostPage, t: PlaceTarget, where: 'front' | 'back'): PostPage {
  const others =
    t.kind === 'block'
      ? pg.blocks.filter((b) => b.id !== t.id).map((b) => b.style?.z)
      : [(t.kind === 'title' ? pg.pfp.place?.z : pg.title.place?.z) ?? PART_Z];
  return patchPlace(pg, t, { z: layerZ(others, where) });
}

/**
 * Disc / glyph / ring colours for one social icon. Brand keeps the old look
 * (white glyph on the brand disc, flipped when the brand clashes with the
 * surface); black and white paint the outline or the disc in that colour.
 */
export function socialIconColors(
  mode: SocialIconColor | undefined,
  outline: boolean,
  brand: string,
  clash: boolean,
  ring: string,
): { disc: string; glyph: string; border: string } {
  if (mode === 'black' || mode === 'white') {
    const c = mode === 'black' ? '#111111' : '#FFFFFF';
    if (outline) return { disc: 'transparent', glyph: c, border: c };
    return mode === 'black'
      ? { disc: c, glyph: '#FFFFFF', border: 'transparent' }
      : { disc: c, glyph: brand, border: 'transparent' };
  }
  if (outline) return { disc: 'transparent', glyph: clash ? ring : brand, border: clash ? ring : brand };
  // Brand mode is one look for every icon: brand disc, white glyph. A brand
  // that would vanish into the surface (X, TikTok, Threads on a dark card)
  // keeps its disc and gets a thin ring in the contrast colour, instead of
  // flipping to a white disc and breaking the row.
  return { disc: brand, glyph: '#FFFFFF', border: clash ? `${ring.length === 7 ? ring : '#FFFFFF'}73` : 'transparent' };
}
