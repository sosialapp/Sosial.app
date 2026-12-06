/**
 * Posting insights: the heatmap grid, best time to post, posting grade and
 * streak. The numbers come from the `posting_insights` database function
 * (migration p137); this file only shapes them for display.
 *
 * Mobile mirror: src/utils/postingInsights.ts. Keep both files identical.
 */

export interface HeatCell {
  /** channel id, or null for the whole workspace */
  c: string | null;
  /** weekday, 0 = Sunday */
  d: number;
  /** hour 0-23 in the viewer's timezone */
  h: number;
  /** average audience (views, or interactions where views are unavailable) */
  a: number;
  /** posts behind the average */
  n: number;
}

export interface PostingInsights {
  cells: HeatCell[];
  streak: number;
  bestStreak: number;
  activeDays30: number;
  posts30: number;
  score: number;
  /** share of active workspaces this one outscores, 0-100 */
  percentile: number | null;
  /** how many workspaces published in the last 30 days */
  population: number;
  tz: string;
}

/** Hours shown on the grid: 7 a.m. to 11 p.m. */
export const HEAT_HOURS = Array.from({ length: 17 }, (_, i) => i + 7);

/** Monday first, as the weekday number the database uses (0 = Sunday). */
export const HEAT_DAYS = [1, 2, 3, 4, 5, 6, 0];

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function hourLabel(h: number): string {
  const suffix = h < 12 ? 'a' : 'p';
  const base = h % 12 === 0 ? 12 : h % 12;
  return `${base}${suffix}`;
}

export interface HeatGridCell {
  d: number;
  h: number;
  /** 0 = never posted here; 1-5 = low to high average */
  level: 0 | 1 | 2 | 3 | 4 | 5;
  avg: number;
  n: number;
  best: boolean;
}

export interface HeatGrid {
  rows: { day: number; label: string; cells: HeatGridCell[] }[];
  best: HeatGridCell | null;
  /** at least one cell has posts */
  hasData: boolean;
}

/** The grid for one channel (or all channels when channelId is null). */
export function buildHeatGrid(cells: HeatCell[], channelId: string | null): HeatGrid {
  const mine = cells.filter((c) => (c.c ?? null) === channelId && HEAT_HOURS.includes(c.h));
  const key = (d: number, h: number) => d * 24 + h;
  const byKey = new Map(mine.map((c) => [key(c.d, c.h), c]));
  const max = mine.reduce((m, c) => Math.max(m, c.a), 0);
  // The ring marks one cell: the best average, the busier cell on a tie.
  const bestCell = mine.reduce<HeatCell | null>(
    (b, c) => (c.a > 0 && (!b || c.a > b.a || (c.a === b.a && c.n > b.n)) ? c : b),
    null,
  );
  const level = (avg: number): HeatGridCell['level'] => {
    if (max <= 0 || avg <= 0) return 1;
    return Math.min(5, Math.max(1, Math.ceil((avg / max) * 5))) as HeatGridCell['level'];
  };
  const rows = HEAT_DAYS.map((day) => ({
    day,
    label: DAY_LABELS[day],
    cells: HEAT_HOURS.map((h) => {
      const c = byKey.get(key(day, h));
      return {
        d: day,
        h,
        level: c ? level(c.a) : 0,
        avg: c?.a ?? 0,
        n: c?.n ?? 0,
        best: !!bestCell && bestCell.d === day && bestCell.h === h,
      } as HeatGridCell;
    }),
  }));
  const best = rows.flatMap((r) => r.cells).find((c) => c.best) ?? null;
  return { rows, best, hasData: mine.length > 0 };
}

/* ------------------------------------------------------------------ grade */

export type Grade = 'C' | 'B' | 'A' | 'S' | 'S+';
export const GRADES: Grade[] = ['C', 'B', 'A', 'S', 'S+'];

/** Percentile needs a crowd to mean anything; below this, grade by activity. */
export const MIN_POPULATION = 5;

/**
 * How each grade is earned, lowest first. `percentile`: the share of active
 * Sosial workspaces you outscore (used once enough workspaces exist).
 * `days`: active posting days in the last 30, used before that, and the
 * plain-language target shown to users for each grade.
 *
 * Score = active days in the last 30 x 10 + posts in the last 30 (max 60),
 * so posting on more days counts far more than posting more on one day.
 */
export const GRADE_RULES: { grade: Grade; percentile: number; days: number }[] = [
  { grade: 'C', percentile: 0, days: 0 },
  { grade: 'B', percentile: 30, days: 5 },
  { grade: 'A', percentile: 60, days: 12 },
  { grade: 'S', percentile: 80, days: 20 },
  { grade: 'S+', percentile: 95, days: 26 },
];

export function gradeFor(i: Pick<PostingInsights, 'percentile' | 'population' | 'activeDays30'>): Grade {
  const byPercentile = i.percentile !== null && i.population >= MIN_POPULATION;
  let g: Grade = 'C';
  for (const r of GRADE_RULES) {
    if (byPercentile ? (i.percentile as number) >= r.percentile : i.activeDays30 >= r.days) g = r.grade;
  }
  return g;
}

/** Grade badge colours: [background, text]. */
export const GRADE_TONE: Record<Grade, [string, string]> = {
  C: ['#E7E5DF', '#57534B'],
  B: ['#D6E8FF', '#17428A'],
  A: ['#CDEFD3', '#146B2E'],
  S: ['#FFE08F', '#6B4A00'],
  'S+': ['#8656DB', '#FFFFFF'],
};

/** Intensity colours for levels 0-5 (0 = grey, never posted at this hour). */
export const HEAT_COLORS = ['#F1F0EE', '#EDE7FB', '#D9CCF6', '#C0A8F0', '#A27DE6', '#8656DB'];

/** The same scale for dark mode (dark boxes, purple glow). */
export const HEAT_COLORS_DARK = ['#2A2723', '#2D2745', '#3F3470', '#5744A0', '#7557D1', '#9A78F2'];
