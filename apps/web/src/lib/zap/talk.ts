import type { RuleValues } from '@/lib/autoReply';
import type { ChatCard, ChatEvent, ChatMessageRow, ChatRow } from '@/lib/zap/chat';
import type { ZapActionRow } from '@/lib/zap/feed';

/** The chat with Zap in the browser: the parts that need no screen. */

/** A flow Zap drew in the chat. gone: replaced by a newer one, or turned down. */
export interface FlowDraft { id: string; rule: RuleValues; choosePosts: boolean; state: 'open' | 'on' | 'gone' }

export function flowDraft(a: Pick<ZapActionRow, 'id' | 'kind' | 'status' | 'payload'> | undefined): FlowDraft | null {
  const rule = a?.payload?.rule;
  if (!a || a.kind !== 'rule' || !rule || typeof rule !== 'object') return null;
  return {
    id: a.id,
    rule: rule as RuleValues,
    choosePosts: a.payload?.posts === 'choose',
    state: a.status === 'proposed' ? 'open' : a.status === 'done' ? 'on' : 'gone',
  };
}

/** "Make it shorter" draws the same flow again: the earlier one is then old. (Phone: utils/zapStore.) */
export function replacedDrafts(old: FlowDraft[], fresh: FlowDraft[]): FlowDraft[] {
  const words = (d: FlowDraft) => d.rule.keywords.map((k) => k.trim().toLowerCase());
  return old.filter((x) =>
    x.state === 'open' &&
    fresh.some((y) => y.id !== x.id && y.rule.channel_id === x.rule.channel_id && y.rule.scope === x.rule.scope && words(y).some((k) => words(x).includes(k))));
}

/** The flows a message carries, in the order Zap drew them. */
export function cardIds(cards: ChatCard[] | null | undefined): string[] {
  return (cards ?? []).flatMap((c) => (c.type === 'actions' ? c.ids : []));
}

/** Posts the worker drafted for this message. */
export function postsFor(messageId: string, actions: Record<string, ZapActionRow>): ZapActionRow[] {
  return Object.values(actions)
    .filter((a) => a.kind === 'post' && a.payload?.chat_message_id === messageId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** How long a message keeps looking for the posts it asked for. */
export const DRAFTING_MS = 240_000;

export function stillDrafting(m: ChatMessageRow, actions: Record<string, ZapActionRow>, now: number): boolean {
  if (now - Date.parse(m.created_at) > DRAFTING_MS) return false;
  const wanted = (m.cards ?? []).reduce((n, c) => (c.type === 'posts' ? n + c.count : n), 0);
  return wanted > 0 && postsFor(m.id, actions).filter((a) => a.status !== 'thinking').length < wanted;
}

export type ChatDay = 'today' | 'yesterday' | 'earlier';

/** Past chats under Today, Yesterday and Earlier, newest first, empty groups left out. */
export function chatsByDay(chats: ChatRow[], now = new Date()): { day: ChatDay; chats: ChatRow[] }[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const dayOf = (c: ChatRow): ChatDay => {
    const at = Date.parse(c.updated_at);
    return at >= midnight ? 'today' : at >= before ? 'yesterday' : 'earlier';
  };
  return (['today', 'yesterday', 'earlier'] as const).map((day) => ({ day, chats: chats.filter((c) => dayOf(c) === day) })).filter((g) => g.chats.length);
}

/** Reads Zap's answer line by line; a line cut in half waits for the rest. */
export async function readEvents(body: ReadableStream<Uint8Array>, on: (e: ChatEvent) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    rest += done ? dec.decode() : dec.decode(value, { stream: true });
    const lines = rest.split('\n');
    rest = done ? '' : lines.pop() ?? '';
    for (const l of lines) if (l.trim()) on(JSON.parse(l) as ChatEvent);
    if (done) return;
  }
}
