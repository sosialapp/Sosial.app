/**
 * Design API: build a Studio design (the same StudioProject the Templates
 * studio edits) from words + block shapes, on top of a template. Used by
 *   - the MCP `create_design` tool (an AI agent designs, the result lands in
 *     the workspace's Studio library, editable like any other design);
 *   - the content bot (/render/design draws the card the bot posts).
 * Pure and client-safe: no server imports, so the render page can use it.
 *
 * The agent / model decides only words and block shapes (GenBlock, the
 * studio AI contract); colours, fonts, chrome and layout come from the
 * template, and normalizeResult() clamps everything so the canvas can
 * always draw it.
 */
import { applyGenResult, normalizeResult, type GenPage } from './ai';
import { isDarkHex } from './paint';
import {
  blankProject,
  CARD_STYLES,
  uid,
  type BackgroundStyle,
  type CardStyle,
  type FontId,
  type PostPage,
  type PostSizeId,
  type SocialPlatform,
  type StudioProject,
} from './model';

export interface DesignBrand {
  /** Shown in the card header, e.g. "yourbrand". */
  handle: string;
  /** Profile photo (https or a same-site path). */
  avatarUrl?: string;
  /** Line under the photo in the footer, e.g. "Follow Sosial for daily tips". */
  footer?: string;
  /** Display name. Card styles other than Threads show the footer line as
   *  the header name, so they use this instead (default: the handle). */
  name?: string;
  /** Footer social icons. */
  socials?: { platform: SocialPlatform; handle: string }[];
  /** Footer shows icons only (default) or icons with their handles. */
  iconsOnly?: boolean;
}

/** The placeholder brand a design uses when the caller passes none. */
export const DEFAULT_BRAND: DesignBrand = {
  handle: 'yourbrand',
  name: 'Your brand',
  // Bolt on a filled ink circle: reads as a profile photo, not a bare logo.
  avatarUrl: '/sosial-avatar.png',
  footer: 'Posted with Sosial',
  socials: [
    { platform: 'facebook', handle: 'yourbrand' },
    { platform: 'instagram', handle: '@yourbrand' },
    { platform: 'threads', handle: '@yourbrand' },
    { platform: 'tiktok', handle: '@yourbrand' },
    { platform: 'x', handle: '@yourbrand' },
    { platform: 'bluesky', handle: '@yourbrand.bsky.social' },
    { platform: 'mastodon', handle: '@yourbrand' },
    { platform: 'linkedin', handle: 'yourbrand' },
    { platform: 'youtube', handle: '@yourbrand' },
  ],
};

interface TemplateSpec {
  label: string;
  description: string;
  cardStyle: CardStyle;
  cardColor: string;
  ink: string;
  background: Partial<BackgroundStyle> & { type: BackgroundStyle['type']; color: string; patternColor: string };
  footerInk: string;
  iconColor: 'brand' | 'black' | 'white';
  iconOutline: boolean;
  /** Page font (default Jakarta). */
  font?: FontId;
  /** Social tiles: show only these networks (in this order), each as a dark
   *  rounded tile with a hairline border, at a larger size. */
  tiles?: string[];
}

