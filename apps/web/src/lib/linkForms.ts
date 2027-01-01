/**
 * Form blocks on link pages (p208): the questions a creator asks and the
 * answers a visitor sends. Pure, so the editor, the page, the submit route
 * and the tests all read the same rules.
 *
 *   data.fields   the questions, in order (FormField)
 *   data.submit   the button's words
 *   data.thanks   what visitors see after sending
 *   data.limit / opens / closes   when it stops taking answers (FormGate, p308)
 *   block.title / subtitle / media_id   the form's heading, intro and cover picture
 *   field.help / field.media            a question's description and its picture or clip
 *
 * Each question keeps a short id of its own, so answers stay matched to it
 * when the creator renames or reorders questions after people have replied.
 */

export const FORM_FIELD_TYPES = [
  { value: 'short', label: 'Short answer', hint: 'One line of text' },
  { value: 'long', label: 'Paragraph', hint: 'A longer answer' },
  { value: 'email', label: 'Email', hint: 'Checked to look like an email' },
  { value: 'phone', label: 'Phone', hint: 'A phone number' },
  { value: 'number', label: 'Number', hint: 'Digits only' },
  { value: 'date', label: 'Date', hint: 'A date picker' },
  { value: 'single', label: 'Single choice', hint: 'Pick one option' },
  { value: 'multi', label: 'Multiple choice', hint: 'Tick any number of options' },
  { value: 'dropdown', label: 'Dropdown', hint: 'Pick one from a list' },
  { value: 'file', label: 'File upload', hint: 'A photo, video or document' },
  { value: 'consent', label: 'Promotions box', hint: 'People tick it to get your offers' },
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number]['value'];

export interface FormField {
  /** Short and stable: answers are keyed by it. */
  id: string;
  type: FormFieldType;
  label: string;
  required?: true;
  /** single, multi, dropdown */
  options?: string[];
  /** Text types: the grey hint inside the box. */
  placeholder?: string;
  /** More words under the question, like a Google Forms description. */
  help?: string;
  /** A picture or a short clip shown with the question (a media_assets id of the page's workspace). */
  media?: FormFieldMedia;
}

export interface FormFieldMedia {
  id: string;
  kind: 'image' | 'video';
}

/** A file a visitor attached (the object key stays on the server side of the answer). */
export interface FormFileAnswer {
  key: string;
  name: string;
  size: number;
}
export type FormAnswerValue = string | string[] | FormFileAnswer;

/** One saved answer: the question as it read when it was answered, and the value. */
export interface FormAnswer {
  id: string;
  label: string;
  type: FormFieldType;
  value: FormAnswerValue;
}

/** What the promotions box says until the creator writes their own words (p380). */
export const FORM_CONSENT_LABEL = 'Yes, send me offers and news on WhatsApp or email';
/** What a ticked box is saved as. Not ticked saves nothing: they were asked and did not agree. */
export const FORM_CONSENT_YES = 'Yes';

export const FORM_FIELDS_MAX = 20;
export const FORM_OPTIONS_MAX = 20;
export const FORM_LABEL_MAX = 200;
export const FORM_OPTION_MAX = 100;
export const FORM_PLACEHOLDER_MAX = 100;
/** A question's description. */
export const FORM_HELP_MAX = 1000;
export const FORM_SUBMIT_MAX = 30;
export const FORM_THANKS_MAX = 300;
/** What a text answer may hold. */
export const FORM_SHORT_MAX = 300;
export const FORM_LONG_MAX = 5000;
/** A visitor's upload, at most. */
export const FORM_FILE_MAX = 10 * 1024 * 1024;
/** File questions per form (each one upload). */
export const FORM_FILE_FIELDS_MAX = 3;

export const isChoice = (t: FormFieldType) => t === 'single' || t === 'multi' || t === 'dropdown';
const TYPES = new Set<string>(FORM_FIELD_TYPES.map((t) => t.value));
const ID = /^[a-z0-9]{4,12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A question's picture or clip, or undefined when it isn't well formed. */
export function cleanFieldMedia(raw: unknown): FormFieldMedia | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !UUID.test(r.id)) return undefined;
  return { id: r.id.toLowerCase(), kind: r.kind === 'video' ? 'video' : 'image' };
}

