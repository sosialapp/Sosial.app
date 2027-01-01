/**
 * WhatsApp campaigns (p376) as the pages see them: one template to many people,
 * who can get it, what it costs, and how it went. The rules live in the
 * database; here are the shapes and the words.
 */
import type { CrmGroup, Rules } from '@/lib/leads';
import type { Template, TemplatePrices, Tone } from '@/lib/templates';
import { fillText } from '@/lib/whatsappRules';
import { fieldsOf, isStopLabel, viewOf, type TemplateField } from '@/lib/whatsappTemplates';

export type CampaignStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'done' | 'cancelled';
/** Why nothing goes out this minute, though the campaign is on. */
export type Waits = 'limit' | 'hours' | 'pace' | 'look' | 'busy' | 'first' | 'follow';
/** Who a follow-up (p377) is for. Nobody who answered, bought or said stop gets one. */
export type FollowWho = 'noreply' | 'unread';

export interface CampaignNumbers {
  waiting: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  pressed: number;
  stopped: number;
  failed: number;
  skipped: number;
}
export interface Campaign {
  id: string;
  name: string;
  status: CampaignStatus;
  why: string | null;
  waits: Waits | null;
  audience: Rules;
  restDays: number;
  templateId: string | null;
  values: Record<string, string>;
  startAt: string | null;
  perHour: number | null;
  fromHour: number;
  toHour: number;
  people: number | null;
  cost: number | null;
  currency: string | null;
  nextAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  numbers: CampaignNumbers;
  /** A campaign of its own: what follows it, by day. */
  followUps?: Campaign[];
  /** A follow-up: what it follows, who it is for and how many days after their first message. */
  parentId?: string;
  parentName?: string;
  who?: FollowWho;
  days?: number;
}
export interface CampaignsData {
  id: string;
  name: string | null;
  phone: string | null;
  status: string;
  canManage: boolean;
  zone: string;
  /** Null: Meta did not say yet. */
  card: boolean | null;
  /** People this business may write to first in 24 hours. Null: no limit. */
  limit: number | null;
  used: number;
  prices: TemplatePrices;
  /** Templates Meta is still checking. */
  waiting: number;
  templates: Template[];
  groups: CrmGroup[];
  campaigns: Campaign[];
}
export type OutWhy = 'stopped' | 'us' | 'ask' | 'rest' | 'replied' | 'read' | 'settled';
/** Who gets it and what it costs, as whatsapp_campaign_check says. */
export interface CampaignLook {
  category: string;
  people: number;
  found: number;
  out: Partial<Record<OutWhy, number>>;
  cost: number;
  currency: string;
  markets: { market: string; people: number; each: number; cost: number }[];
  limit: number | null;
  left: number | null;
  problem: string | null;
  /** Each follow-up that starts with it: its people and cost are the most it can be. */
  followUps?: (CampaignLook & { id: string })[];
}
export interface CampaignResult extends Campaign {
  channelId: string;
  number: string | null;
  zone: string;
  canManage: boolean;
  test: boolean;
  /** Approved ones, for a follow-up. */
  templates: Template[];
  template: Pick<Template, 'name' | 'language' | 'category' | 'format' | 'components' | 'file'> | null;
  out: Partial<Record<OutWhy, number>>;
  limit: number | null;
  by: string | null;
  spent: { cost: number; currency: string; messages: number } | null;
  reasons: { status: 'failed' | 'skipped'; code: number | null; reason: string | null; people: number }[];
  won: { deals: number; value: number; currency: string | null };
}
export interface CampaignPerson {
  id: string;
  name: string | null;
  phone: string | null;
  status: 'waiting' | 'sending' | 'sent' | 'failed' | 'skipped';
  reason: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  repliedAt: string | null;
  pressed: boolean;
  stoppedAt: string | null;
  conversationId: string | null;
  cardId: string | null;
}
/** What the form keeps; saved as whatsapp_campaign_save reads it. */
export interface CampaignForm {
  name: string;
  audience: Rules;
  restDays: number;
  templateId: string | null;
  values: Record<string, string>;
  startAt: string | null;
  perHour: number | null;
  fromHour: number;
  toHour: number;
  followUps: FollowForm[];
}
export interface FollowForm {
  /** Stays the same while the page is open, saved or not. */
  key: string;
  id: string | null;
  who: FollowWho;
  days: number;
  templateId: string | null;
  values: Record<string, string>;
}

export const MAX_FOLLOW = 3;
export const FOLLOW_WHO: { value: FollowWho; label: string; past: string }[] = [
  { value: 'noreply', label: 'did not reply', past: 'No reply' },
  { value: 'unread', label: 'did not open it', past: 'Not opened' },
];
export const dayWords = (d: number): string => (d === 1 ? '1 day' : `${d} days`);
/** "No reply after 3 days". */
export const followText = (f: Pick<Campaign, 'who' | 'days'>): string => `${FOLLOW_WHO.find((w) => w.value === f.who)?.past ?? 'No reply'} after ${dayWords(f.days ?? 1)}`;
/** The next one: two days after the last, on a day that is still free. */
export function newFollow(taken: number[]): FollowForm {
  let days = Math.min(30, Math.max(0, ...taken) + 2);
  while (days > 1 && taken.includes(days)) days--;
  return { key: Math.random().toString(36).slice(2, 10), id: null, who: 'noreply', days, templateId: null, values: {} };
}
export const followOf = (c: Campaign): FollowForm => ({ key: c.id.slice(0, 8), id: c.id, who: c.who ?? 'noreply', days: c.days ?? 2, templateId: c.templateId, values: c.values ?? {} });
export const followDraft = (f: FollowForm): Record<string, unknown> => ({ who: f.who, days: f.days, template_id: f.templateId, values: f.values });

