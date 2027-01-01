/**
 * Automatic replies on WhatsApp (p372): what the owner set up, and which reply
 * a message gets. No network and no database here.
 *
 * The same file sits in apps/worker/src and apps/web/src/lib: the page tries
 * the replies out with exactly what the worker does. Change both together.
 */
import { matchesKeywords, normalizeMatchText, type MatchMode } from './autoReply';

export interface AutoFile {
  type: 'image' | 'video' | 'audio' | 'document';
  mime: string;
  name: string;
  size: number;
  path: string;
  media_id: string;
  state: 'ready';
}
/** go: the id of the reply it leads to. */
export interface AutoChoice { id: string; title: string; go: string }
export interface AutoReply {
  id: string;
  on: boolean;
  /** Empty: it only comes when someone presses a button. */
  words: string[];
  match: MatchMode;
  text: string;
  file: AutoFile | null;
  choices: AutoChoice[];
  /** What opens the list when there are more choices than buttons fit. */
  menu: string;
}
/** Monday first. Null: closed. An end before the start is after midnight. */
export type AutoHours = ([string, string] | null)[];
export interface AutoConfig {
  zone: string;
  hours: AutoHours;
  welcome: AutoReply;
  away: AutoReply;
  replies: AutoReply[];
  person: { words: string[]; text: string; label: string };
  /** Hours of silence after a person answered. */
  quiet: number;
  /** The most automatic replies in a month. */
  limit: number;
  /** Go on when Meta's free replies are used up. */
  paid: boolean;
}

export const PERSON = 'person';
/** Meta's limits. One button is always the way to a person. */
export const MAX_BUTTONS = 3;
export const MAX_CHOICES = 9;
export const TITLE_MAX = 20;
export const TEXT_MAX = 1024;
export const MAX_REPLIES = 50;
export const MAX_WORDS = 30;
/** Said again after this long without a word, as WhatsApp's own greeting does. */
export const WELCOME_AFTER_DAYS = 14;
export const AWAY_EVERY_HOURS = 12;
/** The whole message is one of these: no more automatic replies in this chat. */
export const STOP_WORDS = ['stop', 'stop.', 'stop!', 'berhenti', 'henti', 'parar', 'dừng', 'หยุด'];
export const STOP_TEXT = 'OK, no more automatic replies. A person will read your messages.';

const blank = (id: string, text = ''): AutoReply => ({ id, on: false, words: [], match: 'word', text, file: null, choices: [], menu: 'See options' });

export function newConfig(zone = 'UTC'): AutoConfig {
  const day: [string, string] = ['09:00', '18:00'];
  return {
    zone,
    hours: [day, day, day, day, day, null, null],
    welcome: { ...blank('welcome', 'Hi {{name}}, thanks for your message! How can we help?'), on: true },
    away: { ...blank('away', 'Thanks for your message! We are closed right now and will answer when we open again.'), on: false },
    replies: [],
    person: { words: ['agent', 'human', 'talk to a person'], text: 'OK, a person will answer you here soon.', label: 'Talk to a person' },
    quiet: 12,
    limit: 1000,
    paid: false,
  };
}

/* ------------------------------ reading it safely ------------------------- */

const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const cut = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.replaceAll('\0', '')].slice(0, max).join('').trim() : '');
const num = (v: unknown, low: number, high: number, other: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(high, Math.max(low, Math.round(v))) : other;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const same = (s: string): string => normalizeMatchText(s);

function words(v: unknown): string[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : []).map((w) => cut(w, 60)).filter((w) => {
    const k = same(w);
    return !!k && !seen.has(k) && !!seen.add(k);
  }).slice(0, MAX_WORDS);
}

function file(v: unknown): AutoFile | null {
  const f = obj(v);
  if (!['image', 'video', 'audio', 'document'].includes(f.type) || !cut(f.path, 400) || !cut(f.mime, 100)) return null;
  return { type: f.type, mime: cut(f.mime, 100), name: cut(f.name, 150) || 'file', size: num(f.size, 0, 1e9, 0), path: cut(f.path, 400), media_id: cut(f.media_id, 60), state: 'ready' };
}

function reply(v: unknown, id: string, other: AutoReply): AutoReply {
  const r = obj(v);
  const seen = new Set<string>();
  return {
    id,
    on: typeof r.on === 'boolean' ? r.on : other.on,
    words: words(r.words),
    match: r.match === 'contains' || r.match === 'exact' ? r.match : 'word',
    text: typeof r.text === 'string' ? cut(r.text, TEXT_MAX) : other.text,
    file: file(r.file),
    choices: (Array.isArray(r.choices) ? r.choices : []).map((c) => {
      const o = obj(c);
      return { id: cut(o.id, 40), title: cut(o.title, TITLE_MAX), go: cut(o.go, 40) };
    }).filter((c) => {
      const k = same(c.title);
      return !!c.id && !!k && !!c.go && !seen.has(k) && !!seen.add(k);
    }).slice(0, MAX_CHOICES),
    menu: cut(r.menu, TITLE_MAX) || 'See options',
  };
}