/** Every picture and clip the questions show, for signing their addresses. */
export function fieldMediaIds(fields: unknown): { images: string[]; videos: string[] } {
  const images: string[] = [];
  const videos: string[] = [];
  for (const f of Array.isArray(fields) ? fields : []) {
    const m = cleanFieldMedia((f as { media?: unknown } | null)?.media);
    if (m) (m.kind === 'video' ? videos : images).push(m.id);
  }
  return { images, videos };
}
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A fresh question id. */
export function newFieldId(): string {
  return Math.random().toString(36).slice(2, 10).padEnd(6, '0');
}

/** A new question of a type, ready to fill in. */
export function newField(type: FormFieldType = 'short'): FormField {
  return { id: newFieldId(), type, label: type === 'consent' ? FORM_CONSENT_LABEL : '', ...(isChoice(type) ? { options: ['', ''] } : {}) };
}

/** What a new, empty form block starts with: name and email, the two most forms ask. */
export function emptyForm(): { fields: FormField[] } {
  return {
    fields: [
      { id: newFieldId(), type: 'short', label: 'Name', required: true },
      { id: newFieldId(), type: 'email', label: 'Email', required: true },
    ],
  };
}

/**
 * Keep only well-formed questions: a known type, a label, and for choices at
 * least two distinct options. Ids are kept when valid and unique, else made.
 * The number of file questions is capped.
 */
export function cleanFields(raw: unknown): FormField[] {
  const seen = new Set<string>();
  let files = 0;
  let boxes = 0;
  const out: FormField[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const type = typeof r.type === 'string' && TYPES.has(r.type) ? (r.type as FormFieldType) : null;
    const label = str(r.label, FORM_LABEL_MAX);
    if (!type || !label) continue;
    if (type === 'file' && ++files > FORM_FILE_FIELDS_MAX) continue;
    if (type === 'consent' && ++boxes > 1) continue;
    let id = typeof r.id === 'string' && ID.test(r.id) ? r.id : '';
    while (!id || seen.has(id)) id = newFieldId();
    seen.add(id);
    const f: FormField = { id, type, label };
    // Agreeing to promotions is a free choice, so that box can't be required.
    if (r.required === true && type !== 'consent') f.required = true;
    const help = typeof r.help === 'string' ? r.help.replace(/\r\n?/g, '\n').trim().slice(0, FORM_HELP_MAX) : '';
    if (help) f.help = help;
    const media = cleanFieldMedia(r.media);
    if (media) f.media = media;
    if (isChoice(type)) {
      const opts = [...new Set((Array.isArray(r.options) ? r.options : []).map((o) => str(o, FORM_OPTION_MAX)).filter(Boolean))].slice(0, FORM_OPTIONS_MAX);
      if (opts.length < 2) continue;
      f.options = opts;
    } else if (type !== 'file' && type !== 'date' && type !== 'consent') {
      const ph = str(r.placeholder, FORM_PLACEHOLDER_MAX);
      if (ph) f.placeholder = ph;
    }
    out.push(f);
    if (out.length >= FORM_FIELDS_MAX) break;
  }
  return out;
}

