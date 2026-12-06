/**
 * Link page layout (Sosial Pages phase 1, slice 5): a single column (stack)
 * or a bento grid of 2–4 columns where each block takes a width and height.
 *
 *   page   link_pages.layout   { mode, cols, colsSm, row }
 *   block  link_blocks.layout  { w, h, sm }  (unset = its kind's default size)
 *
 * The grid is responsive to the page column's own width (a CSS container
 * query, components/linkPage.css): a phone gets its own column count
 * (colsSm, 1–4) and each block can take a width of its own there (sm),
 * falling back to one column for small tiles and the full row for wider
 * ones. The editor's phone / desktop preview shows the real difference.
 *
 * Pure: no I/O, no React. Stored values are cleaned here before saving and
 * again when a release is read.
 */

export type LayoutMode = 'stack' | 'grid';
export type GridCols = 2 | 3 | 4;
/** Columns on a phone-wide page. */
export type PhoneCols = 1 | 2 | 3 | 4;
/** A block's width in columns, or the whole row. */
export type BlockWidth = 1 | 2 | 3 | 4 | 'full';
export type BlockHeight = 1 | 2 | 3;
/** Which switch of the page a block belongs to (the Links / Shop tabs). */
export type PageTab = 'links' | 'shop';

export interface TabLayout {
  mode?: LayoutMode;
  /** Columns on a wide page (the grid). */
  cols?: GridCols;
  /** Columns on a phone-wide page; unset = two. */
  colsSm?: PhoneCols;
  /** Height of one grid row, px. */
  row?: number;
}

export interface PageLayout extends TabLayout {
  /** Split the body into Links and Shop switches; unset = one list. */
  tabs?: boolean;
  /** Shop's own layout when it differs from Links; unset = the same. */
  shop?: TabLayout;
}

export interface BlockLayout {
  w?: BlockWidth;
  h?: BlockHeight;
  /** Width on a phone-wide page; unset = one column for small tiles, else the row. */
  sm?: BlockWidth;
  /** Which switch it shows in; unset = the kind decides. */
  tab?: PageTab;
}

export const GRID_COLS: GridCols[] = [2, 3, 4];
export const PHONE_COLS: PhoneCols[] = [1, 2, 3, 4];
export const ROW = { min: 56, max: 200, step: 4, def: 88 };
/** On a page column narrower than this, the grid uses the phone layout. */
export const PHONE_BREAK_PX = 440;

/** The page's layout with every value filled in. */
export interface ResolvedLayout {
  mode: LayoutMode;
  cols: GridCols;
  colsSm: PhoneCols;
  row: number;
  tabs: boolean;
}

export function resolveLayout(raw: PageLayout | null | undefined): ResolvedLayout {
  const l = cleanPageLayout(raw);
  return { mode: l.mode ?? 'stack', cols: l.cols ?? 2, colsSm: l.colsSm ?? 2, row: l.row ?? ROW.def, tabs: l.tabs === true };
}

/** The Shop tab's layout: its own values where set, else the Links page's. */
export function resolveShopLayout(raw: PageLayout | null | undefined): ResolvedLayout {
  const page = resolveLayout(raw);
  const shop = cleanTabLayout(raw && typeof raw === 'object' ? (raw as Record<string, unknown>).shop : null);
  return {
    mode: shop.mode ?? page.mode,
    cols: shop.cols ?? page.cols,
    colsSm: shop.colsSm ?? page.colsSm,
    row: shop.row ?? page.row,
    tabs: page.tabs,
  };
}

/** Keep only known, in-range stack/grid values (one tab's layout). */
export function cleanTabLayout(raw: unknown): TabLayout {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: TabLayout = {};
  if (r.mode === 'stack' || r.mode === 'grid') out.mode = r.mode;
  if (GRID_COLS.includes(r.cols as GridCols)) out.cols = r.cols as GridCols;
  if (PHONE_COLS.includes(r.colsSm as PhoneCols)) out.colsSm = r.colsSm as PhoneCols;
  if (typeof r.row === 'number' && Number.isFinite(r.row)) {
    const v = Math.min(ROW.max, Math.max(ROW.min, r.row));
    out.row = Math.round((v - ROW.min) / ROW.step) * ROW.step + ROW.min;
  }
  return out;
}

/** Keep only known, in-range page layout values (Links, Shop mode and Shop's own layout). */
export function cleanPageLayout(raw: unknown): PageLayout {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: PageLayout = cleanTabLayout(raw);
  if (r.tabs === true) out.tabs = true;
  const shop = cleanTabLayout(r.shop);
  if (Object.keys(shop).length) out.shop = shop;
  return out;
}

const width = (v: unknown): BlockWidth | undefined =>
  v === 'full' || v === 1 || v === 2 || v === 3 || v === 4 ? v : undefined;

/** Keep only known block sizes. */
export function cleanBlockLayout(raw: unknown): BlockLayout {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: BlockLayout = {};
  const w = width(r.w);
  const sm = width(r.sm);
  if (w !== undefined) out.w = w;
  if (sm !== undefined) out.sm = sm;
  if (r.tab === 'links' || r.tab === 'shop') out.tab = r.tab;
  if (r.h === 1 || r.h === 2 || r.h === 3) out.h = r.h;
  return out;
}

/** A grid cell's attributes: width on a wide page, width on a phone, and height. */
export interface CellSize {
  /** '1'…'3' columns, or 'full'. */
  w: string;
  /** On a phone: 1–4 columns, or the whole row. */
  sm: string;
  h: string;
}

/**
 * Where a block sits in the grid: its own size, else its kind's default,
 * clamped to the page's columns (wider than the grid = the whole row).
 * On a phone, `sm` wins; unset keeps the old rule (small tiles stay a tile,
 * wider ones take the row), now clamped to the phone's own column count.
 */
export function cellSize(
  layout: BlockLayout | null | undefined,
  kindDefault: BlockLayout,
  cols: GridCols,
  colsSm: PhoneCols = 2,
): CellSize {
  const own = cleanBlockLayout(layout);
  const w = own.w ?? kindDefault.w ?? 'full';
  const h = own.h ?? kindDefault.h ?? 1;
  const wide = w === 'full' || w >= cols ? 'full' : String(w);
  const phoneW = own.sm ?? kindDefault.sm ?? (w === 1 ? 1 : 'full');
  const phone = phoneW === 'full' || phoneW >= colsSm ? 'full' : String(phoneW);
  return { w: wide, sm: phone, h: String(h) };
}
