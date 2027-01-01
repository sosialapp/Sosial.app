/**
 * Leads (p374): how close someone is to buying, saved groups, and people from
 * a list. Pure helpers; the rules live in the database.
 */
import { STAGES, stageLabel, type Stage } from '@/lib/customerCards';

export type Band = 'cold' | 'warm' | 'hot';

/** One number says it all: 1-5 cold, 6-10 warm, 11-15 hot. Nothing means not set, which is not cold. */
export const BANDS: { value: Band; label: string; base: number }[] = [
  { value: 'cold', label: 'Cold', base: 0 },
  { value: 'warm', label: 'Warm', base: 5 },
  { value: 'hot', label: 'Hot', base: 10 },
];

export function readHeat(heat: number | null | undefined): { band: Band; label: string; bars: number } | null {
  if (!heat || heat < 1 || heat > 15) return null;
  const b = BANDS[Math.ceil(heat / 5) - 1];
  return { band: b.value, label: b.label, bars: heat - b.base };
}

export const toHeat = (band: Band, bars: number): number => (BANDS.find((b) => b.value === band)?.base ?? 0) + Math.min(5, Math.max(1, bars));

/* --------------------------------- groups --------------------------------- */

/** What a group (and the list) filters on. Nothing set means everyone. */
export interface Rules {
  stage?: Stage[];
  heat?: (Band | 'none')[];
  tags?: string[];
  promo?: 'yes' | 'no' | 'ask';
  chat?: 'week' | 'month' | 'quiet' | 'never' | 'link' | 'shop';
  channel?: string;
}

export interface CrmGroup {
  id: string;
  name: string;
  rules: Rules;
}

export const PROMO_FILTERS = [
  { value: 'yes', label: 'Agreed to promotions' },
  { value: 'ask', label: 'Not asked yet' },
  { value: 'no', label: 'No promotions' },
] as const;

export const CHAT_FILTERS = [
  { value: 'week', label: 'Wrote in the last 7 days' },
  { value: 'month', label: 'Wrote in the last 30 days' },
  { value: 'quiet', label: 'Quiet for 30 days' },
  { value: 'never', label: 'Never wrote' },
  // p380: a form or an order there.
  { value: 'link', label: 'Came by your link page' },
  // p381
  { value: 'shop', label: 'Ordered in your shop' },
] as const;

const KEYS = ['stage', 'heat', 'tags', 'promo', 'chat', 'channel'] as const;

/** Without empty parts, in one order, so two of them can be compared as text. */
export function cleanRules(r: Rules): Rules {
  const out: Record<string, unknown> = {};
  for (const k of KEYS) {
    const v = r[k];
    if (Array.isArray(v) ? v.length : v) out[k] = Array.isArray(v) ? [...v].sort() : v;
  }
  return out as Rules;
}

export const sameRules = (a: Rules, b: Rules): boolean => JSON.stringify(cleanRules(a)) === JSON.stringify(cleanRules(b));

const either = (list: string[]) => list.join(' or ');

/** "Hot or Warm, tag VIP, Agreed to promotions": a group in words. */
export function rulesText(r: Rules, channelName?: (id: string) => string | undefined): string {
  const c = cleanRules(r);
  return [
    c.heat ? either([...BANDS].reverse().filter((b) => c.heat?.includes(b.value)).map((b) => b.label).concat(c.heat.includes('none') ? ['Heat not set'] : [])) : '',
    c.stage ? either(STAGES.filter((s) => c.stage?.includes(s.value)).map((s) => stageLabel(s.value))) : '',
    c.tags ? `tag ${either(c.tags)}` : '',
    PROMO_FILTERS.find((p) => p.value === c.promo)?.label ?? '',
    CHAT_FILTERS.find((p) => p.value === c.chat)?.label ?? '',
    c.channel ? channelName?.(c.channel) ?? 'one number' : '',
  ].filter(Boolean).join(', ') || 'Everyone';
}

/* ------------------------------ people from a list ------------------------ */

export const IMPORT_MAX = 20_000;
/** crm_import takes this many a call. */
export const IMPORT_CHUNK = 1000;

