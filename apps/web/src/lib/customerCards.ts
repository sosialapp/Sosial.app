/**
 * Customer cards in Messages (p337): the stage, follow-up time, assignee and
 * notes a team keeps about a person who writes to one of its channels. Pure
 * helpers; the rules live in the database (save_customer_card and friends).
 */
import { providerMeta } from '@/lib/providers';

export type Stage = 'new' | 'contacted' | 'interested' | 'customer' | 'closed';

/** The pipeline (p376). New becomes Contacted by itself when someone here writes; a won deal makes Converted. */
export const STAGES: { value: Stage; label: string }[] = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'interested', label: 'Interested' },
  { value: 'customer', label: 'Converted' },
  { value: 'closed', label: 'Not interested' },
];

export const stageLabel = (s: Stage): string => STAGES.find((x) => x.value === s)?.label ?? 'New';

/** The filters above the chat list. */
export type InboxView = 'all' | 'waiting' | 'follow_up' | 'mine';

export interface CustomerCardRow {
  id: string;
  /** Null: met on the link page, and no WhatsApp number to put them on (p380). */
  channel_id: string | null;
  customer_key: string;
  stage: Stage;
  follow_up_at: string | null;
  assigned_to: string | null;
  /** p360 */
  tags: string[];
  /** p374: 1-15, see lib/leads readHeat. */
  heat: number | null;
  /** From a list; the network's own name comes first. */
  name: string | null;
  /** Promotions on WhatsApp. Null: nobody asked them. */
  promo: 'yes' | 'no' | null;
  promo_how: string | null;
  promo_at: string | null;
  promo_by: string | null;
  /** p380: from a link page form or order. */
  email: string | null;
  /** Digits. Only on a card without a channel; on WhatsApp the number is customer_key. */
  phone: string | null;
  /** When they last filled in a form or bought on the link page. */
  link_at: string | null;
  /** When they last ordered in a connected shop (p381), and the shop we met them in. */
  shop_at?: string | null;
  source_name?: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface CustomerNoteRow {
  id: string;
  card_id: string;
  author_id: string | null;
  body: string;
  created_at: string;
}

/** Someone who can use a channel (inbox_team). */
export interface InboxTeammate {
  /** Null: people without a channel (p380). */
  channel_id: string | null;
  user_id: string;
  name: string;
  avatar_url: string | null;
  role: string;
  is_me: boolean;
}

export const CARD_COLUMNS = 'id,channel_id,customer_key,stage,follow_up_at,assigned_to,tags,heat,name,promo,promo_how,promo_at,promo_by,email,phone,link_at,shop_at,source_name,updated_by,updated_at';

/** One card per person per channel. */
export const cardKey = (c: { channel_id: string | null; customer_key: string }): string => `${c.channel_id}:${c.customer_key}`;

const HOUR = 3_600_000;

/** How to reach someone outside Sosial: their mail program, or WhatsApp with their number. */
export function contactLinks(c: Pick<CustomerCardRow, 'channel_id' | 'customer_key' | 'email' | 'phone'>, platform: string): { kind: 'email' | 'whatsapp'; label: string; href: string }[] {
  const phone = c.phone ?? (platform === 'whatsapp' && /^\d{5,20}$/.test(c.customer_key) ? c.customer_key : null);
  return [
    ...(phone ? [{ kind: 'whatsapp' as const, label: `+${phone}`, href: `https://wa.me/${phone}` }] : []),
    ...(c.email ? [{ kind: 'email' as const, label: c.email, href: `mailto:${encodeURIComponent(c.email).replace(/%40/g, '@')}` }] : []),
  ];
}

/** When the network stops letting us answer; null when it has no such limit.
 *  Keep in step with reply_closes_at() in the database. */
export function replyClosesAt(platform: string, lastInAt: string | null): Date | null {
  if (!lastInAt) return null;
  const hours = platform === 'facebook' || platform === 'instagram' || platform === 'whatsapp' ? 24 : platform === 'tiktok_business' ? 48 : 0;
  return hours ? new Date(new Date(lastInAt).getTime() + hours * HOUR) : null;
}

/** WhatsApp takes no reply outside the 24 hours, so the box closes. Never
 *  written since the number was connected (an older chat) is closed too. */
export function replyClosed(platform: string, lastInAt: string | null, now = Date.now()): string | null {
  if (platform !== 'whatsapp') return null;
  if (!lastInAt) return 'This chat is from before you connected. You can reply here when they write again, or from your phone now.';
  return (replyClosesAt(platform, lastInAt)?.getTime() ?? 0) <= now
    ? 'WhatsApp only lets you reply within 24 hours of their last message. You can reply again when they write.'
    : null;
}

/** "Reply until today 14:00" under a WhatsApp chat that is still open. */
export function replyUntil(platform: string, lastInAt: string | null, now = new Date()): string | null {
  const end = platform === 'whatsapp' ? replyClosesAt(platform, lastInAt) : null;
  if (!end || end.getTime() <= now.getTime()) return null;
  return `Reply until ${followUpText(end.toISOString(), now).replace(/^(Today|Tomorrow)/, (d) => d.toLowerCase())}`;
}

/** The mark on a waiting chat: nothing until the last two hours. */
export function replyWindowNote(
  c: { platform: string; last_in_at: string | null; waiting_since: string | null },
  now = Date.now(),
): { text: string; over: boolean } | null {
  if (!c.waiting_since) return null;
  const end = replyClosesAt(c.platform, c.last_in_at);
  if (!end) return null;
  const left = end.getTime() - now;
  if (left <= 0) return { text: 'Reply time is over', over: true };
  if (left > 2 * HOUR) return null;
  const min = Math.max(1, Math.floor(left / 60_000));
  return { text: `${min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`} left to reply`, over: false };
}

/** "Needs reply, 4m": how long someone waits. Nothing once the network closed the chat, or after a week. */
export function needsReply(c: { platform: string; last_in_at: string | null; waiting_since: string | null }, now = Date.now()): string | null {
  if (!c.waiting_since) return null;
  const end = replyClosesAt(c.platform, c.last_in_at);
  const min = Math.floor((now - new Date(c.waiting_since).getTime()) / 60_000);
  if ((end && end.getTime() <= now) || min >= 7 * 24 * 60) return null;
  return `Needs reply · ${min < 1 ? 'now' : min < 60 ? `${min}m` : min < 24 * 60 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`}`;
}

/** One-tap follow-up times, in the time zone of the person choosing. */
export function followUpPresets(now = new Date()): { label: string; at: Date }[] {
  const at9 = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9, 0, 0, 0);
  return [
    { label: 'In 1 hour', at: new Date(now.getTime() + HOUR) },
    { label: 'Tomorrow', at: at9(1) },
    // The coming Monday; on a Monday that is a week from now.
    { label: 'Next week', at: at9(((8 - now.getDay()) % 7) || 7) },
  ];
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today 14:00", "Tomorrow 09:00", "Mon 28 Dec 09:00". */
export function followUpText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((startOfDay(d) - startOfDay(now)) / (24 * HOUR));
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

/** Warns when a follow-up is later than the network lets us answer. */
export function followUpTooLate(platform: string, lastInAt: string | null, followUpAt: string | null): string | null {
  const end = replyClosesAt(platform, lastInAt);
  if (!end || !followUpAt || new Date(followUpAt).getTime() <= end.getTime()) return null;
  const name = providerMeta(platform).label;
  return end.getTime() < Date.now()
    ? `${name} no longer lets you reply here until they write again.`
    : `${name} lets you reply until ${followUpText(end.toISOString()).replace(/^(Today|Tomorrow)/, (d) => d.toLowerCase())}, unless they write again.`;
}

/** A date for <input type="datetime-local">, in local time. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