export const emptyForm = (): CampaignForm => ({ name: '', audience: {}, restDays: 1, templateId: null, values: {}, startAt: null, perHour: null, fromHour: 9, toHour: 21, followUps: [] });
export const formOf = (c: Campaign): CampaignForm => ({
  name: c.name, audience: c.audience ?? {}, restDays: c.restDays, templateId: c.templateId, values: c.values ?? {},
  startAt: c.startAt, perHour: c.perHour, fromHour: c.fromHour, toHour: c.toHour,
  followUps: (c.followUps ?? []).filter((f) => f.status === 'draft').map(followOf),
});
export const toDraft = (f: CampaignForm): Record<string, unknown> => ({
  name: f.name, audience: f.audience, rest_days: f.restDays, template_id: f.templateId, values: f.values,
  start_at: f.startAt, per_hour: f.perHour, from_hour: f.fromHour, to_hour: f.toHour,
});

const STATES: Record<CampaignStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'off' },
  scheduled: { label: 'Planned', tone: 'wait' },
  sending: { label: 'Sending', tone: 'good' },
  paused: { label: 'Paused', tone: 'bad' },
  done: { label: 'Sent', tone: 'good' },
  cancelled: { label: 'Cancelled', tone: 'off' },
};
export const campaignState = (s: CampaignStatus): { label: string; tone: Tone } => STATES[s];
export const isLive = (s: CampaignStatus): boolean => s === 'sending' || s === 'scheduled';

export const hourText = (h: number): string => (h === 24 ? 'midnight' : `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`);

export function waitsText(c: Pick<Campaign, 'waits' | 'fromHour' | 'perHour' | 'days'>, limit: number | null): string | null {
  switch (c.waits) {
    case 'limit': return `Meta lets you write to ${(limit ?? 250).toLocaleString('en')} people a day. The rest goes out by itself when there is room again.`;
    case 'hours': return `It is outside the hours you picked. It goes on at ${hourText(c.fromHour)}.`;
    case 'pace': return `You chose ${(c.perHour ?? 0).toLocaleString('en')} people an hour. The next ones go out soon.`;
    case 'look': return 'The first 20 are out. Sosial waits two minutes to see if they arrive, then sends the rest.';
    case 'busy': return 'WhatsApp is busy right now. It goes on in a few minutes.';
    case 'first': return 'It waits for the first message, which is paused or did not start yet.';
    case 'follow': return `Each person gets it ${dayWords(c.days ?? 1)} after their own first message. The next ones go out by themselves.`;
    default: return null;
  }
}

/** "12 have not agreed to promotions": who does not get it, most first. */
export function outLines(out: Partial<Record<OutWhy, number>>, category: string, restDays: number): string[] {
  const n = (x: number, one: string, many: string) => `${x.toLocaleString('en')} ${x === 1 ? one : many}`;
  const say: Record<OutWhy, (x: number) => string> = {
    ask: (x) => (category === 'marketing' ? n(x, 'has not agreed to promotions yet', 'have not agreed to promotions yet') : n(x, 'never wrote to you and never agreed', 'never wrote to you and never agreed')),
    stopped: (x) => n(x, 'said no to promotions', 'said no to promotions'),
    rest: (x) => `${n(x, 'got', 'got')} a campaign in the last ${restDays === 1 ? 'day' : `${restDays} days`}`,
    us: (x) => `${n(x, 'has', 'have')} a number in the United States, where Meta allows no promotions`,
    replied: (x) => n(x, 'answered', 'answered'),
    read: (x) => n(x, 'opened it', 'opened it'),
    settled: (x) => n(x, 'bought or is not interested', 'bought or are not interested'),
  };
  return (Object.entries(out) as [OutWhy, number][]).filter(([k, x]) => x > 0 && say[k]).sort((a, b) => b[1] - a[1]).map(([k, x]) => say[k](x));
}

/** How long it takes: Meta's daily limit, the pace and the hours a day, whichever is slowest. */
export function daysFor(people: number, form: Pick<CampaignForm, 'perHour' | 'fromHour' | 'toHour'>, limit: number | null, left: number | null): number {
  const pace = form.perHour ? form.perHour * (form.toHour - form.fromHour) : Infinity;
  // Sosial keeps a little of the limit free for templates sent from a chat.
  const daily = Math.min(limit === null ? Infinity : Math.floor(limit * 0.95), pace);
  if (!Number.isFinite(daily) || people <= 0) return 1;
  const first = Math.min(left === null ? Infinity : Math.max(0, left - Math.ceil((limit ?? 0) * 0.05)), pace);
  return people <= first ? 1 : 1 + Math.ceil((people - first) / Math.max(1, daily));
}