/** Why a draft's questions can't be saved (blank labels, too few options), or null. */
export function fieldsProblem(raw: unknown): string | null {
  const list = Array.isArray(raw) ? (raw as Partial<FormField>[]) : [];
  if (!list.length) return 'Add at least one question.';
  for (const [i, f] of list.entries()) {
    if (!str(f?.label, FORM_LABEL_MAX)) return `Question ${i + 1} needs its question text.`;
    if (f?.type && isChoice(f.type)) {
      const opts = new Set((f.options ?? []).map((o) => str(o, FORM_OPTION_MAX)).filter(Boolean));
      if (opts.size < 2) return `Question ${i + 1} needs at least two different options.`;
    }
  }
  if (list.filter((f) => f?.type === 'consent').length > 1) return 'A form can have one promotions box.';
  if (list.filter((f) => f?.type === 'file').length > FORM_FILE_FIELDS_MAX) return `A form can ask for up to ${FORM_FILE_FIELDS_MAX} files.`;
  return null;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const PHONE = /^\+?[\d\s().-]{6,24}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Check one answer against its question: the cleaned value, an error to show
 * under the question, or null value for a skipped optional question.
 * File answers are checked on the server (the upload must exist), so here a
 * file value only needs its shape.
 */
export function checkAnswer(f: FormField, raw: unknown): { value: FormAnswerValue | null } | { error: string } {
  const need = () => (f.required ? { error: 'Please answer this.' } : { value: null });
  switch (f.type) {
    case 'consent':
      return { value: raw === FORM_CONSENT_YES ? FORM_CONSENT_YES : null };
    case 'multi': {
      const picked = (Array.isArray(raw) ? raw : []).filter((v): v is string => typeof v === 'string' && !!f.options?.includes(v));
      const unique = [...new Set(picked)];
      return unique.length ? { value: unique } : need();
    }
    case 'single':
    case 'dropdown': {
      const v = typeof raw === 'string' ? raw : '';
      if (!v) return need();
      return f.options?.includes(v) ? { value: v } : { error: 'Pick one of the options.' };
    }
    case 'file': {
      const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      if (!o || typeof o.key !== 'string' || !o.key) return need();
      const size = Number(o.size);
      if (!Number.isFinite(size) || size <= 0 || size > FORM_FILE_MAX) return { error: 'That file is too big (up to 10 MB).' };
      return { value: { key: o.key.slice(0, 500), name: str(o.name, 200) || 'File', size: Math.floor(size) } };
    }
    default: {
      const max = f.type === 'long' ? FORM_LONG_MAX : FORM_SHORT_MAX;
      const v = typeof raw === 'string' ? raw.trim().slice(0, max) : typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '';
      if (!v) return need();
      if (f.type === 'email' && !EMAIL.test(v)) return { error: 'Enter an email like name@example.com.' };
      if (f.type === 'phone' && !(PHONE.test(v) && (v.match(/\d/g)?.length ?? 0) >= 6)) return { error: 'Enter a phone number.' };
      if (f.type === 'number' && !Number.isFinite(Number(v.replace(/,/g, '')))) return { error: 'Enter a number.' };
      if (f.type === 'date' && !(DATE.test(v) && Number.isFinite(Date.parse(v)))) return { error: 'Pick a date.' };
      return { value: v };
    }
  }
}

/**
 * Check a whole submission. Answers come keyed by question id; unknown keys
 * are ignored. Returns the answers to save (in the form's order, skipped
 * optional questions left out) or the errors by question id.
 */
export function checkSubmission(fields: FormField[], raw: unknown): { answers: FormAnswer[] } | { errors: Record<string, string> } {
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const answers: FormAnswer[] = [];
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const r = checkAnswer(f, given[f.id]);
    if ('error' in r) errors[f.id] = r.error;
    else if (r.value !== null) answers.push({ id: f.id, label: f.label, type: f.type, value: r.value });
  }
  return Object.keys(errors).length ? { errors } : { answers };
}

/* ------------------------- response limit and timing ------------------------- */

/**
 * A form can stop taking answers on its own (p308):
 *
 *   data.limit    the most responses it takes in all (1 to FORM_LIMIT_MAX)
 *   data.opens    when it starts taking answers (ISO time)
 *   data.closes   when it stops (ISO time)
 *
 * All three are optional. The submit route checks them again inside the
 * database (link_form_respond), so parallel sends can't pass the limit.
 */
export const FORM_LIMIT_MAX = 100000;

export interface FormGate {
  limit?: number;
  opens?: string;
  closes?: string;
}

/** Where a form stands: taking answers, not open yet, past its close time, or full. */
export type FormStatus =
  | { state: 'open'; closes?: string }
  | { state: 'soon'; opens: string }
  | { state: 'closed'; closes: string }
  | { state: 'full' };

const isoOf = (v: unknown): string | undefined => {
  const t = typeof v === 'string' && v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};

/** The limit and times a block's data holds, cleaned (anything malformed is dropped). */
export function cleanFormGate(d: unknown): FormGate {
  const r = d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  const out: FormGate = {};
  const n = typeof r.limit === 'string' ? Number(r.limit.trim()) : r.limit;
  if (typeof n === 'number' && Number.isFinite(n) && n >= 1) out.limit = Math.min(FORM_LIMIT_MAX, Math.floor(n));
  const opens = isoOf(r.opens);
  const closes = isoOf(r.closes);
  if (opens) out.opens = opens;
  if (closes) out.closes = closes;
  return out;
}

