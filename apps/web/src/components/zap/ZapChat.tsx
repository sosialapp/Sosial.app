'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, History, SquarePen, Trash2, Workflow, Zap } from 'lucide-react';
import type { ChatCard, ChatMessageRow, ChatRow } from '@/lib/zap/chat';
import type { ZapActionRow } from '@/lib/zap/feed';

function ZapAvatar() {
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#FDF3D7]" aria-hidden="true">
      <Zap className="h-3.5 w-3.5 fill-[#E0A12A] text-[#E0A12A]" />
    </span>
  );
}

const LEVEL: Record<string, string> = { off: 'Off', approve: 'Ask me', auto: 'Autopilot' };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: 'no-store', ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? 'Something went wrong. Try again.');
  return j;
}

/**
 * Zap as one prompt box: a greeting, "tell Zap what to do", and a quiet row
 * underneath (the footer). Zap answers from your data and puts anything it
 * would change in a card. Past chats sit behind the clock icon; the flow
 * canvas opens beside the chat when Zap sets up a rule.
 */
export default function ZapChat({
  renderAction,
  canvas,
  onActionsChanged,
  name,
  footer,
}: {
  /** first name for the greeting */
  name?: string;
  /** the row under the prompt box (sections menu, status) */
  footer?: ReactNode;
  /** one zap_actions card, with Approve / Dismiss / Undo (from ZapPage) */
  renderAction: (a: ZapActionRow, after: () => Promise<void>) => ReactNode;
  /** the flow canvas, when open; null closes it */
  canvas: (focus: string[], close: () => void) => ReactNode;
  onActionsChanged: () => void;
}) {
  const [chats, setChats] = useState<ChatRow[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageRow[]>([]);
  const [actions, setActions] = useState<Record<string, ZapActionRow>>({});
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [canvasFocus, setCanvasFocus] = useState<string[] | null>(null);
  const [history, setHistory] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async () => {
    const j = await api<{ chats: ChatRow[] }>('/api/zap/chat').catch(() => ({ chats: [] as ChatRow[] }));
    setChats(j.chats);
  }, []);
  const mergeActions = (rows: ZapActionRow[]) => setActions((m) => ({ ...m, ...Object.fromEntries(rows.map((a) => [a.id, a])) }));

  const openChat = useCallback(async (id: string) => {
    setError('');
    try {
      const j = await api<{ messages: ChatMessageRow[]; actions: ZapActionRow[] }>(`/api/zap/chat?chat_id=${id}`);
      setChatId(id);
      setMessages(j.messages);
      mergeActions(j.actions);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the chat.');
    }
  }, []);

  useEffect(() => {
    void loadChats();
  }, [loadChats]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, busy]);

  // Posts Zap is still drafting: look again every 8 seconds for up to 4 minutes.
  const drafting = messages.some((m) => {
    if (Date.now() - Date.parse(m.created_at) > 240_000) return false;
    return (m.cards ?? []).some((c) => c.type === 'posts' && postsFor(m.id, actions).filter((a) => a.status !== 'thinking').length < c.count);
  });
  useEffect(() => {
    if (!drafting || !chatId) return;
    const t = setInterval(() => void openChat(chatId), 8000);
    return () => clearInterval(t);
  }, [drafting, chatId, openChat]);

  const send = async (raw: string) => {
    const t = raw.trim();
    if (!t || busy) return;
    setBusy(true);
    setError('');
    setText('');
    const temp: ChatMessageRow = { id: `tmp-${Date.now()}`, chat_id: chatId ?? '', role: 'user', text: t, cards: [], created_at: new Date().toISOString() };
    setMessages((m) => [...m, temp]);
    try {
      const j = await api<{ chat_id: string; user: ChatMessageRow; zap: ChatMessageRow; actions: ZapActionRow[] }>('/api/zap/chat', {
        method: 'POST',
        body: JSON.stringify({ chat_id: chatId, text: t }),
      });
      setChatId(j.chat_id);
      setMessages((m) => [...m.filter((x) => x.id !== temp.id), j.user, j.zap]);
      mergeActions(j.actions);
      if (j.actions.length) onActionsChanged();
      if (j.zap.cards.some((c) => c.type === 'flows')) setCanvasFocus([]);
      void loadChats();
    } catch (e) {
      setMessages((m) => m.filter((x) => x.id !== temp.id));
      setText(t);
      setError(e instanceof Error ? e.message : 'Zap could not answer.');
    } finally {
      setBusy(false);
    }
  };

  const newChat = () => {
    setHistory(false);
    setChatId(null);
    setMessages([]);
    setError('');
  };
  const removeChat = async (id: string) => {
    if (!window.confirm('Delete this chat? Cards you approved stay done.')) return;
    await api(`/api/zap/chat?chat_id=${id}`, { method: 'DELETE' }).catch(() => null);
    if (id === chatId) newChat();
    void loadChats();
  };
  const apply = async (m: ChatMessageRow, index: number) => {
    try {
      const j = await api<{ cards: ChatCard[] }>('/api/zap/chat/apply', { method: 'POST', body: JSON.stringify({ message_id: m.id, index }) });
      setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, cards: j.cards } : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply it.');
    }
  };
  const after = async () => {
    if (chatId) await openChat(chatId);
    onActionsChanged();
  };

  const canvasOpen = canvasFocus !== null;
  const empty = messages.length === 0;

  const composer = (
    <div className="w-full">
      <form
        className="rounded-3xl border border-line bg-card p-3 shadow-sm transition focus-within:border-ink/30"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send(text);
            }
          }}
          rows={empty ? 2 : 1}
          maxLength={4000}
          placeholder="Tell Zap what to do"
          aria-label="Tell Zap what to do"
          autoFocus
          className="block max-h-48 w-full resize-none bg-transparent px-1 py-1 text-[15px] text-ink placeholder:text-muted focus:outline-none"
        />
        <div className="mt-1 flex justify-end">
          <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="grid h-9 w-9 place-items-center rounded-full bg-ink text-paper transition disabled:bg-line disabled:text-muted">
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </form>
      {footer ? <div className="mt-2 flex items-center gap-3 px-2 text-sm">{footer}</div> : null}
    </div>
  );

  return (
    <section className={`grid gap-6 ${canvasOpen ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]' : ''}`}>
      <div className="relative flex h-[calc(100vh-7rem)] min-h-[520px] min-w-0 flex-col">
        <div className="absolute right-0 top-0 z-10 flex items-center gap-1">
          {!empty ? (
            <button type="button" onClick={newChat} aria-label="New chat" title="New chat" className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-paper hover:text-ink">
              <SquarePen className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
          {chats.length ? (
            <div className="relative">
              <button type="button" onClick={() => setHistory((h) => !h)} aria-label="Past chats" title="Past chats" aria-expanded={history} className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-paper hover:text-ink">
                <History className="h-4 w-4" aria-hidden="true" />
              </button>
              {history ? (
                <div className="absolute right-0 mt-1 max-h-80 w-72 overflow-y-auto rounded-2xl border border-line bg-card p-1 shadow-lg">
                  {chats.map((c) => (
                    <div key={c.id} className={`group flex items-center rounded-xl ${c.id === chatId ? 'bg-paper' : 'hover:bg-paper'}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setHistory(false);
                          void openChat(c.id);
                        }}
                        className="min-w-0 flex-1 truncate px-3 py-2 text-left text-sm"
                      >
                        {c.title}
                      </button>
                      <button type="button" aria-label="Delete chat" onClick={() => void removeChat(c.id)} className="px-2 text-muted opacity-0 hover:text-ink group-hover:opacity-100">
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {empty ? (
          <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center pb-[12vh]">
            <h1 className="mb-6 flex items-center justify-center gap-3 text-center font-display text-3xl font-extrabold tracking-tight sm:text-4xl">
              <Zap className="h-8 w-8 shrink-0 fill-[#F5B83D] text-[#F5B83D]" aria-hidden="true" />
              {name ? `What should we do, ${name}?` : 'What should we do today?'}
            </h1>
            {error ? <p className="mb-3 rounded-2xl bg-[#FBE9E7] px-3 py-2 text-sm font-semibold text-[#9F2F2D]">{error}</p> : null}
            {composer}
          </div>
        ) : (
          <>
        <div className="flex-1 overflow-y-auto px-1 pb-4 pt-12" aria-live="polite">
          <div className="mx-auto w-full max-w-2xl space-y-6">
          {messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="flex justify-end">
                <p className="max-w-[80%] whitespace-pre-wrap rounded-3xl bg-paper px-4 py-2.5 text-[15px] leading-relaxed">{m.text}</p>
              </div>
            ) : (
              <div key={m.id} className="flex gap-3">
                <ZapAvatar />
                <div className="min-w-0 flex-1 space-y-3">
                <p className="whitespace-pre-wrap pt-0.5 text-[15px] leading-relaxed">{m.text}</p>
                {(m.cards ?? []).map((c, i) => (
                  <Card key={i} card={c} m={m} index={i} actions={actions} renderAction={(a) => renderAction(a, after)} onApply={apply} onCanvas={(ids) => setCanvasFocus(ids)} />
                ))}
                </div>
              </div>
            ),
          )}
          {busy ? (
            <div className="flex items-center gap-3">
              <ZapAvatar />
              <span className="flex gap-1" aria-label="Zap is thinking">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-2 w-2 animate-pulse rounded-full bg-muted" style={{ animationDelay: `${i * 160}ms` }} />
                ))}
              </span>
            </div>
          ) : null}
          <div ref={endRef} />
          </div>
        </div>
        <div className="mx-auto w-full max-w-2xl">
          {error ? <p className="mb-2 rounded-2xl bg-[#FBE9E7] px-3 py-2 text-sm font-semibold text-[#9F2F2D]">{error}</p> : null}
          {composer}
        </div>
          </>
        )}
      </div>

      {canvasOpen ? <div className="min-w-0">{canvas(canvasFocus ?? [], () => setCanvasFocus(null))}</div> : null}
    </section>
  );
}

function postsFor(messageId: string, actions: Record<string, ZapActionRow>): ZapActionRow[] {
  return Object.values(actions)
    .filter((a) => a.kind === 'post' && (a.payload as Record<string, unknown> | null)?.chat_message_id === messageId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function Card({
  card, m, index, actions, renderAction, onApply, onCanvas,
}: {
  card: ChatCard;
  m: ChatMessageRow;
  index: number;
  actions: Record<string, ZapActionRow>;
  renderAction: (a: ZapActionRow) => ReactNode;
  onApply: (m: ChatMessageRow, index: number) => Promise<void>;
  onCanvas: (ids: string[]) => void;
}) {
  if (card.type === 'actions') {
    const rows = card.ids.map((id) => actions[id]).filter(Boolean);
    const rules = rows.filter((a) => a.kind === 'rule');
    return (
      <div className="space-y-2">
        {rows.map((a) => (
          <div key={a.id}>{renderAction(a)}</div>
        ))}
        {rules.length ? (
          <button type="button" className="btn btn-ghost btn-sm gap-2" onClick={() => onCanvas(rules.map((a) => a.id))}>
            <Workflow className="h-4 w-4" aria-hidden="true" /> See it as a flow
          </button>
        ) : null}
      </div>
    );
  }
  if (card.type === 'posts') {
    const rows = postsFor(m.id, actions);
    const ready = rows.filter((a) => a.status !== 'thinking');
    return (
      <div className="space-y-2">
        {ready.length < card.count && Date.now() - Date.parse(m.created_at) < 240_000 ? (
          <p className="rounded-2xl bg-paper px-4 py-3 text-sm text-soft">Drafting {card.count === 1 ? 'your post' : `${card.count} posts`}… they show up here in about a minute.</p>
        ) : null}
        {ready.map((a) => (
          <div key={a.id}>{renderAction(a)}</div>
        ))}
      </div>
    );
  }
  if (card.type === 'setting' || card.type === 'pause') {
    const label =
      card.type === 'setting'
        ? `${card.channel_label}: ${card.skill === 'posting' ? 'posts' : 'replies and messages'} → ${LEVEL[card.level] ?? card.level}`
        : card.paused ? 'Pause Zap: nothing new is drafted or sent by autopilot' : 'Resume Zap';
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3 text-sm">
        <span className="font-semibold">{label}</span>
        {card.applied ? (
          <span className="ml-auto rounded-full bg-[#E3F4EA] px-2 py-0.5 text-xs font-bold text-[#1F6B43]">Applied</span>
        ) : (
          <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => void onApply(m, index)}>
            Apply
          </button>
        )}
      </div>
    );
  }
  return (
    <button type="button" className="btn btn-ghost btn-sm gap-2" onClick={() => onCanvas([])}>
      <Workflow className="h-4 w-4" aria-hidden="true" /> Open the flow canvas
    </button>
  );
}
