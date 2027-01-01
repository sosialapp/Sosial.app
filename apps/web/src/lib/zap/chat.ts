/**
 * The Zap chat (docs/zap-plan.md, Phase 7, p306): shared types and the pure
 * parts (reading Zap's answer, checking tool calls, dates). The server loop
 * is in chatServer.ts; the AI prompt in supabase/functions/zap-agent.
 */

export const CHAT_READ_TOOLS = ['week_stats', 'waiting', 'schedule', 'rules', 'settings'] as const;
export const CHAT_ACTION_TOOLS = ['draft_rule', 'draft_posts', 'set_autonomy', 'pause', 'show_flows'] as const;
export type ChatToolName = (typeof CHAT_READ_TOOLS)[number] | (typeof CHAT_ACTION_TOOLS)[number];

export type ChatTool =
  | { name: 'week_stats'; args: { week: 'this' | 'last' } }
  | { name: 'waiting'; args: Record<string, never> }
  | { name: 'schedule'; args: { days: number } }
  | { name: 'rules'; args: Record<string, never> }
  | { name: 'settings'; args: Record<string, never> }
  | { name: 'draft_rule'; args: { request: string } }
  | { name: 'draft_posts'; args: { brief: string; count: number; start: string | null } }
  | { name: 'set_autonomy'; args: { skill: 'conversations' | 'posting'; channel: string; level: 'off' | 'approve' | 'auto' } }
  | { name: 'pause'; args: { paused: boolean } }
  | { name: 'show_flows'; args: Record<string, never> };

/** What a Zap message can carry besides text. */
export type ChatCard =
  /** zap_actions rows (rules, posts, replies) shown with Approve and Dismiss */
  | { type: 'actions'; ids: string[] }
  /** posts the worker is drafting for this message (zap_actions.payload.chat_message_id) */
  | { type: 'posts'; count: number; brief: string }
  | { type: 'setting'; skill: 'conversations' | 'posting'; channel: string; channel_label: string; level: 'off' | 'approve' | 'auto'; applied?: boolean }
  | { type: 'pause'; paused: boolean; applied?: boolean }
  | { type: 'flows' };

export interface ChatMessageRow {
  id: string;
  chat_id: string;
  role: 'user' | 'zap';
  text: string;
  cards: ChatCard[];
  created_at: string;
}

export interface ChatRow { id: string; title: string; updated_at: string }

/** User messages a person may send a day, per workspace. */
export const CHAT_DAILY_MESSAGES = 150;
/** AI rounds per message: read, then answer (and one spare). */
export const CHAT_MAX_ROUNDS = 3;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** One tool call from the AI, checked and clamped; null when unusable. */
export function readTool(raw: unknown): ChatTool | null {
  if (!isObj(raw)) return null;
  const a = isObj(raw.args) ? raw.args : {};
  switch (raw.name) {
    case 'week_stats':
      return { name: 'week_stats', args: { week: a.week === 'last' ? 'last' : 'this' } };
    case 'waiting':
    case 'rules':
    case 'settings':
    case 'show_flows':
      return { name: raw.name, args: {} } as ChatTool;
    case 'schedule': {
      const d = Math.round(Number(a.days));
      return { name: 'schedule', args: { days: Number.isFinite(d) ? Math.min(14, Math.max(1, d)) : 7 } };
    }
    case 'draft_rule': {
      const request = clip(a.request, 1500);
      return request.length >= 5 ? { name: 'draft_rule', args: { request } } : null;
    }
    case 'draft_posts': {
      const brief = clip(a.brief, 600);
      if (brief.length < 3) return null;
      const n = Math.round(Number(a.count));
      const start = typeof a.start === 'string' && DATE.test(a.start) ? a.start : null;
      return { name: 'draft_posts', args: { brief, count: Number.isFinite(n) ? Math.min(3, Math.max(1, n)) : 1, start } };
    }
    case 'set_autonomy': {
      const skill = a.skill === 'posting' ? 'posting' : a.skill === 'conversations' ? 'conversations' : null;
      const level = a.level === 'off' || a.level === 'approve' || a.level === 'auto' ? a.level : null;
      const channel = clip(a.channel, 64);
      if (!skill || !level || !channel) return null;
      return { name: 'set_autonomy', args: { skill, level, channel: channel === 'all' || channel === '*' ? '*' : channel } };
    }
    case 'pause':
      return typeof a.paused === 'boolean' ? { name: 'pause', args: { paused: a.paused } } : null;
    default:
      return null;
  }
}

export function isReadTool(t: ChatTool): boolean {
  return (CHAT_READ_TOOLS as readonly string[]).includes(t.name);
}

/** Zap's answer: what to say and the tools it asked for (at most 3, no repeats). */
export function readChatReply(raw: unknown): { say: string; tools: ChatTool[] } {
  const r = isObj(raw) ? raw : {};
  const say = typeof r.say === 'string' ? r.say.trim().slice(0, 4000) : '';
  const seen = new Set<string>();
  const tools: ChatTool[] = [];
  for (const t of Array.isArray(r.tools) ? r.tools : []) {
    const ok = readTool(t);
    if (!ok) continue;
    const key = JSON.stringify(ok);
    if (seen.has(key)) continue;
    seen.add(key);
    tools.push(ok);
    if (tools.length >= 3) break;
  }
  return { say, tools };
}

/** What one tool gave back. `ask`: Zap needs this answered first (in the owner's language). */
export interface ToolOutcome { read: boolean; cards: number; ask?: string }

/**
 * Can the turn end here, without asking the AI again? Yes when Zap only
 * prepared things and every one worked, or it has a question. A tool that
 * gave nothing goes back to the AI, so it never says "ready" about nothing.
 */
export function settleTurn(say: string, outcomes: ToolOutcome[]): string | null {
  if (!outcomes.length || outcomes.some((o) => o.read || (!o.cards && !o.ask))) return null;
  const asks = outcomes.flatMap((o) => (o.ask ? [o.ask] : []));
  const parts = [...(outcomes.some((o) => o.cards) && say ? [say] : []), ...asks];
  return parts.length ? parts.join('\n\n') : null;
}

/** What the browser hears while Zap works on a message (one JSON object a line). */
export type ChatEvent =
  | { t: 'start'; chat_id: string; user: ChatMessageRow }
  | { t: 'step'; name: ChatToolName | 'think' }
  | { t: 'done'; chat_id: string; user: ChatMessageRow; zap: ChatMessageRow; actions: unknown[] }
  | { t: 'error'; error: string };

/** The Monday (YYYY-MM-DD) of the week `isoDay` is in. */
export function mondayOf(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

/** Today's date (YYYY-MM-DD) in a timezone; UTC when the zone is unknown. */
export function todayIn(tz: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** "New chat" title from the first message. */
export function chatTitle(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57).trimEnd()}...` : t || 'New chat';
}

/** How a Zap turn reads back in the history the AI sees. */
export function historyText(m: Pick<ChatMessageRow, 'role' | 'text' | 'cards'>): string {
  const notes = (m.cards ?? []).map((c) =>
    c.type === 'actions' ? `${c.ids.length} card(s) to approve` :
    c.type === 'posts' ? `${c.count} post draft(s) on the way` :
    c.type === 'setting' ? `a settings card${c.applied ? ' (applied)' : ''}` :
    c.type === 'pause' ? `a ${c.paused ? 'pause' : 'resume'} card${c.applied ? ' (applied)' : ''}` : 'the flow canvas');
  return notes.length ? `${m.text}\n[${notes.join('; ')}]` : m.text;
}
