'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatCard, ChatEvent, ChatMessageRow, ChatRow } from '@/lib/zap/chat';
import type { ZapActionRow } from '@/lib/zap/feed';
import { cardIds, flowDraft, readEvents, replacedDrafts, stillDrafting, type FlowDraft } from '@/lib/zap/talk';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';

export type TalkStep = Extract<ChatEvent, { t: 'step' }>['name'];

const CHAT = '/api/zap/chat';
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** The address keeps the open chat, so a refresh or a bookmark comes back to it. */
const keepAddress = (id: string | null) => window.history.replaceState(null, '', id ? `/zap?chat=${id}` : '/zap');

/** One conversation with Zap: what was said, what it drew, and the past ones. */
export function useZapTalk(initialChat?: string) {
  const t = useT(flowMessages);
  const [chats, setChats] = useState<ChatRow[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageRow[]>([]);
  const [actions, setActions] = useState<Record<string, ZapActionRow>>({});
  /** What Zap is doing right now; null when it is your turn. */
  const [step, setStep] = useState<TalkStep | null>(null);
  /** The answer that just came in: only that one is animated. */
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Goes up when you leave a chat, so a late answer never lands in another one. */
  const turn = useRef(0);

  const call = useCallback(async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(url, { cache: 'no-store', ...init });
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(j.error || t('noAnswer'));
    return j;
  }, [t]);
  const say = useCallback((e: unknown) => (e instanceof Error && !(e instanceof TypeError) && !(e instanceof SyntaxError) ? e.message : t('noAnswer')), [t]);
  const merge = useCallback((rows: ZapActionRow[]) => setActions((m) => ({ ...m, ...Object.fromEntries(rows.map((a) => [a.id, a])) })), []);

  const loadChats = useCallback(() => {
    call<{ chats: ChatRow[] }>(CHAT).then((j) => setChats(j.chats), () => undefined);
  }, [call]);
  useEffect(loadChats, [loadChats]);

  const load = useCallback(async (id: string, mine: number) => {
    const j = await call<{ messages: ChatMessageRow[]; actions: ZapActionRow[] }>(`${CHAT}?chat_id=${encodeURIComponent(id)}`);
    if (turn.current !== mine) return;
    setChatId(id);
    setMessages(j.messages);
    merge(j.actions);
    keepAddress(id);
  }, [call, merge]);

  const open = useCallback(async (id: string) => {
    const mine = ++turn.current;
    setStep(null);
    setFresh(null);
    setError(null);
    try {
      await load(id, mine);
    } catch (e) {
      if (turn.current === mine) setError(say(e));
    }
  }, [load, say]);
  const first = useRef(initialChat);
  useEffect(() => {
    if (first.current) void open(first.current);
    first.current = undefined;
  }, [open]);

  /** Read this chat again: a card changed, or posts are on their way. */
  const refresh = useCallback(async () => {
    if (chatId) await load(chatId, turn.current).catch(() => undefined);
  }, [chatId, load]);

  const drafting = messages.some((m) => stillDrafting(m, actions, Date.now()));
  useEffect(() => {
    if (!drafting) return;
    const id = setInterval(() => void refresh(), 6000);
    return () => clearInterval(id);
  }, [drafting, refresh]);

  const leave = () => {
    turn.current++;
    setChatId(null);
    setMessages([]);
    setStep(null);
    setFresh(null);
    setError(null);
    keepAddress(null);
  };

  /** Resolves to false when it did not go through, so the words can be put back. */
  const send = async (raw: string): Promise<boolean> => {
    const text = raw.trim();
    if (!text || step) return true;
    const mine = turn.current;
    const here = () => turn.current === mine;
    const temp: ChatMessageRow = { id: `tmp-${Date.now()}`, chat_id: chatId ?? '', role: 'user', text, cards: [], created_at: new Date().toISOString() };
    setError(null);
    setFresh(null);
    setStep('think');
    setMessages((m) => [...m, temp]);
    let started: string | null = null;
    let answered = false;
    try {
      const r = await fetch(CHAT, json({ chat_id: chatId, text, stream: true }));
      if (!r.ok || !r.body) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error || t('noAnswer'));
      await readEvents(r.body, (e) => {
        if (e.t === 'error') throw new Error(e.error);
        if (e.t === 'start') started = e.chat_id;
        if (e.t === 'done') answered = true;
        if (!here()) return;
        if (e.t === 'step') setStep(e.name);
        if (e.t === 'start') {
          setChatId(e.chat_id);
          keepAddress(e.chat_id);
        }
        if (e.t === 'done') {
          const rows = e.actions as ZapActionRow[];
          setFresh(e.zap.id);
          setMessages((m) => [...m.filter((x) => x.id !== temp.id), e.user, e.zap]);
          merge(rows);
          retire(rows);
        }
      });
      // The line dropped half way: the answer is kept, so read it from the chat.
      if (!answered && started && here()) await load(started, mine);
      else if (!answered && here()) throw new Error(t('noAnswer'));
      return true;
    } catch (e) {
      if (!here()) return true;
      setMessages((m) => m.filter((x) => x.id !== temp.id));
      setError(say(e));
      return false;
    } finally {
      if (here()) setStep(null);
      loadChats();
      window.dispatchEvent(new Event('sosial:zap-changed'));
    }
  };

  const drafts = messages.flatMap((m) => cardIds(m.cards)).flatMap((id) => flowDraft(actions[id]) ?? []);
  /** A newer drawing of the same flow: put the earlier one away. */
  const retire = (rows: ZapActionRow[]) => {
    for (const d of replacedDrafts(drafts, rows.flatMap((a) => flowDraft(a) ?? []))) {
      patch(d.id, { status: 'rejected' });
      void fetch('/api/zap/actions', json({ id: d.id, do: 'dismiss' })).catch(() => null);
    }
  };
  const patch = (id: string, p: Partial<ZapActionRow>) => setActions((m) => (m[id] ? { ...m, [id]: { ...m[id], ...p } } : m));

  /** Approve, dismiss or undo a card that is not a flow. */
  const decide = async (id: string, what: 'approve' | 'dismiss' | 'undo', extra: Record<string, unknown> = {}) => {
    setError(null);
    try {
      const r = await call<{ ok?: boolean; message?: string }>('/api/zap/actions', json({ id, do: what, ...extra }));
      if (r.ok === false && r.message) setError(r.message);
      window.dispatchEvent(new Event('sosial:zap-changed'));
    } catch (e) {
      setError(say(e));
    }
    await refresh();
  };

  const apply = async (m: ChatMessageRow, index: number) => {
    setError(null);
    try {
      const j = await call<{ cards: ChatCard[] }>('/api/zap/chat/apply', json({ message_id: m.id, index }));
      setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, cards: j.cards } : x)));
    } catch (e) {
      setError(say(e));
    }
  };

  const remove = async (id: string) => {
    try {
      await call(`${CHAT}?chat_id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (id === chatId) leave();
      setChats((list) => list.filter((c) => c.id !== id));
    } catch (e) {
      setError(say(e));
    }
  };

  /** This flow is on now. */
  const turnedOn = (d: FlowDraft, ruleId: string) => patch(d.id, { status: 'done', payload: { ...actions[d.id]?.payload, rule: d.rule }, result: { rule_id: ruleId } });

  return { chats, chatId, messages, actions, step, fresh, error, setError, send, open, leave, remove, decide, apply, turnedOn };
}

export type ZapTalkState = ReturnType<typeof useZapTalk>;
