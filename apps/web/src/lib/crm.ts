/**
 * The CRM (p360, p378): leads on a board, customers who bought, and their
 * sales (the deals table: open is not paid yet, won is paid). Pure
 * helpers and types; the rules live in the database (save_deal and friends).
 */
import { stageLabel, type Stage } from '@/lib/customerCards';
import { isZeroDecimal, SELL_CURRENCIES } from '@/lib/linkSelling';

export interface DealStage {
  id: string;
  name: string;
  kind: 'open' | 'won' | 'lost';
}

/** open_crm: the board's own settings. */
export interface CrmSettings {
  currency: string;
  can_manage: boolean;
  stages: DealStage[];
}

/** deal_board: a deal with its person and their latest chat. */
export interface Deal {
  id: string;
  stage_id: string;
  title: string;
  value: number;
  assigned_to: string | null;
  created_by: string | null;
  stage_at: string;
  closed_at: string | null;
  created_at: string;
  card_id: string | null;
  /** From the link page (p380): what was really paid. `value` is 0 when that was another currency. */
  amount?: number | null;
  currency?: string | null;
  order_id?: string | null;
  /** The order's number in a connected shop (p381). The shop decides what is paid, so nobody changes it here. */
  order_ref?: string | null;
  order_url?: string | null;
  conversation_id: string | null;
  channel_id: string | null;
  platform: string | null;
  person_name: string | null;
  person_avatar: string | null;
  /** p374 */
  heat: number | null;
}

/** crm_people: one person on one channel. */
export interface CustomerRow {
  /** Null: from a list, never wrote. Then card_id is set. */
  conversation_id: string | null;
  /** Null: met on the link page or in a shop, platform is "link" (p380) or "shop" (p381) then. */
  channel_id: string | null;
  customer_key: string;
  platform: string;
  person_name: string | null;
  person_avatar: string | null;
  /** WhatsApp only, digits. */
  phone: string | null;
  last_message_at: string | null;
  last_in_at: string | null;
  card_id: string | null;
  stage: Stage;
  tags: string[];
  follow_up_at: string | null;
  assigned_to: string | null;
  heat: number | null;
  promo: 'yes' | 'no' | null;
  open_deals: number;
  open_value: number;
  won_value: number;
}

export interface PeoplePage {
  total: number;
  /** How many of all of them agreed to promotions. */
  promo: number;
  rows: CustomerRow[];
}

/** Someone on the board of customers (p377), with the last line of their chat. */
export interface BoardRow extends Omit<CustomerRow, 'open_deals' | 'open_value' | 'won_value'> {
  /** Open deals; won ones when they are Converted. */
  value: number | null;
  stage_at: string | null;
  line: string | null;
  /** What was sent when there are no words: image, audio ... or "deleted". */
  line_file: string | null;
  line_out: boolean | null;
  line_at: string | null;
  /** No chat, but they filled in a form, or ordered something (p380, p381). */
  link?: LastDid | null;
}
export interface LastDid { kind: 'form' | 'order' | 'unpaid' | 'cancelled'; text: string; at: string }
/** crm_people_board: a stage without people is left out. */
export interface PeopleBoard {
  total: number;
  promo: number;
  stages: Partial<Record<Stage, { total: number; value: number; rows: BoardRow[] }>>;
}

/** Someone who bought (p378): Converted, or with a sale. */
export interface BuyerRow extends Omit<CustomerRow, 'open_deals' | 'open_value' | 'won_value'> {
  orders: number;
  spent: number;
  /** Null: moved to Converted by hand, no sale written down. */
  last_sale_at: string | null;
  bought_at: string;
  /** The WhatsApp campaign that made them write for the first time. */
  campaign: string | null;
  /** "link": we met them on the link page (p380); "shop": in a connected shop (p381). */
  source?: 'link' | 'shop' | null;
  /** The shop we met them in. */
  source_name?: string | null;
  /** Paid on the link page in another currency; not in `spent`. */
  other?: Money[] | null;
}
/** An amount in a currency of its own. */
export interface Money { currency: string; amount: number }
export type BuyersShow = 'all' | 'again' | 'quiet';
export type BuyersPage = Record<BuyersShow, number> & { rows: BuyerRow[] };

export const toBuyer = (r: BuyerRow): BuyerRow => ({ ...r, orders: Number(r.orders), spent: Number(r.spent), other: r.other?.map((m) => ({ ...m, amount: Number(m.amount) })) ?? null });

/** Where they came from, as far as we know. */
export const cameFrom = (r: Pick<BuyerRow, 'campaign' | 'conversation_id' | 'platform' | 'source' | 'source_name'>, channel: string): string =>
  r.source === 'shop' ? r.source_name ?? 'Your shop' : r.source === 'link' ? 'Link page' : r.campaign ? `${r.campaign}, campaign` : r.conversation_id ? channel : 'Your list';

const FILES: Record<string, string> = { image: 'Photo', video: 'Video', audio: 'Voice message', sticker: 'Sticker', document: 'Document', file: 'File', deleted: 'Deleted message' };
/** Their words, or what they sent instead. Nothing when we have neither. */
export const saidText = (line: string | null, file: string | null): string => (file === 'deleted' ? '' : line?.trim() || (file ? FILES[file] ?? 'Attachment' : ''));