/**
 * The form's send button: a colour, a text colour and a shape of its own.
 * Unset = the look it always had: the page accent with its ink, and the
 * page's button corners.
 *
 *   data.btnColor   #RRGGBB fill
 *   data.btnText    #RRGGBB words (unset with a fill = black or white, whichever reads)
 *   data.btnShape   'square' | 'rounded' | 'pill'
 */
export const FORM_BUTTON_SHAPES = [
  { value: 'square', label: 'Square' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'pill', label: 'Pill' },
] as const;
export type FormButtonShape = (typeof FORM_BUTTON_SHAPES)[number]['value'];
/** Corners in px, the same as the page's own button shapes. */
export const FORM_BUTTON_RADIUS: Record<FormButtonShape, number> = { square: 0, rounded: 14, pill: 999 };

export interface FormButton {
  btnColor?: string;
  btnText?: string;
  btnShape?: FormButtonShape;
}

const HEX6 = /^#[0-9a-f]{6}$/i;

/** The button settings a block's data holds, cleaned (anything malformed is dropped). */
export function cleanFormButton(d: unknown): FormButton {
  const r = d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  const out: FormButton = {};
  if (typeof r.btnColor === 'string' && HEX6.test(r.btnColor)) out.btnColor = r.btnColor.toUpperCase();
  if (typeof r.btnText === 'string' && HEX6.test(r.btnText)) out.btnText = r.btnText.toUpperCase();
  const shape = FORM_BUTTON_SHAPES.find((s) => s.value === r.btnShape);
  if (shape) out.btnShape = shape.value;
  return out;
}

/** Black or white, whichever reads better on a #RRGGBB colour. */
export function inkOnColor(hex: string): '#111111' | '#FFFFFF' {
  const ch = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0556 ? '#FFFFFF' : '#111111';
}

/**
 * How the send button looks: null = the page's default for that part
 * (`bg` the accent, `fg` its ink, `radius` the page's button corners).
 */
export function formButtonLook(d: unknown): { bg: string | null; fg: string | null; radius: number | null } {
  const b = cleanFormButton(d);
  return {
    bg: b.btnColor ?? null,
    fg: b.btnText ?? (b.btnColor ? inkOnColor(b.btnColor) : null),
    radius: b.btnShape ? FORM_BUTTON_RADIUS[b.btnShape] : null,
  };
}

/** Why a form's limit or times can't be saved, or null. */
export function gateProblem(d: unknown): string | null {
  const r = d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  const raw = typeof r.limit === 'string' ? r.limit.trim() : r.limit;
  if (raw !== undefined && raw !== null && raw !== '') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > FORM_LIMIT_MAX) return `The response limit must be a whole number from 1 to ${FORM_LIMIT_MAX}.`;
  }
  const g = cleanFormGate(d);
  if (g.opens && g.closes && Date.parse(g.closes) <= Date.parse(g.opens)) return 'The form must close after it opens.';
  return null;
}

/**
 * Where a form stands now. `count` is how many responses it has, or null
 * when it isn't known (the page's own render): then only the times decide.
 */
export function formStatus(gate: FormGate, count: number | null, now = Date.now()): FormStatus {
  if (gate.opens && now < Date.parse(gate.opens)) return { state: 'soon', opens: gate.opens };
  if (gate.closes && now >= Date.parse(gate.closes)) return { state: 'closed', closes: gate.closes };
  if (gate.limit && count !== null && count >= gate.limit) return { state: 'full' };
  return gate.closes ? { state: 'open', closes: gate.closes } : { state: 'open' };
}

/** "12 / 50 responses", or "12 responses" with no limit. */
export function responsesCount(count: number, limit?: number): string {
  const noun = (limit ?? count) === 1 ? 'response' : 'responses';
  return limit ? `${count} / ${limit} ${noun}` : `${count} ${noun}`;
}

/** How long until a time, in words: "2 days 3 h", "5 h 10 min", "4 min". Null once it has passed. */
export function timeLeft(iso: string, now = Date.now()): string | null {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const min = Math.ceil(ms / 60000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d) return h ? `${d} ${d === 1 ? 'day' : 'days'} ${h} h` : `${d} ${d === 1 ? 'day' : 'days'}`;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

/** An answer as one line of text (the responses list, CSV). Files show their name. */
export function answerText(v: FormAnswerValue | undefined | null): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return v.name;
  return v;
}

