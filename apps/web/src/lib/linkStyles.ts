import type { LinkAppearance } from './linkPage';

/**
 * The style library (Sosial Pages phase 2): one-click starting points that
 * set a page's whole look: background, the materials of buttons and cards,
 * colours, font and fine-tune values. Not themes in the old sense: each one
 * is just an appearance, so everything stays editable afterwards, and styles
 * combine by picking a different material for buttons or cards.
 *
 * Applying a style replaces `theme` and `appearance` (one undoable step); the
 * page's layout and blocks are untouched. Every value here must survive
 * cleanAppearance unchanged (linkStyles.test.ts).
 */

export interface LinkStyle {
  id: string;
  label: string;
  /** One line about it, for the gallery. */
  blurb: string;
  /** Base theme (a THEMES key): the Buy pill's accent and any value the appearance leaves out. */
  theme: string;
  appearance: LinkAppearance;
}

export const STYLES: LinkStyle[] = [
  {
    id: 'minimal', label: 'Minimalism', blurb: 'Black on white, nothing extra', theme: 'mono',
    appearance: { bg: { kind: 'flat', color: '#FAFAF9' }, button: { style: 'fill', shape: 'rounded', color: '#111111', text: '#FFFFFF' }, card: { style: 'soft', color: '#FFFFFF', text: '#111111' }, font: 'Inter', text: '#111111', tune: { btnRadius: 12, cardRadius: 16, gap: 10, weight: 700, tracking: -0.01, shadow: 0.6 } },
  },
  {
    id: 'glass', label: 'Glassmorphism', blurb: 'Frosted panels over colour', theme: 'bloom',
    appearance: { bg: { kind: 'gradient', color: '#4F46E5', color2: '#EC4899' }, button: { style: 'glass', shape: 'rounded', color: '#FFFFFF', text: '#FFFFFF' }, card: { style: 'glass' }, font: 'Poppins', text: '#FFFFFF' },
  },
  {
    id: 'liquid', label: 'Liquid Glass', blurb: 'Deep glass over moving light', theme: 'ocean',
    appearance: { bg: { kind: 'liquid', color: '#0B1026', color2: '#3D7BFF', motion: true }, button: { style: 'liquid', shape: 'pill', color: '#FFFFFF', text: '#FFFFFF' }, card: { style: 'liquid' }, font: 'Inter', text: '#FFFFFF' },
  },
  {
    id: 'neumorph', label: 'Neumorphism', blurb: 'Pressed out of the page', theme: 'fog',
    appearance: { bg: { kind: 'flat', color: '#E6E9EF' }, button: { style: 'neumorph', shape: 'rounded', color: '#E6E9EF', text: '#4A5568' }, font: 'DM Sans', text: '#4A5568', tune: { btnRadius: 18, cardRadius: 22, gap: 16 } },
  },
  {
    id: 'clay', label: 'Claymorphism', blurb: 'Soft, puffy, pastel', theme: 'dots',
    appearance: { bg: { kind: 'flat', color: '#F5E6FF' }, button: { style: 'clay', shape: 'pill', color: '#C9A7FF', text: '#3B1E6B' }, card: { style: 'clay' }, font: 'Poppins', title: { font: 'Rubik', color: '#3B1E6B' }, text: '#3B1E6B', tune: { gap: 16 } },
  },
  {
    id: '3d', label: '3D', blurb: 'Chunky buttons that press in', theme: 'sunset',
    appearance: { bg: { kind: 'flat', color: '#FFE9D6' }, button: { style: 'extruded', shape: 'rounded', color: '#FF6B35', text: '#FFFFFF' }, card: { style: 'soft', color: '#FFFFFF', text: '#2B1A10' }, font: 'Poppins', title: { font: 'Rubik', color: '#2B1A10' }, text: '#2B1A10', tune: { gap: 18 } },
  },
  {
    id: 'glossy', label: 'Glossy', blurb: 'Shiny candy buttons', theme: 'sky',
    appearance: { bg: { kind: 'gradient', color: '#0F2027', color2: '#2C5364' }, button: { style: 'glossy', shape: 'pill', color: '#2F80ED', text: '#FFFFFF' }, card: { style: 'glass', color: '#FFFFFF', text: '#FFFFFF' }, font: 'Inter', text: '#FFFFFF' },
  },
  {
    id: 'sketch', label: 'Hand-drawn', blurb: 'Ink on paper', theme: 'mono',
    appearance: { bg: { kind: 'flat', color: '#FFFDF5' }, button: { style: 'sketch', shape: 'rounded', color: '#FFFDF5', text: '#222222' }, card: { style: 'sketch' }, font: 'Caveat', text: '#222222', tune: { size: 120 } },
  },
  {
    id: 'brutal', label: 'Neo-Brutalism', blurb: 'Loud, square, hard shadows', theme: 'mono',
    appearance: { bg: { kind: 'flat', color: '#FFE14D' }, button: { style: 'hard', shape: 'square', color: '#FFFFFF', text: '#000000' }, card: { style: 'hard', color: '#FF90E8', text: '#000000' }, font: 'Space Grotesk', title: { font: 'Archivo Black', color: '#000000' }, text: '#000000', tune: { border: 3, shadow: 1.5 } },
  },
  {
    id: 'memphis', label: 'Memphis', blurb: 'Zigzags, primaries and black outlines', theme: 'blush',
    appearance: {
      bg: { kind: 'zigzag', color: '#FFF4E0', color2: '#FFE0EC' },
      button: { style: 'hard', shape: 'rounded', color: '#FFD23F', text: '#1A1A1A' },
      card: { style: 'hard', color: '#3EC1D3', text: '#1A1A1A' },
      font: 'Space Grotesk', title: { font: 'Archivo Black', color: '#1A1A1A' }, text: '#1A1A1A',
      tune: { btnRadius: 12, cardRadius: 16, shadow: 0.8, gap: 14 },
    },
  },
  {
    id: 'y2k', label: 'Y2K', blurb: 'Chrome and holo, 2000s web', theme: 'blush',
    appearance: { bg: { kind: 'gradient', color: '#C8D8FF', color2: '#FFD1F3' }, button: { style: 'chrome', shape: 'pill', color: '#B9C6FF', text: '#1B1B3A' }, card: { style: 'holo' }, font: 'Space Mono', title: { font: 'Unbounded', color: '#1B1B3A' }, text: '#1B1B3A' },
  },
  {
    id: 'punk', label: 'Punk', blurb: 'Black, red, no rules', theme: 'mono',
    appearance: { bg: { kind: 'stripe', color: '#111111', color2: '#1C1C1C' }, button: { style: 'hard', shape: 'square', color: '#FF2D2D', text: '#FFFFFF' }, card: { style: 'hard', color: '#F2F2F2', text: '#111111' }, font: 'Space Grotesk', title: { font: 'Archivo Black', color: '#FF2D2D' }, text: '#F2F2F2', tune: { border: 3 } },
  },
  {
    id: 'riso', label: 'Risograph', blurb: 'Two inks, slightly off', theme: 'blush',
    appearance: { bg: { kind: 'flat', color: '#F7F1E3' }, button: { style: 'riso', shape: 'rounded', color: '#3A5BFF', text: '#FFFFFF' }, card: { style: 'riso' }, font: 'Space Grotesk', text: '#1F2BA8' },
  },
  {
    id: 'retro', label: 'Retro Futurism', blurb: 'Sunset gradients, neon type', theme: 'bolt',
    appearance: { bg: { kind: 'gradient', color: '#2B0A3D', color2: '#FF6B3D' }, button: { style: 'gradient', shape: 'pill', color: '#FF3CAC', text: '#FFFFFF' }, card: { style: 'glass', color: '#FFFFFF', text: '#FFFFFF' }, font: 'Space Mono', title: { font: 'Unbounded', color: '#FFD36E' }, text: '#FFFFFF' },
  },
  {
    id: 'editorial', label: 'Editorial', blurb: 'A magazine page', theme: 'mono',
    appearance: { bg: { kind: 'flat', color: '#FAFAF7' }, button: { style: 'outline', shape: 'square', color: '#111111', text: '#111111' }, font: 'Inter', title: { font: 'Playfair Display', color: '#111111' }, text: '#111111', tune: { align: 'left', tracking: -0.01, weight: 700, gap: 8 } },
  },
  {
    id: 'soft', label: 'Soft UI', blurb: 'Calm, rounded, gentle depth', theme: 'sky',
    appearance: { bg: { kind: 'gradient', color: '#F3F6FB', color2: '#E9EEF7' }, button: { style: 'soft', shape: 'rounded', color: '#FFFFFF', text: '#2D3748' }, font: 'DM Sans', title: { font: 'Fraunces', color: '#1F2633' }, text: '#2D3748', tune: { btnRadius: 20, cardRadius: 24, shadow: 1.4, gap: 14 } },
  },
  {
    id: 'chrome', label: 'Chrome', blurb: 'Polished metal on black', theme: 'charcoal',
    appearance: { bg: { kind: 'gradient', color: '#1A1A1A', color2: '#3A3A3A' }, button: { style: 'chrome', shape: 'pill', color: '#AAB2BD', text: '#141414' }, card: { style: 'chrome' }, font: 'Space Grotesk', title: { font: 'Unbounded', color: '#E6EBF0' }, text: '#F0F0F0' },
  },
  {
    id: 'holo', label: 'Holographic', blurb: 'Iridescent foil', theme: 'dots',
    appearance: { bg: { kind: 'flat', color: '#F4F1FF' }, button: { style: 'holo', shape: 'pill', color: '#E9D8FF', text: '#2A1B4A' }, card: { style: 'holo' }, font: 'Poppins', title: { font: 'Syne', color: '#2A1B4A' }, text: '#2A1B4A' },
  },
  {
    id: 'organic', label: 'Organic', blurb: 'Green liquid that drifts', theme: 'forest',
    appearance: { bg: { kind: 'liquid', color: '#0F3B2E', color2: '#7BD389', motion: true }, button: { style: 'soft', shape: 'pill', color: '#E8F5E9', text: '#0F3B2E' }, font: 'DM Sans', title: { font: 'DM Serif Display', color: '#E8F5E9' }, text: '#E8F5E9' },
  },
  {
    id: 'desktop95', label: 'Windows 95', blurb: 'Grey bevels on the teal desktop', theme: 'cobalt',
    appearance: {
      bg: { kind: 'flat', color: '#008080' },
      button: { style: 'win95', shape: 'square', color: '#C0C0C0', text: '#000000' },
      card: { style: 'win95', color: '#C0C0C0', text: '#000000' },
      font: 'Verdana', title: { color: '#FFFFFF' }, text: '#FFFFFF',
      tune: { border: 1, btnRadius: 0, cardRadius: 0, gap: 10 },
    },
  },
  {
    id: 'pixel', label: 'Pixel Arcade', blurb: 'Coin-op yellow and pink on a night grid', theme: 'ink',
    appearance: {
      bg: { kind: 'grid', color: '#0B0F2A', color2: '#2A3478' },
      button: { style: 'pixel', shape: 'square', color: '#FFD23F', text: '#1A1033' },
      card: { style: 'pixel', color: '#1C2464', text: '#F2F5FF' },
      font: 'VT323', title: { font: 'Press Start 2P', color: '#5CE1FF' }, text: '#E8ECFF',
      tune: { size: 130, btnRadius: 0, cardRadius: 0, border: 2, shadowColor: '#E4387A', gap: 14 },
    },
  },
  {
    id: 'scrapbook', label: 'Scrapbook', blurb: 'Taped paper and handwriting', theme: 'sand',
    appearance: {
      bg: { kind: 'flat', color: '#F3EAD8' },
      button: { style: 'sketch', shape: 'rounded', color: '#FFF9EC', text: '#2B2116' },
      card: { style: 'sketch', color: '#FFFDF6', text: '#2B2116' },
      font: 'Caveat', title: { font: 'Fraunces', color: '#2B2116' }, text: '#2B2116',
      tune: { size: 125, align: 'left', border: 2, btnRadius: 12, cardRadius: 8, gap: 14 },
    },
  },
  {
    id: 'vaporwave', label: 'Vaporwave', blurb: 'Neon liquid, late-night type', theme: 'bloom',
    appearance: {
      bg: { kind: 'liquid', color: '#12002B', color2: '#FF3CAC', motion: true },
      button: { style: 'chrome', shape: 'pill', color: '#B9C6FF', text: '#140024' },
      card: { style: 'glass', color: '#3D1E6D', text: '#F5E9FF' },
      font: 'Space Mono', title: { font: 'Unbounded', color: '#7DF9FF' }, text: '#F5E9FF',
      tune: { tracking: 0.02 },
    },
  },
  {
    id: 'acid', label: 'Acid Graphic', blurb: 'Lime linework on black, techno type', theme: 'mono',
    appearance: {
      bg: { kind: 'grid', color: '#0A0A0A', color2: '#2B2B2B' },
      button: { style: 'outline', shape: 'square', color: '#C6FF1A', text: '#C6FF1A' },
      card: { style: 'fill', color: '#C6FF1A', text: '#0A0A0A' },
      font: 'Space Mono', title: { font: 'Unbounded', color: '#C6FF1A' }, text: '#EDEDED',
      tune: { border: 1, btnRadius: 0, cardRadius: 0, tracking: 0.02, gap: 10 },
    },
  },
  {
    id: 'silk', label: 'Silk', blurb: 'Soft white fabric, quiet type', theme: 'fog',
    appearance: {
      bg: { kind: 'silk', color: '#F7F4EE', color2: '#D8D2C6', motion: true },
      button: { style: 'soft', shape: 'pill', color: '#FFFFFF', text: '#2B2721' },
      card: { style: 'soft', color: '#FFFFFF', text: '#2B2721' },
      font: 'DM Serif Display', text: '#2B2721',
      tune: { btnRadius: 16, cardRadius: 20, shadow: 0.8 },
    },
  },
  {
    id: 'collage', label: 'Paper Collage', blurb: 'Hand-cut paper on kraft', theme: 'mono',
    appearance: {
      bg: { kind: 'flat', color: '#D6C3A1' },
      button: { style: 'collage', shape: 'square', color: '#F7F2E7', text: '#1B1712' },
      card: { style: 'collage', color: '#E4572E', text: '#FFF8EC' },
      font: 'Space Grotesk', title: { font: 'Fraunces', color: '#1B1712' }, text: '#1B1712',
      tune: { border: 0, gap: 16, tracking: -0.01 },
    },
  },
  {
    id: 'crayon', label: 'Crayon', blurb: 'Waxy colour drawn on paper', theme: 'sand',
    appearance: {
      bg: { kind: 'flat', color: '#FBF6E7' },
      button: { style: 'crayon', shape: 'rounded', color: '#8CC8F2', text: '#16324F' },
      card: { style: 'crayon', color: '#FFE07A', text: '#3A2412' },
      font: 'Caveat', title: { font: 'Caveat', color: '#3A2412' }, text: '#3A2412',
      tune: { size: 125, leading: 1.35, gap: 16 },
    },
  },
  {
    id: 'oneline', label: 'One Line', blurb: 'A single ink line on warm paper', theme: 'mono',
    appearance: {
      bg: { kind: 'flat', color: '#FAF7EF' },
      button: { style: 'oneline', shape: 'rounded', color: '#FAF7EF', text: '#1C1915' },
      card: { style: 'oneline', color: '#FAF7EF', text: '#1C1915' },
      font: 'Inter', title: { font: 'Instrument Serif', color: '#1C1915' }, text: '#1C1915',
      tune: { size: 110, weight: 600, btnRadius: 22, cardRadius: 20, gap: 16 },
    },
  },
  {
    id: 'cyberpunk', label: 'Cyberpunk', blurb: 'Neon towers in the rain', theme: 'dark',
    appearance: {
      bg: { kind: 'cyber', color: '#07030F', color2: '#22E6FF', motion: true },
      button: { style: 'neon', shape: 'rounded', color: '#F5D90A', text: '#FFF8D6' },
      card: { style: 'neon', color: '#FF2BD6', text: '#FFEAFB' },
      font: 'Space Grotesk', title: { font: 'Unbounded', color: '#FFFFFF' }, text: '#E8E6F5',
      tune: { tracking: 0.02, btnRadius: 10, cardRadius: 12, gap: 14 },
    },
  },
  {
    id: 'pixelquest', label: 'Pixel Quest', blurb: 'Sky islands, a castle and a portal', theme: 'light',
    appearance: {
      bg: { kind: 'quest', color: '#7CC8FF', color2: '#5EC45B', motion: true },
      button: { style: 'quest', shape: 'rounded', color: '#EFEBFF', text: '#241E4E' },
      card: { style: 'quest', color: '#F8F5FF', text: '#241E4E' },
      font: 'VT323', title: { font: 'VT323', color: '#FFFFFF' }, text: '#FFFFFF',
      tune: { size: 120, btnRadius: 4, cardRadius: 6, border: 2, shadow: 1.2, shadowColor: '#2A2350', gap: 12 },
    },
  },
];

/** The style a page currently matches exactly, if any (to mark it in the gallery). */
export function currentStyle(theme: string, appearance: LinkAppearance | null | undefined): LinkStyle | null {
  const a = JSON.stringify(appearance ?? {});
  return STYLES.find((s) => s.theme === theme && JSON.stringify(s.appearance) === a) ?? null;
}