/** "Filled in Work with me", "Bought E-book". */
export const linkText = (l: Pick<LastDid, 'kind' | 'text'>): string =>
  l.kind === 'order' ? `Bought ${l.text}` : l.kind === 'unpaid' ? `Not paid yet: ${l.text}` : l.kind === 'cancelled' ? `Cancelled: ${l.text}` : `Filled in ${l.text.trim() || 'your form'}`;

/** "You: Noted" or "How much?": the last line, in one row. */
export function boardLine(r: Pick<BoardRow, 'conversation_id' | 'line' | 'line_file' | 'line_out' | 'line_at' | 'phone' | 'link'>): string {
  if (!r.conversation_id && r.link) return linkText(r.link);
  if (!r.conversation_id) return r.phone ? `+${r.phone}` : 'From a list';
  if (!r.line_at) return 'No messages yet';
  return `${r.line_out ? 'You: ' : ''}${r.line_file === 'deleted' ? FILES.deleted : r.line?.trim() || (r.line_file ? FILES[r.line_file] ?? 'Attachment' : 'Message')}`;
}

const DID: Record<LastDid['kind'], string> = { form: 'filled in your form', order: 'bought', unpaid: 'ordered', cancelled: 'ordered' };
/** "In New · 1d · they wrote 8h ago". */
export function boardTime(r: Pick<BoardRow, 'stage' | 'stage_at' | 'conversation_id' | 'line_out' | 'line_at' | 'link'>, when: (iso: string) => string): string {
  const said = (iso: string) => agoText(when(iso));
  return [
    r.stage_at ? `In ${stageLabel(r.stage)} · ${when(r.stage_at)}` : '',
    !r.conversation_id ? (r.link ? `${DID[r.link.kind]} ${said(r.link.at)}` : 'never wrote') : r.line_at ? `${r.line_out ? 'you replied' : 'they wrote'} ${said(r.line_at)}` : '',
  ].filter(Boolean).join(' · ').replace(/^[a-z]/, (c) => c.toUpperCase());
}

/** What `when` gave, inside a sentence: "8h" is "8h ago", "now" is "just now", a date stays. */
export const agoText = (t: string): string => (t === 'now' ? 'just now' : /^\d+[mhd]$/.test(t) ? `${t} ago` : t);

/** "8h ago" on a small card; the whole story is boardTime. */
export function shortTime(r: Pick<BoardRow, 'conversation_id' | 'line_at' | 'link'>, when: (iso: string) => string): string {
  const at = r.conversation_id ? r.line_at : r.link?.at;
  if (!at) return r.conversation_id ? '' : 'Never wrote';
  return agoText(when(at)).replace(/^j/, 'J');
}

/** The board right after a card was moved, before the database answers. */
export function moveOnBoard(b: PeopleBoard, r: BoardRow, to: Stage, now = new Date().toISOString()): PeopleBoard {
  const from = b.stages[r.stage];
  const there = b.stages[to] ?? { total: 0, value: 0, rows: [] };
  const same = (x: BoardRow) => x.channel_id === r.channel_id && x.customer_key === r.customer_key;
  // What someone is worth is counted another way in the last two stages.
  const keeps = !['customer', 'closed'].includes(to) && !['customer', 'closed'].includes(r.stage);
  const moved: BoardRow = { ...r, stage: to, stage_at: now, value: keeps ? r.value : null, heat: to === 'customer' || to === 'closed' ? null : r.heat };
  return {
    ...b,
    stages: {
      ...b.stages,
      ...(from ? { [r.stage]: { total: Math.max(0, from.total - 1), value: Number(from.value) - Number(r.value ?? 0), rows: from.rows.filter((x) => !same(x)) } } : {}),
      [to]: { total: there.total + 1, value: Number(there.value) + Number(moved.value ?? 0), rows: [moved, ...there.rows] },
    },
  };
}

/** deal_board stops here; the board says so instead of showing a wrong total. */
export const BOARD_LIMIT = 1000;
export const MAX_TAGS = 10;
export const TAG_LENGTH = 24;
export const MAX_OPEN_STAGES = 10;

const DAY = 86_400_000;

/** 1400 in MYR is "RM 1,400"; cents only when there are some. */
export function money(value: number, currency: string): string {
  const code = currency.toUpperCase();
  const digits = isZeroDecimal(currency) || Number.isInteger(value) ? 0 : 2;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits })
      .format(value)
      .replace(/\u00a0/g, ' ');
  } catch {
    return `${code} ${value.toLocaleString('en')}`;
  }
}

/** "RM 50 + $12": the total, and what was paid in other currencies next to it. */
export function moneyWith(value: number, currency: string, other: Money[] | null | undefined): string {
  const more = (other ?? []).filter((m) => m.amount > 0).map((m) => money(m.amount, m.currency));
  return [...(value || !more.length ? [money(value, currency)] : []), ...more].join(' + ');
}