/** Rows of a CSV file, or of cells copied out of a spreadsheet. Comma, semicolon or tab. */
export function parseTable(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const first = t.split('\n').find((l) => l.trim()) ?? '';
  const count = (ch: string) => first.replace(/"[^"]*"/g, '').split(ch).length;
  const sep = ['\t', ';', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (t[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && !cell.trim()) {
      cell = '';
      quoted = true;
    } else if (ch === sep) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  rows.push(row);
  return rows.filter((r) => r.some(Boolean));
}

/** What a mobile number looks like after the country code, for the countries we meet most. */
const MOBILE: Record<string, RegExp> = {
  '60': /^1\d{8,9}$/, '65': /^[89]\d{7}$/, '62': /^8\d{8,11}$/, '66': /^[689]\d{8}$/, '84': /^[35789]\d{8}$/, '63': /^9\d{9}$/, '673': /^[278]\d{6}$/,
  '91': /^[6-9]\d{9}$/, '971': /^5\d{8}$/, '966': /^5\d{8}$/, '44': /^7\d{9}$/, '61': /^4\d{8}$/, '1': /^[2-9]\d{9}$/, '55': /^\d{10,11}$/, '852': /^[4-9]\d{7}$/, '86': /^1\d{10}$/,
};

/** The country code of a full number, when it is one we know. */
export const countryCode = (phone: string | null | undefined): string => {
  const d = (phone ?? '').replace(/\D/g, '');
  return Object.keys(MOBILE).sort((a, b) => b.length - a.length).find((cc) => d.startsWith(cc)) ?? '';
};

/**
 * The full number, digits only, or null when we cannot be sure whose it is.
 * A guess here could send someone's promotion to a stranger, so an unclear
 * number is left out and shown to the person instead.
 */
export function toPhone(raw: string, cc: string): string | null {
  const text = raw.trim();
  // 6.01235E+10: the spreadsheet already threw digits away.
  // Two numbers in one cell: we cannot know which one is right.
  if (/\d[.,]?\d*e\+?\d/i.test(text) || /[a-z]{2}|[/,;&|\n]/i.test(text)) return null;
  const plus = /^['\s(]*\+/.test(text);
  let d = text.replace(/\(0\)/g, '').replace(/\.0+$/, '').replace(/\D/g, '');
  if (!plus) {
    const own = MOBILE[cc];
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0')) {
      if (!cc) return null;
      d = cc + d.replace(/^0+/, '');
    } else if (cc && own?.test(d)) d = cc + d; // a spreadsheet dropped the 0
    else if (cc && d.startsWith(cc) && d.length >= cc.length + 7) {
      // already complete
    } else {
      const other = countryCode(d);
      if (!other || !MOBILE[other].test(d.slice(other.length))) return null;
    }
  }
  return /^[1-9]\d{7,14}$/.test(d) ? d : null;
}

export interface Columns {
  phone: number;
  /** -1: no names in the file. */
  name: number;
  /** The first row holds titles, not a person. */
  header: boolean;
}

const PHONE_WORDS = /phone|mobile|whats|number|\btel\b|telefon|nombor|handphone|\bhp\b|no\.? ?tel|contact no|โทร|điện thoại/i;
const NAME_WORDS = /name|nama|customer|contact|pelanggan|ชื่อ|tên/i;

/** The most likely columns; the person can change them. */
export function guessColumns(rows: string[][], cc: string): Columns {
  const width = Math.max(0, ...rows.slice(0, 50).map((r) => r.length));
  const head = rows[0] ?? [];
  const header = head.length > 0 && !head.some((c) => toPhone(c, cc || '1')) && rows.length > 1;
  const body = rows.slice(header ? 1 : 0, 50);
  const hits = Array.from({ length: width }, (_, i) => body.filter((r) => toPhone(r[i] ?? '', cc || '60')).length + (header && PHONE_WORDS.test(head[i] ?? '') ? 0.5 + body.length / 4 : 0));
  const phone = Math.max(0, hits.indexOf(Math.max(...hits, 0)));
  const named = header ? head.findIndex((c, i) => i !== phone && NAME_WORDS.test(c)) : -1;
  const words = Array.from({ length: width }, (_, i) => (i === phone ? -1 : body.filter((r) => /\p{L}{2}/u.test(r[i] ?? '') && !/@/.test(r[i] ?? '')).length));
  const best = Math.max(...words, 0);
  return { phone, name: named >= 0 ? named : best > 0 ? words.indexOf(best) : -1, header };
}

export interface ImportPerson {
  phone: string;
  name: string;
}

/** Who can be added, who came twice, and the numbers we could not read. */
export function readPeople(rows: string[][], cols: Columns, cc: string): { people: ImportPerson[]; twice: number; unclear: string[] } {
  const seen = new Map<string, ImportPerson>();
  const unclear: string[] = [];
  let twice = 0;
  for (const r of rows.slice(cols.header ? 1 : 0)) {
    const raw = r[cols.phone] ?? '';
    const name = cols.name >= 0 ? (r[cols.name] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const phone = toPhone(raw, cc);
    if (!phone) {
      unclear.push(raw || name || 'Empty row');
      continue;
    }
    const before = seen.get(phone);
    if (!before) seen.set(phone, { phone, name });
    else {
      twice++;
      if (!before.name) before.name = name;
    }
  }
  return { people: [...seen.values()], twice, unclear };
}