/** Whatever was stored, as something that is safe to use. Every flow keeps a way to a person. */
export function readConfig(v: unknown, zone = 'UTC'): AutoConfig {
  const d = newConfig(zone);
  const c = obj(v);
  const seen = new Set(['welcome', 'away', PERSON]);
  const p = obj(c.person);
  const people = words(p.words);
  return {
    zone: goodZone(c.zone) ? c.zone : goodZone(zone) ? zone : 'UTC',
    hours: Array.isArray(c.hours) && c.hours.length === 7
      ? c.hours.map((h: unknown) => (Array.isArray(h) && TIME.test(String(h[0])) && TIME.test(String(h[1])) ? [String(h[0]), String(h[1])] as [string, string] : null))
      : d.hours,
    welcome: reply(c.welcome, 'welcome', d.welcome),
    away: reply(c.away, 'away', d.away),
    replies: (Array.isArray(c.replies) ? c.replies : []).map((r) => reply(r, cut(obj(r).id, 40), blank(''))).filter((r) => !!r.id && !seen.has(r.id) && !!seen.add(r.id)).slice(0, MAX_REPLIES),
    person: { words: people.length ? people : d.person.words, text: cut(p.text, TEXT_MAX) || d.person.text, label: cut(p.label, TITLE_MAX) || d.person.label },
    quiet: num(c.quiet, 1, 8760, d.quiet),
    limit: num(c.limit, 0, 999_999, d.limit),
    paid: c.paid === true,
  };
}

export function goodZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------- opening hours --------------------------- */

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function isOpen(cfg: Pick<AutoConfig, 'zone' | 'hours'>, now: Date): boolean {
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: cfg.zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const day = DAYS.indexOf(part('weekday'));
  const time = `${part('hour')}:${part('minute')}`;
  const today = cfg.hours[day];
  const before = cfg.hours[(day + 6) % 7];
  if (today) {
    const [from, to] = today;
    if (from === to || (from < to ? time >= from && time < to : time >= from)) return true;
  }
  // Yesterday's opening that goes past midnight.
  return !!before && before[0] > before[1] && time < before[1];
}

/* ------------------------------ which reply it is ------------------------- */

export interface Said {
  text: string;
  /** The button or list row they pressed, as `pressId` made it. */
  press?: string | null;
  /** Nothing was said in this chat for WELCOME_AFTER_DAYS. */
  isNew: boolean;
  /** The away message went out less than AWAY_EVERY_HOURS ago. */
  awaySent: boolean;
  now: Date;
}
export type Picked = { do: 'reply'; reply: AutoReply } | { do: 'person' } | { do: 'stop' } | { do: 'nothing' };

export const pressId = (replyId: string, choiceId: string): string => `a:${replyId}:${choiceId}`;

const everyReply = (cfg: AutoConfig): AutoReply[] => [cfg.welcome, cfg.away, ...cfg.replies];
const usable = (r: AutoReply | undefined): r is AutoReply => !!r?.on && (!!r.text || !!r.file);

export function pickReply(cfg: AutoConfig, said: Said): Picked {
  const go = (to: string | undefined): Picked | null => {
    if (to === PERSON) return { do: 'person' };
    const r = cfg.replies.find((x) => x.id === to);
    return usable(r) ? { do: 'reply', reply: r } : null;
  };
  const text = same(said.text);
  // "Stop promotions" under a template (p375): that is all they want.
  if (said.press === 'promo_stop') return { do: 'nothing' };
  if (said.press) {
    const [, from, id] = said.press.split(':');
    const hit = go(id === PERSON ? PERSON : everyReply(cfg).find((r) => r.id === from)?.choices.find((c) => c.id === id)?.go);
    if (hit) return hit;
  } else if (STOP_WORDS.includes(text)) return { do: 'stop' };

  if (matchesKeywords(said.text, cfg.person.words) || text === same(cfg.person.label)) return { do: 'person' };
  const word = cfg.replies.find((r) => usable(r) && matchesKeywords(said.text, r.words, r.match));
  if (word) return { do: 'reply', reply: word };
  // They typed what is on a button instead of pressing it.
  const typed = text ? everyReply(cfg).filter((r) => r.on).flatMap((r) => r.choices).find((c) => same(c.title) === text) : undefined;
  const hit = go(typed?.go);
  if (hit) return hit;

  if (usable(cfg.away) && !isOpen(cfg, said.now)) return said.awaySent ? { do: 'nothing' } : { do: 'reply', reply: cfg.away };
  if (usable(cfg.welcome) && said.isNew) return { do: 'reply', reply: cfg.welcome };
  return { do: 'nothing' };
}