/** Link page sales in another currency than the CRM's, added up per currency. */
export function otherMoney(deals: Pick<Deal, 'amount' | 'currency'>[], currency: string): Money[] {
  const by = new Map<string, number>();
  for (const d of deals) if (d.currency && d.amount && d.currency !== currency) by.set(d.currency, Math.round(((by.get(d.currency) ?? 0) + d.amount) * 100) / 100);
  return [...by].map(([c, amount]) => ({ currency: c, amount })).sort((a, b) => a.currency.localeCompare(b.currency));
}

/** A typed amount: "1,400.50" is 1400.5, nothing is 0. Null when it isn't one. */
export function parseAmount(text: string): number | null {
  const t = text.replace(/[,\s]/g, '');
  if (!t) return 0;
  return /^\d{1,12}(\.\d{1,2})?$/.test(t) ? Number(t) : null;
}

const COUNTRY_CURRENCY: Record<string, string> = {
  MY: 'myr', SG: 'sgd', ID: 'idr', TH: 'thb', PH: 'php', VN: 'vnd', IN: 'inr', JP: 'jpy', KR: 'krw', HK: 'hkd', AE: 'aed',
  GB: 'gbp', AU: 'aud', NZ: 'nzd', CA: 'cad', CH: 'chf', SE: 'sek', NO: 'nok', DK: 'dkk', PL: 'pln', BR: 'brl', MX: 'mxn',
  DE: 'eur', FR: 'eur', ES: 'eur', IT: 'eur', NL: 'eur', BE: 'eur', AT: 'eur', IE: 'eur', PT: 'eur', FI: 'eur', GR: 'eur',
};

/** The first guess for a new board, from the visitor's country. Can be changed. */
export const currencyForCountry = (country: string | null | undefined): string => COUNTRY_CURRENCY[(country ?? '').toUpperCase()] ?? 'usd';

export const CURRENCIES: readonly string[] = SELL_CURRENCIES;

export const sum = (deals: { value: number }[]): number => Math.round(deals.reduce((n, d) => n + d.value, 0) * 100) / 100;

/** What was sold this month, from what deal_board gave. */
export function dealNumbers(deals: Deal[], stages: DealStage[], now = new Date(), currency = ''): { open: number; openValue: number; won: number; wonValue: number; other: Money[] } {
  const kind = new Map(stages.map((s) => [s.id, s.kind]));
  const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const open = deals.filter((d) => kind.get(d.stage_id) === 'open');
  const won = deals.filter((d) => kind.get(d.stage_id) === 'won' && d.closed_at && new Date(d.closed_at).getTime() >= month);
  return { open: open.length, openValue: sum(open), won: won.length, wonValue: sum(won), other: currency ? otherMoney(won, currency) : [] };
}

/** Shop orders of the last week that wait for their money (p381), newest first. The first hour they may still be paying. */
export function unpaidOrders(deals: Deal[], stages: DealStage[], now = Date.now()): Deal[] {
  const open = new Set(stages.filter((s) => s.kind === 'open').map((s) => s.id));
  const age = (d: Deal) => now - new Date(d.created_at).getTime();
  return deals.filter((d) => d.order_ref && open.has(d.stage_id) && age(d) >= DAY / 24 && age(d) < 7 * DAY).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Open deals nobody moved for a week, longest first. Shop orders have their own list. */
export function quietDeals(deals: Deal[], stages: DealStage[], now = Date.now()): Deal[] {
  const open = new Set(stages.filter((s) => s.kind === 'open').map((s) => s.id));
  return deals
    .filter((d) => !d.order_ref && open.has(d.stage_id) && now - new Date(d.stage_at).getTime() >= 7 * DAY)
    .sort((a, b) => a.stage_at.localeCompare(b.stage_at));
}

/** "today", "1 day", "12 days": how long a deal has been in its stage. */
export function daysIn(iso: string, now = Date.now()): string {
  const n = Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY));
  return n === 0 ? 'today' : n === 1 ? '1 day' : `${n} days`;
}

/** Adds what was typed (commas split it) to a tag list, the way the database keeps it. */
export function addTags(tags: string[], typed: string): string[] {
  const out = [...tags];
  for (const raw of typed.split(',')) {
    const t = raw.trim().slice(0, TAG_LENGTH).trim();
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, MAX_TAGS);
}

/** PostgREST sends numeric as a number or as text; the screens want numbers. */
export const toDeal = (r: Deal): Deal => ({ ...r, value: Number(r.value), ...(r.amount == null ? {} : { amount: Number(r.amount) }) });
export const toCustomer = (r: CustomerRow): CustomerRow => ({
  ...r, open_deals: Number(r.open_deals), open_value: Number(r.open_value), won_value: Number(r.won_value),
});

/** Where a person's chat opens in the CRM; `card` also opens their card on small screens. */
export const chatHref = (conversationId: string, card = false): string => `/crm/chats?chat=${conversationId}${card ? '&card=1' : ''}`;
/** Where a person opens: their chat with the card, or their card alone when they never wrote. */
export const personHref = (p: { conversation_id: string | null; card_id: string | null }): string => (p.conversation_id ? chatHref(p.conversation_id, true) : `/crm/leads?person=${p.card_id}`);