/** One CSV cell, quoted when it needs to be; a leading = + - @ is defused for spreadsheets. */
function cell(s: string): string {
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Responses as CSV: a column per question (the form's current questions
 * first, then any that were removed since), plus when it was sent.
 */
export function responsesCsv(fields: Pick<FormField, 'id' | 'label'>[], rows: ResponseRow[]): string {
  return responsesTable(fields, rows).map((l) => l.map(cell).join(',')).join('\r\n');
}

/** A response as the exports read it. */
export interface ResponseRow {
  created_at: string;
  country?: string | null;
  answers: FormAnswer[];
}

/**
 * The export grid: Sent, a column per question (current questions first,
 * then removed ones), and Country when any response has one.
 */
export function responsesTable(fields: Pick<FormField, 'id' | 'label'>[], rows: ResponseRow[]): string[][] {
  const cols: { id: string; label: string }[] = fields.map((f) => ({ id: f.id, label: f.label }));
  for (const r of rows) for (const a of r.answers) if (!cols.some((c) => c.id === a.id)) cols.push({ id: a.id, label: a.label });
  const country = rows.some((r) => !!r.country);
  const head = ['Sent', ...cols.map((c) => c.label), ...(country ? ['Country'] : [])];
  const lines = rows.map((r) => [
    r.created_at,
    ...cols.map((c) => answerText(r.answers.find((a) => a.id === c.id)?.value)),
    ...(country ? [r.country ?? ''] : []),
  ]);
  return [head, ...lines];
}

/* ------------------------------ Excel (.xlsx) ------------------------------ */

const XML_BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const xml = (s: string) => s.replace(XML_BAD, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A1-style column letters: 0 → A, 26 → AA. */
function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

let CRC_TABLE: Uint32Array | null = null;
function crc32(b: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of uncompressed files: all an .xlsx needs, with no library. */
function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(12, 0x21, true); // 1 Jan 1980
    lv.setUint32(14, crc, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const dir = new Uint8Array(46 + name.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(14, 0x21, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, f.data.length, true);
    dv.setUint32(24, f.data.length, true);
    dv.setUint16(28, name.length, true);
    dv.setUint32(42, offset, true);
    dir.set(name, 46);
    parts.push(local, f.data);
    central.push(dir);
    offset += local.length + f.data.length;
  }
  const dirSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const p of [...parts, ...central, end]) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Responses as an Excel workbook (.xlsx): the same grid as the CSV, with a
 * bold, frozen header row and Sent as a real date in the viewer's own time
 * (`tzOffsetMinutes` is Date#getTimezoneOffset()).
 */
export function responsesXlsx(fields: Pick<FormField, 'id' | 'label'>[], rows: ResponseRow[], tzOffsetMinutes = 0): Uint8Array {
  const table = responsesTable(fields, rows);
  const widths = table[0].map((_, c) => Math.min(60, Math.max(10, ...table.map((r) => (r[c] ?? '').length + 2))));
  const sheetRows = table.map((row, r) => {
    const cells = row.map((v, c) => {
      const ref = `${colName(c)}${r + 1}`;
      if (r > 0 && c === 0) {
        const t = Date.parse(v);
        if (Number.isFinite(t)) return `<c r="${ref}" s="2"><v>${(t - tzOffsetMinutes * 60000) / 86400000 + 25569}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(v.slice(0, 32767))}</t></is></c>`;
    });
    return `<row r="${r + 1}">${cells.join('')}</row>`;
  });
  const sheet =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${sheetRows.join('')}</sheetData></worksheet>`;
  const enc = new TextEncoder();
  const file = (name: string, s: string) => ({ name, data: enc.encode(s) });
  return zipStored([
    file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Responses" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>'),
    file('xl/worksheets/sheet1.xml', sheet),
  ]);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Bytes as base64 (the app writes the .xlsx through a base64 string). */
export function bytesToBase64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
  }
  return out;
}

/** A safe file name stem from a form's title. */
export function exportName(title: string | null | undefined): string {
  return (title || 'form').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'form';
}