/* ------------------------------- what goes out ---------------------------- */

/** {{name}} is their first name; without one the words still read well. {{name|friend}} says "friend" then. */
export function fillText(text: string, name: string | null | undefined): string {
  const n = (name ?? '').trim();
  const first = !n || n === 'WhatsApp user' || /^[+@\d]/.test(n) ? '' : n.split(/\s+/)[0];
  if (first) return text.replace(/\{\{\s*name\s*(?:\|[^{}]*)?\}\}/gi, () => first).trim();
  return text.replace(/\{\{\s*name\s*\|\s*([^{}\s][^{}]*?)\s*\}\}/gi, (_, other: string) => other).replace(/[ \t]*\{\{\s*name\s*\}\}/gi, '').trim();
}

/** The choices as the customer sees them; a person is always the last one. */
export function choicesOf(cfg: AutoConfig, r: AutoReply): { id: string; title: string }[] {
  const ok = r.choices.filter((c) => same(c.title) !== same(cfg.person.label) && (c.go === PERSON || usable(cfg.replies.find((x) => x.id === c.go))));
  if (!ok.length || !r.text) return [];
  return [...ok.map((c) => ({ id: pressId(r.id, c.id), title: c.title })), { id: pressId(r.id, PERSON), title: cfg.person.label }];
}

/** One message in Meta's words. `media` is the file's id at Meta. */
export function metaMessage(text: string, choices: { id: string; title: string }[], menu: string, f?: { type: AutoFile['type']; name: string } | null, media?: string): Record<string, unknown> {
  const doc = f && media ? { id: media, ...(f.type === 'document' ? { filename: f.name } : {}) } : null;
  if (choices.length > MAX_BUTTONS) {
    // A list takes no file.
    return {
      type: 'interactive',
      interactive: { type: 'list', body: { text }, action: { button: menu, sections: [{ title: menu, rows: choices }] } },
    };
  }
  if (choices.length) {
    return {
      type: 'interactive',
      interactive: {
        type: 'button',
        ...(doc && f && f.type !== 'audio' ? { header: { type: f.type, [f.type]: doc } } : {}),
        body: { text },
        action: { buttons: choices.map((c) => ({ type: 'reply', reply: c })) },
      },
    };
  }
  if (doc && f) return { type: f.type, [f.type]: { ...doc, ...(text && f.type !== 'audio' ? { caption: text } : {}) } };
  return { type: 'text', text: { body: text } };
}

/** A file only goes where Meta takes one. */
export const fileFits = (f: AutoFile, choices: number): boolean => choices === 0 || (choices <= MAX_BUTTONS && f.type !== 'audio');

/* ------------------------------ before saving ----------------------------- */

/** What is wrong with these settings, or null. `at`: the reply it is about. */
export function configProblem(cfg: AutoConfig): { at: string; text: string } | null {
  for (const r of everyReply(cfg)) {
    const say = (text: string) => ({ at: r.id, text });
    if (!r.on) continue;
    if (!r.text.trim() && !r.file) return say('Write a message or add a file.');
    if (r.choices.length) {
      if (!r.text.trim()) return say('Buttons need a message above them.');
      const titles = r.choices.map((c) => same(c.title));
      if (titles.some((t) => !t)) return say('Every button needs a name.');
      if (new Set([...titles, same(cfg.person.label)]).size !== titles.length + 1) return say('Two buttons have the same name.');
      // An answer without words is told at the answer itself.
      for (const c of r.choices.filter((x) => x.go !== PERSON)) {
        const to = cfg.replies.find((x) => x.id === c.go);
        if (!to) return say(`Pick what "${c.title}" answers.`);
        if (!to.on) return say(`The answer to "${c.title}" is switched off. Switch it on or pick another one.`);
      }
      if (r.file && r.choices.length + 1 > MAX_BUTTONS) return say(`WhatsApp takes a file with up to ${MAX_BUTTONS - 1} buttons of your own. Remove the file or some buttons.`);
      if (r.file?.type === 'audio') return say('WhatsApp takes no buttons with audio.');
    }
  }
  if (cfg.away.on && cfg.hours.every((h) => h && h[0] === h[1])) return { at: 'away', text: 'You are always open, so the away message never goes out. Set your opening hours.' };
  return null;
}