/** Built-in looks. Ids are stable: agents and the content bot pass them. */
export const DESIGN_TEMPLATES = {
  'threads-dark': {
    label: 'Threads · dark zigzag',
    description: 'Black Threads-style post card on a black and yellow zigzag, white text, avatar and socials footer.',
    cardStyle: 'threads',
    cardColor: '#141414',
    ink: '#FFFFFF',
    background: { type: 'zigzag', color: '#0B0B0B', patternColor: '#FFE45E', patternSize: 24, patternOpacity: 0.22 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: true,
  },
  'threads-light': {
    label: 'Threads · light dots',
    description: 'White Threads-style card on warm paper with dots, dark text.',
    cardStyle: 'threads',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'dots', color: '#F5F1E8', patternColor: '#111111', patternSize: 22, patternOpacity: 0.12 },
    footerInk: '#111111',
    iconColor: 'brand',
    iconOutline: false,
  },
  'x-grid': {
    label: 'X post · blue grid',
    description: 'X-style post card on a bright blue grid.',
    cardStyle: 'x',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'grid', color: '#0EA5E9', patternColor: '#FFFFFF', patternSize: 26, patternOpacity: 0.25 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: false,
  },
  'bolt-minimal': {
    label: 'Minimal · bolt yellow',
    description: 'Clean minimal card on Sosial bolt yellow with stripes, dark text.',
    cardStyle: 'minimal',
    cardColor: '#FFFFFFF2',
    ink: '#111111',
    background: { type: 'stripes', color: '#FFC62E', patternColor: '#111111', patternSize: 26, patternOpacity: 0.08 },
    footerInk: '#111111',
    iconColor: 'black',
    iconOutline: false,
  },
  'x-night': {
    label: 'X post · night stars',
    description: 'Dark X-style card on a deep navy star field, white text.',
    cardStyle: 'x',
    cardColor: '#16181C',
    ink: '#FFFFFF',
    background: { type: 'stars', color: '#0F172A', patternColor: '#60A5FA', patternSize: 26, patternOpacity: 0.28 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: true,
    font: 'inter',
  },
  'instagram-hearts': {
    label: 'Instagram · pink hearts',
    description: 'Instagram-style card on soft pink hearts, Poppins.',
    cardStyle: 'instagram',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'hearts', color: '#FFD1DC', patternColor: '#EC4899', patternSize: 26, patternOpacity: 0.2 },
    footerInk: '#111111',
    iconColor: 'brand',
    iconOutline: false,
    font: 'poppins',
  },
  'facebook-blue': {
    label: 'Facebook · blue dots',
    description: 'Facebook-style card on Facebook blue with white dots.',
    cardStyle: 'facebook',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'dots', color: '#1877F2', patternColor: '#FFFFFF', patternSize: 22, patternOpacity: 0.22 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: false,
    font: 'inter',
  },
  'bluesky-waves': {
    label: 'Bluesky · sky waves',
    description: 'Bluesky-style card on pale sky blue waves.',
    cardStyle: 'bluesky',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'waves', color: '#E1F3FE', patternColor: '#0285FF', patternSize: 28, patternOpacity: 0.2 },
    footerInk: '#111111',
    iconColor: 'brand',
    iconOutline: false,
  },
  'mint-crosses': {
    label: 'Minimal · mint crosses',
    description: 'Clean card on mint green with small crosses, Space Grotesk.',
    cardStyle: 'minimal',
    cardColor: '#FFFFFFF2',
    ink: '#111111',
    background: { type: 'crosses', color: '#C8EFC2', patternColor: '#14532D', patternSize: 24, patternOpacity: 0.14 },
    footerInk: '#111111',
    iconColor: 'black',
    iconOutline: false,
    font: 'space-grotesk',
  },
  'editorial-paper': {
    label: 'Minimal · editorial paper',
    description: 'Magazine look: cream card on paper grid, Playfair serif.',
    cardStyle: 'minimal',
    cardColor: '#FFFDF7',
    ink: '#111111',
    background: { type: 'grid', color: '#F5F1E8', patternColor: '#111111', patternSize: 30, patternOpacity: 0.07 },
    footerInk: '#111111',
    iconColor: 'black',
    iconOutline: true,
    font: 'playfair',
  },
  'threads-lilac': {
    label: 'Threads · lilac doodles',
    description: 'White Threads-style card on lilac doodles.',
    cardStyle: 'threads',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'doodle', color: '#D8D0FF', patternColor: '#4C1D95', patternSize: 30, patternOpacity: 0.14 },
    footerInk: '#111111',
    iconColor: 'brand',
    iconOutline: false,
  },
  'midnight-bolt': {
    label: 'Minimal · midnight bolt',
    description: 'Black card, bolt-yellow text on a dark yellow grid.',
    cardStyle: 'minimal',
    cardColor: '#111111',
    ink: '#FFE45E',
    background: { type: 'grid', color: '#1C1A14', patternColor: '#FFC62E', patternSize: 28, patternOpacity: 0.18 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: true,
    font: 'space-grotesk',
  },
  'orange-pop': {
    label: 'X post · orange pop',
    description: 'White X-style card on bright orange stripes, Poppins.',
    cardStyle: 'x',
    cardColor: '#FFFFFF',
    ink: '#111111',
    background: { type: 'stripes', color: '#F97316', patternColor: '#FFFFFF', patternSize: 26, patternOpacity: 0.18 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: false,
    font: 'poppins',
  },
  'threads-black': {
    label: 'Threads · plain black',
    description: 'Light grey Threads-style card on solid black, no pattern; white outlined social tiles below.',
    cardStyle: 'threads',
    cardColor: '#F2F2F2',
    ink: '#111111',
    background: { type: 'solid', color: '#111111', patternColor: '#111111', patternSize: 24, patternOpacity: 0 },
    footerInk: '#FFFFFF',
    iconColor: 'white',
    iconOutline: true,
    tiles: ['youtube', 'tiktok', 'threads', 'instagram', 'facebook', 'mastodon', 'bluesky', 'linkedin', 'x'],
  },
} satisfies Record<string, TemplateSpec>;

export type DesignTemplateId = keyof typeof DESIGN_TEMPLATES;
export const DESIGN_TEMPLATE_IDS = Object.keys(DESIGN_TEMPLATES) as DesignTemplateId[];

/** One template page, dressed with the brand (handle, photo, socials). */
export function templatePage(id: DesignTemplateId, brand: DesignBrand = DEFAULT_BRAND): PostPage {
  const t: TemplateSpec = DESIGN_TEMPLATES[id] ?? DESIGN_TEMPLATES['threads-dark'];
  const base = blankProject().pages[0];
  const all = (brand.socials ?? []).slice(0, 9);
  // A tiles look shows its own few networks (those the brand has, in the look's order).
  const picked = (t.tiles ?? []).map((pl) => all.find((x) => x.platform === pl)).filter((x): x is NonNullable<typeof x> => !!x);
  const tiles = picked.length >= 2;
  const socials = tiles ? picked : all;
  return {
    ...base,
    id: uid('page'),
    font: t.font ?? 'jakarta',
    cardStyle: t.cardStyle,
    cardColor: t.cardColor,
    cardAuto: true,
    cardH: null,
    cardY: 'middle',
    contentScale: 1.15,
    verified: true,
    showWatermark: true,
    background: { ...base.background, mixEnabled: false, ...t.background },
    title: { ...base.title, text: '', position: 'none' },
    pfp: {
      ...base.pfp,
      uri: brand.avatarUrl,
      hidden: !brand.avatarUrl,
      socialsHidden: socials.length === 0,
      pfpY: 'bottom',
      size: 28,
      socialPos: 'below',
      align: 'center',
      // Header name (non-Threads styles) and the line under the photo.
      username: brand.name ?? brand.handle,
      footerText: brand.footer ?? '',
      customHandle: brand.handle,
      handleColor: t.footerInk,
      handleSize: 8,
      // Up to 9 icons must fit one row (each icon also carries side padding).
      iconSize: tiles ? (socials.length > 6 ? 16 : 22) : socials.length > 6 ? 15 : 20,
      iconOutline: t.iconOutline,
      iconColor: t.iconColor,
      socialGap: tiles ? (socials.length > 6 ? 6 : 10) : socials.length > 6 ? 7 : 8,
      tightIcons: !tiles,
      badgeBg: tiles,
    },
    socials: socials.map((s) => ({
      id: uid('s'), platform: s.platform, handle: brand.iconsOnly === false ? s.handle : '', visible: true, font: t.font ?? 'jakarta', bold: true, italic: false,
    })),
    blocks: [],
  };
}

export interface DesignInput {
  name?: string;
  template?: string;
  size?: PostSizeId;
  brand?: DesignBrand;
  /** Per page: columns=true puts the last two blocks side by side; images
   *  (1-3, e.g. meme panels) are added after the text, side by side. */
  pages: (GenPage & { columns?: boolean; images?: { uri: string; heading?: string }[] })[];
  /** Post caption kept on the first page (the composer uses it). */
  caption?: string;
  /** Limits (the content bot keeps cards short; agents get more room). */
  maxBlocksPerPage?: number;
  maxWordsPerPage?: number;
  /** Look overrides on top of the template (see applyCardOptions). */
  cardStyle?: CardStyle;
  /** How the network logos are drawn (see LOGO_STYLES). */
  logos?: LogoStyle;
  fullCard?: boolean;
  outline?: { width: number; color?: string };
}

/** How the social logos under the card are drawn:
 *  brand = each network's own colours, mono = one colour that suits the backdrop,
 *  outline = line-drawn glyphs, tiles = four bordered tiles. Brand colours would
 *  lose black logos (X, TikTok, Threads) on a dark backdrop, so 'brand' is
 *  skipped there. */
export const LOGO_STYLES = ['brand', 'mono', 'outline', 'tiles'] as const;
export type LogoStyle = (typeof LOGO_STYLES)[number];

export interface CardOptions {
  /** Post chrome (Threads, X, Facebook...) regardless of the template's own. */
  cardStyle?: CardStyle;
  /** Logo style: brand colours, one colour, outlines, or tiles. */
  logos?: LogoStyle;
  /** The card is the whole image (no backdrop, sized to the card). */
  fullCard?: boolean;
  /** Full-card border: 1-4 design px and a colour (default white). */
  outline?: { width: number; color?: string };
}

const HEX = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

/** Applies the API's look overrides to every page. Unknown values are ignored,
 *  an outline only counts on a full card (it is the full card's border). */
export function applyCardOptions(pages: PostPage[], o: CardOptions): PostPage[] {
  const style = o.cardStyle && CARD_STYLES.some((c) => c.id === o.cardStyle) ? o.cardStyle : undefined;
  const width = o.outline ? Math.max(0, Math.min(4, Math.round(o.outline.width))) : undefined;
  const color = o.outline?.color && HEX.test(o.outline.color) ? o.outline.color : undefined;
  const logos = o.logos && (LOGO_STYLES as readonly string[]).includes(o.logos) ? o.logos : undefined;
  return pages.map((p) => {
    let next: PostPage = { ...p };
    if (style) next.cardStyle = style;
    if (logos) next = withLogoStyle(next, logos);
    if (o.fullCard !== undefined) next.fullCard = o.fullCard;
    if (width !== undefined && (next.fullCard ?? false)) {
      next.cardOutlineWidth = width;
      if (width > 0) next.cardOutlineColor = color ?? next.cardOutlineColor ?? '#FFFFFF';
    }
    return next;
  });
}

/** The networks a tiles row shows, in order, when the brand has them: all nine
 *  Sosial accounts (it used to be four, leaving YouTube, X, LinkedIn, Bluesky
 *  and Mastodon off every tiles card). */
const TILE_PLATFORMS = ['youtube', 'tiktok', 'threads', 'instagram', 'facebook', 'mastodon', 'bluesky', 'linkedin', 'x'];

/** Dress a page's social logos in one of the LOGO_STYLES. */
export function withLogoStyle(page: PostPage, logos: LogoStyle): PostPage {
  // The handle colour is the footer's ink: light ink means a dark backdrop.
  const onDark = !isDarkHex(page.pfp.handleColor ?? '#111111');
  let socials = page.socials;
  const pfp = { ...page.pfp };
  if (logos === 'tiles') {
    const picked = TILE_PLATFORMS.map((pl) => socials.find((x) => x.platform === pl)).filter((x): x is NonNullable<typeof x> => !!x);
    if (picked.length >= 2) socials = picked;
    pfp.badgeBg = picked.length >= 2;
    pfp.tightIcons = picked.length < 2;
    pfp.iconColor = 'white';
    pfp.iconOutline = true;
    // Nine tiles must fit one row: smaller tiles when there are many.
    pfp.iconSize = socials.length > 6 ? 16 : 22;
    pfp.socialGap = socials.length > 6 ? 6 : 10;
  } else {
    pfp.badgeBg = false;
    pfp.tightIcons = true;
    pfp.iconSize = socials.length > 6 ? 15 : 20;
    pfp.socialGap = socials.length > 6 ? 7 : 8;
    if (logos === 'brand') {
      // Black brand logos disappear on a dark backdrop: fall back to white there.
      pfp.iconColor = onDark ? 'white' : 'brand';
      pfp.iconOutline = false;
    } else if (logos === 'mono') {
      pfp.iconColor = onDark ? 'white' : 'black';
      pfp.iconOutline = false;
    } else {
      pfp.iconColor = onDark ? 'white' : 'black';
      pfp.iconOutline = true;
    }
  }
  return { ...page, socials, pfp };
}

export interface DesignResult {
  project: StudioProject;
  warnings: string[];
}

/** Soft box behind side-by-side blocks so the two columns read apart. */
function boxFor(ink: string): string {
  return ink.toUpperCase() === '#111111' ? '#1111110D' : '#FFFFFF14';
}

/** Words + block shapes -> a full, render-ready Studio design. */
export function buildDesign(input: DesignInput): DesignResult {
  const templateId = (DESIGN_TEMPLATE_IDS as string[]).includes(input.template ?? '')
    ? (input.template as DesignTemplateId)
    : 'threads-dark';
  const tpl = templatePage(templateId, input.brand ?? DEFAULT_BRAND);
  const gen = normalizeResult(
    input.pages,
    {
      prompt: '',
      language: 'auto',
      pages: Math.max(1, Math.min(10, input.pages.length)),
      maxBlocksPerPage: Math.max(1, Math.min(4, input.maxBlocksPerPage ?? 3)),
      maxWordsPerPage: Math.max(20, Math.min(220, input.maxWordsPerPage ?? 150)),
    },
    'api',
  );
  const ink = DESIGN_TEMPLATES[templateId].ink;
  // 9:16 video frames are read on a phone: bigger content than the feed card.
  if (input.size === 'story') tpl.contentScale = 1.45;
  const pages = applyGenResult(gen, tpl).map((p, i) => {
    let blocks = p.blocks.map((b) => ({ ...b, textColor: ink }));
    // Side by side: do / don't, myth / fact, expectation / reality.
    if (input.pages[i]?.columns && blocks.length >= 2) {
      const n = blocks.length;
      blocks = blocks.map((b, j) =>
        j >= n - 2 ? { ...b, style: { ...(b.style ?? {}), width: 0.5, beside: j === n - 1, boxBg: boxFor(ink) } } : b,
      );
    }
    // Picture panels (meme faces, screenshots): side by side, square, framed.
    const imgs = (input.pages[i]?.images ?? []).filter((im) => typeof im.uri === 'string' && im.uri).slice(0, 3);
    imgs.forEach((im, j) => {
      blocks.push({
        id: uid('b'),
        type: 'image',
        heading: im.heading?.slice(0, 60),
        items: [],
        imageUri: im.uri,
        imageAspect: 'square',
        textColor: ink,
        // One panel stays a centred square so a 4:5 card still fits it.
        style: imgs.length === 1
          ? { width: 0.6, align: 'center', imageFit: 'cover', imageRadius: 0.06 }
          : { width: 1 / imgs.length, beside: j > 0, imageFit: 'cover', imageRadius: 0.06 },
      });
    });
    return { ...p, font: tpl.font, blocks };
  });
  const dressed = applyCardOptions(pages, { cardStyle: input.cardStyle, logos: input.logos, fullCard: input.fullCard, outline: input.outline });
  if (dressed[0] && input.caption) dressed[0].caption = input.caption.slice(0, 5000);
  const project: StudioProject = {
    ...blankProject(input.name?.slice(0, 80) || 'AI design'),
    sizeId: input.size ?? 'portrait',
    font: tpl.font,
    pages: dressed,
  };
  return { project, warnings: gen.warnings };
}