/* ------------------------------ blanks per person ------------------------- */

const NAME = /^\{\{\s*name\s*(?:\|\s*([^{}]*?)\s*)?\}\}$/i;
/** A blank that says each person's first name, and what it says when we do not know it. */
export const nameBlank = (other: string): string => `{{name|${other.replace(/[{}|]/g, '')}}}`;
export const readNameBlank = (value: string | undefined): string | null => {
  const m = NAME.exec(value ?? '');
  return m ? m[1] ?? '' : null;
};
const OTHERS: Record<string, string> = { en: 'there', ms: 'semua', id: 'kak' };
/** First guess for each blank of a template; what was filled in before stays. */
export function firstValues(t: Template, before: Record<string, string> = {}): Record<string, string> {
  const other = OTHERS[t.language.split('_')[0]] ?? '';
  return Object.fromEntries(fieldsOf(t).map((f) => [f.key, before[f.key] ?? (/^[hb]:(name|first_name|nama)$/.test(f.key) ? nameBlank(other) : f.key.startsWith('c:') ? f.example : '')]));
}
/** The first blank that is not ready, in words, or null. */
export function valuesProblem(t: Template, values: Record<string, string>): { field: TemplateField; text: string } | null {
  for (const f of fieldsOf(t)) {
    const v = (values[f.key] ?? '').trim();
    if (!v) return { field: f, text: `Fill in "${f.label}".` };
    if (readNameBlank(v) === '') return { field: f, text: `Write what "${f.label}" says for people whose name you do not know.` };
    if (/[{}]/.test(v) && readNameBlank(v) === null) return { field: f, text: `Use normal words for "${f.label}".` };
  }
  return null;
}
export const valuesAs = (values: Record<string, string>, name: string | null): Record<string, string> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, fillText(v, name)]));

/** Promotions without a way out get your number reported. */
export const lacksStop = (t: Pick<Template, 'category' | 'components'>): boolean =>
  t.category === 'marketing' && !viewOf(t).buttons.some((b) => isStopLabel(b.text)) && !/\bstop\b|\bhenti\b|berhenti/i.test(`${viewOf(t).footer} ${viewOf(t).body}`);

/* ---------------------------------- numbers ------------------------------- */

export const share = (part: number, whole: number): string => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '0%');
/** Done out of everyone, for the bar while it is sending. */
export const progress = (n: CampaignNumbers): { done: number; all: number } => {
  const done = n.sent + n.failed + n.skipped;
  return { done, all: done + n.waiting };
};

export const SHOWS = ['all', 'replied', 'pressed', 'read', 'unread', 'noreply', 'stopped', 'failed', 'skipped', 'waiting'] as const;
export type Show = (typeof SHOWS)[number];
export const showLabel = (s: Show, n: CampaignNumbers, all: number): string => {
  const [words, count] = ({
    all: ['Everyone', all], replied: ['Replied', n.replied], pressed: ['Pressed a button', n.pressed], read: ['Opened', n.read],
    unread: ['Not opened', n.delivered - n.read], noreply: ['No reply', null], stopped: ['Said stop', n.stopped],
    failed: ['Not delivered', n.failed], skipped: ['Left out', n.skipped], waiting: ['Waiting', n.waiting],
  } as Record<Show, [string, number | null]>)[s];
  return count === null ? words : `${words} ${count.toLocaleString('en')}`;
};
/** The one thing to say about a person: the furthest they came. */
export function personState(p: CampaignPerson): { label: string; at: string | null; tone: Tone } {
  if (p.status === 'waiting' || p.status === 'sending') return { label: 'Waiting', at: null, tone: 'off' };
  if (p.status === 'failed') return { label: 'Not delivered', at: p.sentAt, tone: 'bad' };
  if (p.status === 'skipped') return { label: 'Left out', at: null, tone: 'off' };
  if (p.stoppedAt) return { label: 'Said stop', at: p.stoppedAt, tone: 'bad' };
  if (p.repliedAt) return { label: p.pressed ? 'Pressed a button' : 'Replied', at: p.repliedAt, tone: 'good' };
  if (p.readAt) return { label: 'Opened', at: p.readAt, tone: 'good' };
  if (p.deliveredAt) return { label: 'Delivered', at: p.deliveredAt, tone: 'wait' };
  return { label: 'Sent', at: p.sentAt, tone: 'off' };
}

/** For a spreadsheet. A cell that starts like a formula is made harmless. */
export function peopleCsv(rows: CampaignPerson[]): string {
  const cell = (v: string | null) => {
    const t = v ?? '';
    return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
  };
  const head = ['Name', 'Phone', 'Result', 'Reason', 'Sent', 'Delivered', 'Opened', 'Replied'];
  return [head.map(cell), ...rows.map((p) => [cell(p.name), cell(p.phone), cell(personState(p).label), cell(p.reason), cell(p.sentAt), cell(p.deliveredAt), cell(p.readAt), cell(p.repliedAt)])]
    .map((r) => r.join(',')).join('\r\n');
}
