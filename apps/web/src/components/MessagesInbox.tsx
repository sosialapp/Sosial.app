'use client';

/**
 * Messages tab — the unified DM inbox (p92). Reads conversations/messages
 * straight from Supabase (RLS: members of the workspace); sending goes
 * through the inbox-send edge function, which queues a send_message job the
 * worker executes through the platform adapter. The thread re-reads a few
 * seconds after a send so provider-assigned ids/timestamps land.
 *
 * Layout is a messenger: conversations on the left with the latest line as
 * a preview, the open chat on the right (day separators, grouped bubbles,
 * composer pinned to the bottom). Below lg the chat replaces the list.
 *
 * Every person has a customer card (p337): stage, follow up, assignee and
 * notes. It is the third column at xl+ and opens from the person's name
 * below that. The filters above the list are answered by the database.
 * Ultimate only: without it inbox_team is empty and none of this shows.
 *
 * Not-DM channels (Threads, YouTube, LinkedIn, TikTok, Pinterest) get an
 * honest platform-honesty note instead of an empty mystery.
 */

import { X_INBOX } from '@/lib/xInbox';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, CalendarClock, ChevronDown, Link2, LoaderCircle, Lock, Mail, Send, X } from '@/components/icons';
import SafeImg from '@/components/SafeImg';
import {
  ChannelStrip, Face, Highlight, InboxShell, PaneEmpty, Segmented, clock, dayLabel, composerText, errorBox, grow, isWide, paneFoot, paneHead, useSeen, when,
} from '@/components/community/parts';
import CustomerCard from '@/components/community/CustomerCard';
import {
  CARD_COLUMNS, STAGES, cardKey, followUpText, replyWindowNote, stageLabel,
  type CustomerCardRow, type InboxTeammate, type InboxView, type Stage,
} from '@/lib/customerCards';
import { aroundMatch } from '@/lib/communitySearch';
import { createClient } from '@/lib/supabase/client';
import { edgeErrorMessage } from '@/lib/functions';
import { providerMeta } from '@/lib/providers';
import { usePostgresChanges } from '@/lib/realtime';
import NewMessageDialog from '@/components/NewMessageDialog';
import type { ConnectedChannel } from '@/lib/types';

/** Phase-1 unified DM providers (capabilities.inbox). */
const DM_PROVIDERS = new Set(['facebook', 'instagram', 'mastodon', 'bluesky', 'telegram', 'vk', 'tiktok_business', ...(X_INBOX ? ['x'] : [])]);

interface ConversationRow {
  id: string;
  channel_id: string;
  platform: string;
  participant_name: string | null;
  participant_avatar: string | null;
  last_message_at: string | null;
  unread_count: number | null;
  customer_key: string;
  last_in_at: string | null;
  waiting_since: string | null;
}

const CONV_COLUMNS =
  'id,channel_id,platform,participant_name,participant_avatar,last_message_at,unread_count,customer_key,last_in_at,waiting_since';

interface MessageRow {
  id: string;
  conversation_id: string;
  external_id: string | null;
  direction: 'in' | 'out';
  body: string;
  attachments: { url: string }[];
  sent_at: string;
  status: string;
}

/** Latest line of each conversation, for the list preview. */
interface Preview {
  direction: 'in' | 'out';
  body: string;
  attachments: boolean;
}

/** A small menu that looks like the other pills. */
function PillSelect<T extends string>({
  label, value, options, onChange, active = false,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  active?: boolean;
}) {
  return (
    <span className="relative shrink-0">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={`appearance-none rounded-full border bg-card py-1 pr-6 pl-2.5 text-[11px] font-bold outline-none transition hover:border-ink focus-visible:ring-2 focus-visible:ring-accent/40 ${active ? 'border-ink text-ink' : 'border-line text-soft'}`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 h-3 w-3 -translate-y-1/2 text-faint" aria-hidden="true" />
    </span>
  );
}

export default function MessagesInbox({
  workspaceId,
  channels,
  limited = false,
  paid,
  reloadKey = 0,
  query = '',
}: {
  workspaceId: string;
  channels: ConnectedChannel[];
  /** This teammate has only some of the team's channels. */
  limited?: boolean;
  paid: boolean;
  reloadKey?: number;
  /** Search words (lib/communitySearch searchTerm); empty = every conversation. */
  query?: string;
}) {
  const [convs, setConvs] = useState<ConversationRow[] | null>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [chan, setChan] = useState<string>('all');
  const [order, setOrder] = useState<'new' | 'old'>('new');
  const [view, setView] = useState<InboxView>('all');
  const [stage, setStage] = useState<Stage | ''>('');
  const [counts, setCounts] = useState<{ waiting: number; follow_up: number }>({ waiting: 0, follow_up: 0 });
  /** Customer cards of the chats on screen, by cardKey. No entry = nothing saved yet (New). */
  const [cards, setCards] = useState<Record<string, CustomerCardRow>>({});
  /** Who can use which channel. Channels that are not in here have no card for the reader. */
  const [team, setTeam] = useState<InboxTeammate[]>([]);
  const crm = team.length > 0;
  const filtered = crm && (view !== 'all' || stage !== '');
  /** The card as a sheet, below xl. */
  const [cardOpen, setCardOpen] = useState(false);
  /** Only one copy of the card is on the page: column or sheet. */
  const [wideCard, setWideCard] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const sync = () => {
      setWideCard(mq.matches);
      if (mq.matches) setCardOpen(false);
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const [open, setOpen] = useState<ConversationRow | null>(null);
  const [msgs, setMsgs] = useState<MessageRow[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** p251: the "New message" dialog. */
  const [composeNew, setComposeNew] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLTextAreaElement | null>(null);
  /** Id of the open conversation, read by the change handlers so that opening
   *  another chat does not tear the subscription down. */
  const openId = useRef<string | null>(null);
  useEffect(() => {
    openId.current = open?.id ?? null;
  }, [open]);

  const channelById = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const { seen, markSeen } = useSeen(workspaceId, 'messages');
  const dmChannels = useMemo(() => channels.filter((c) => DM_PROVIDERS.has(c.provider)), [channels]);
  /** Search results: conversations whose person or a message matched, and the
   *  newest matching line of each. Null when not searching. */
  const [found, setFound] = useState<{ term: string; convs: ConversationRow[]; lines: Record<string, Preview> } | null>(null);
  const term = found?.term ?? '';
  const visibleConvs = useMemo(() => {
    const list = (found ? found.convs : convs ?? []).filter((c) => chan === 'all' || c.channel_id === chan);
    // Waiting and Follow up come in their own order: most urgent first.
    const ranked = crm && !found && (view === 'waiting' || view === 'follow_up');
    return order === 'new' || ranked ? list : [...list].reverse();
  }, [convs, found, chan, order, view, crm]);
  // Channels whose provider refused DM reads (paid tier / scope). The worker
  // backs off, so say it here instead of showing a permanently empty inbox.
  // p249: a step the user has to take on the platform (inboxSetup, written
  // by the worker), and the Telegram rule that bots only hear from people
  // who started them.
  const blockedNote = useMemo(() => {
    const lines: string[] = [];
    const nameOf = (c: ConnectedChannel) => c.display_name || providerMeta(c.provider).label;
    const blocked = dmChannels.filter((c) => c.metadata?.['dmBlocked'] === true);
    if (blocked.length) {
      const why = blocked.map((c) => c.last_error).find(Boolean) ??
        'that account has not granted message access yet.';
      lines.push(`${blocked.map(nameOf).join(', ')}: messages can't sync yet: ${why}`);
    }
    for (const c of dmChannels) {
      const step = c.metadata?.['inboxSetup'];
      if (typeof step === 'string' && step) lines.push(`${nameOf(c)}: ${step}`);
    }
    const tg = dmChannels.filter((c) => c.provider === 'telegram' && !c.metadata?.['inboxSetup']);
    if (tg.length) {
      lines.push(`${tg.map(nameOf).join(', ')}: people show up here once they open your bot and press Start. Telegram bots cannot message anyone first.`);
    }
    return lines.length ? lines.join('\n') : null;
  }, [dmChannels]);

  const loadCounts = useCallback(async () => {
    if (!crm) return;
    const { data } = await createClient().rpc('inbox_counts', { p_workspace: workspaceId });
    const j = (data ?? {}) as { waiting?: number; follow_up?: number };
    setCounts({ waiting: Number(j.waiting ?? 0), follow_up: Number(j.follow_up ?? 0) });
  }, [workspaceId, crm]);

  const loadCards = useCallback(async (rows: ConversationRow[]) => {
    const keys = [...new Set(rows.map((r) => r.customer_key))];
    if (!crm || !keys.length) return;
    const { data } = await createClient()
      .from('customer_cards')
      .select(CARD_COLUMNS)
      .eq('workspace_id', workspaceId)
      .in('customer_key', keys);
    if (!data) return;
    const got = Object.fromEntries((data as CustomerCardRow[]).map((c) => [cardKey(c), c]));
    setCards((prev) => ({ ...prev, ...got }));
  }, [workspaceId, crm]);

  const convSeq = useRef(0);
  const loadConvs = useCallback(async () => {
    const seq = ++convSeq.current;
    setErr(null);
    const sb = createClient();
    void loadCounts();
    const { data, error } = filtered
      ? await sb
          .rpc('inbox_conversations', { p_workspace: workspaceId, p_view: view, p_stage: stage || null, p_channel: null })
          .select(CONV_COLUMNS)
          .neq('platform', X_INBOX ? '' : 'x')
      : await sb
          .from('conversations')
          .select(CONV_COLUMNS)
          .eq('workspace_id', workspaceId)
          .neq('platform', X_INBOX ? '' : 'x') // X rows only with the X inbox switch on
          .order('last_message_at', { ascending: false, nullsFirst: false })
          .limit(100);
    // A slower answer for the filter before this one.
    if (seq !== convSeq.current) return;
    const rows = (data ?? []) as unknown as ConversationRow[];
    setConvs(rows);
    // The open chat's own details move too (waiting, last message).
    setOpen((o) => (o ? rows.find((r) => r.id === o.id) ?? o : o));
    if (error) setErr(error.message);
    void loadCards(rows);
    if (!rows.length) return;
    // One read for every preview: newest first, first hit per conversation wins.
    const { data: last } = await sb
      .from('messages')
      .select('conversation_id,direction,body,attachments,sent_at')
      .in('conversation_id', rows.map((r) => r.id))
      .order('sent_at', { ascending: false })
      .limit(400);
    const next: Record<string, Preview> = {};
    for (const m of (last ?? []) as MessageRow[]) {
      if (next[m.conversation_id]) continue;
      next[m.conversation_id] = {
        direction: m.direction,
        body: m.body ?? '',
        attachments: (m.attachments ?? []).length > 0,
      };
    }
    setPreviews((prev) => ({ ...prev, ...next }));
  }, [workspaceId, view, stage, filtered, loadCounts, loadCards]);

  /** For loops that outlive a filter change (the poll after sending). */
  const latestLoad = useRef(loadConvs);
  latestLoad.current = loadConvs;

  const pickView = (v: InboxView) => {
    if (v === view) return;
    setConvs(null);
    setView(v);
  };

  const loadTeam = useCallback(async () => {
    const { data } = await createClient().rpc('inbox_team', { p_workspace: workspaceId });
    setTeam((data ?? []) as InboxTeammate[]);
  }, [workspaceId]);

  /** Keep a line we just sent on screen until the worker's stored copy of it
   *  arrives. Without this a thread reload (a change arriving, a refresh)
   *  would drop the "pending" row and the message would seem to vanish. */
  const reconcileThread = useCallback((prev: MessageRow[] | null, next: MessageRow[]): MessageRow[] => {
    const pending = (prev ?? []).filter((m) => m.status === 'pending' && m.id.startsWith('local:'));
    if (!pending.length) return next;
    const kept = pending.filter(
      (p) =>
        !next.some(
          (n) =>
            n.direction === 'out' &&
            n.body === p.body &&
            Math.abs(new Date(n.sent_at).getTime() - new Date(p.sent_at).getTime()) < 5 * 60_000,
        ),
    );
    return kept.length ? [...next, ...kept] : next;
  }, []);

  const loadThread = useCallback(async (cid: string) => {
    const sb = createClient();
    const { data } = await sb
      .from('messages')
      .select('id,conversation_id,external_id,direction,body,attachments,sent_at,status')
      .eq('conversation_id', cid)
      .order('sent_at', { ascending: true })
      .limit(500);
    const next = (data ?? []) as MessageRow[];
    setMsgs((prev) => reconcileThread(prev, next));
  }, [reconcileThread]);

  useEffect(() => {
    if (!paid || dmChannels.length === 0) return;
    void loadConvs();
  }, [paid, dmChannels.length, loadConvs, reloadKey]);

  useEffect(() => {
    if (paid && dmChannels.length > 0) void loadTeam();
  }, [paid, dmChannels.length, loadTeam]);

  const searchSeq = useRef(0);
  const runSearch = useCallback(async () => {
    const seq = ++searchSeq.current;
    if (!query || !paid || dmChannels.length === 0) {
      setFound(null);
      return;
    }
    const sb = createClient();
    // Lines that match, newest first (RLS keeps them to this account's workspaces).
    const { data: lines, error } = await sb
      .from('messages')
      .select('conversation_id,direction,body,attachments,sent_at')
      .ilike('body', `%${query}%`)
      .order('sent_at', { ascending: false })
      .limit(300);
    if (seq !== searchSeq.current) return;
    if (error) {
      setErr(error.message);
      return;
    }
    const byConv: Record<string, Preview> = {};
    for (const m of (lines ?? []) as MessageRow[]) {
      if (byConv[m.conversation_id]) continue;
      byConv[m.conversation_id] = { direction: m.direction, body: m.body ?? '', attachments: false };
    }
    const ids = Object.keys(byConv).slice(0, 100);
    const or = `participant_name.ilike.*${query}*` + (ids.length ? `,id.in.(${ids.join(',')})` : '');
    const { data: rows, error: cErr } = await sb
      .from('conversations')
      .select(CONV_COLUMNS)
      .eq('workspace_id', workspaceId)
      .neq('platform', X_INBOX ? '' : 'x')
      .or(or)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(100);
    if (seq !== searchSeq.current) return;
    if (cErr) {
      setErr(cErr.message);
      return;
    }
    const hits = (rows ?? []) as ConversationRow[];
    setFound({ term: query, convs: hits, lines: byConv });
    void loadCards(hits);
  }, [query, paid, dmChannels.length, workspaceId, loadCards]);

  useEffect(() => {
    void runSearch();
  }, [runSearch, reloadKey]);

  // Live inbox: a DM the worker just fetched, or a reply a provider stored,
  // arrives as a change instead of waiting for a manual refresh. `messages`
  // carries no workspace_id (it hangs off a conversation), so that one is
  // scoped by RLS alone.
  usePostgresChanges({
    table: 'conversations',
    filter: `workspace_id=eq.${workspaceId}`,
    enabled: paid && dmChannels.length > 0,
    onChange: () => {
      void loadConvs();
      if (query) void runSearch();
    },
  });

  usePostgresChanges({
    table: 'messages',
    enabled: paid && dmChannels.length > 0,
    onChange: () => {
      void loadConvs();
      if (query) void runSearch();
      const id = openId.current;
      if (id) void loadThread(id);
    },
  });

  // A colleague changed a card: the marks, the counts and the open card follow.
  usePostgresChanges({
    table: 'customer_cards',
    filter: `workspace_id=eq.${workspaceId}`,
    enabled: paid && crm,
    onChange: () => {
      void loadConvs();
      if (query) void runSearch();
    },
  });

  const openConv = useCallback(
    async (c: ConversationRow) => {
      setOpen(c);
      setCardOpen(false);
      markSeen(c.id, c.last_message_at ?? undefined);
      setMsgs(null);
      setErr(null);
      setDraft('');
      await loadThread(c.id);
    },
    [loadThread, markSeen],
  );

  // A new search on desktop: if the open chat isn't a result, show the first one.
  useEffect(() => {
    if (!found || !isWide() || !visibleConvs.length) return;
    if (open && visibleConvs.some((c) => c.id === open.id)) return;
    void openConv(visibleConvs[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);

  // Desktop shows both panes: open the newest chat instead of an empty side.
  useEffect(() => {
    if (open || !visibleConvs.length || !isWide()) return;
    void openConv(visibleConvs[0]);
  }, [visibleConvs, open, openConv]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  // The keyboard opening shrinks the chat on a phone; keep the newest line
  // in view instead of letting it slide under the composer.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !open) return;
    const ro = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  // Shared sweep from the tab host reloads the list and the open thread.
  useEffect(() => {
    if (reloadKey === 0) return;
    void loadConvs();
    if (open) void loadThread(open.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  const send = async () => {
    const text = draft.trim();
    if (!text || !open || busy) return;
    setBusy(true);
    setErr(null);
    const optimistic: MessageRow = {
      id: `local:${Date.now()}`,
      conversation_id: open.id,
      external_id: null,
      direction: 'out',
      body: text,
      attachments: [],
      sent_at: new Date().toISOString(),
      status: 'pending',
    };
    setMsgs((m) => [...(m ?? []), optimistic]);
    setDraft('');
    grow(input.current);
    try {
      const sb = createClient();
      const { data, error } = await sb.functions.invoke('inbox-send', {
        body: { conversation_id: open.id, text },
      });
      if (error) {
        const detail = await edgeErrorMessage(error);
        throw new Error(detail ?? error.message);
      }
      // inbox-send answers 200 for business refusals too (plan gate, capped
      // text, provider not supported); only `ok:false` means nothing queued.
      const res = data as { ok?: boolean; error?: string } | null;
      if (res && res.ok === false) {
        throw new Error(res.error ?? 'Could not queue the message.');
      }
      // The worker sends on the platform async; poll briefly for the stored
      // (provider-id'd) message instead of trusting one fixed sleep.
      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        await loadThread(open.id);
        await latestLoad.current();
      }
    } catch (e) {
      setMsgs((m) => (m ?? []).filter((x) => x.id !== optimistic.id));
      setDraft(text);
      setErr(e instanceof Error ? e.message : 'Could not send the message.');
    } finally {
      setBusy(false);
    }
  };

  /** "Thanks!" needs no answer: off the waiting list until they write again. */
  const noReplyNeeded = async (c: ConversationRow) => {
    setErr(null);
    const { error } = await createClient().rpc('mark_no_reply_needed', { p_conversation: c.id });
    if (error) {
      setErr(error.message);
      return;
    }
    setOpen((o) => (o?.id === c.id ? { ...o, waiting_since: null } : o));
    void loadConvs();
  };

  const cardSaved = (c: CustomerCardRow) => {
    setCards((prev) => ({ ...prev, [cardKey(c)]: c }));
    void loadConvs();
  };

  const nameOf = (channelId: string, userId: string) => team.find((p) => p.channel_id === channelId && p.user_id === userId);
  const hasTeam = new Set(team.map((p) => p.user_id)).size > 1;

  const gate = (icon: ReactNode, title: string, body: string, href: string, cta: string) => (
    <div className="flex min-h-[420px] flex-col rounded-[var(--radius-card)] border border-line bg-card">
      <PaneEmpty
        icon={icon}
        title={title}
        action={
          <a href={href} className="btn btn-primary !px-4 !py-2 !text-xs">
            {cta}
          </a>
        }
      >
        {body}
      </PaneEmpty>
    </div>
  );

  if (!paid) {
    return gate(
      <Lock className="h-5 w-5" />,
      'Messages is a paid feature',
      'Read and reply to your Facebook, Instagram, X, Mastodon and Bluesky direct messages right from Sosial. Upgrade to unlock the Messages inbox.',
      '/billing',
      'See plans',
    );
  }

  if (dmChannels.length === 0 && limited) {
    return (
      <div className="flex min-h-[420px] flex-col rounded-[var(--radius-card)] border border-line bg-card">
        <PaneEmpty icon={<Lock className="h-5 w-5" />} title="No chats for you here">
          None of the channels you have in this team can receive messages. Ask an owner or admin to give you more in Team.
        </PaneEmpty>
      </div>
    );
  }

  if (dmChannels.length === 0) {
    const anyChannels = channels.length > 0;
    return gate(
      <Link2 className="h-5 w-5" />,
      anyChannels ? 'No DM-capable channels yet' : 'No DM channels yet',
      anyChannels
        ? 'Your channels are connected, but none of them support reading direct messages. Connect Facebook, Instagram, X, Mastodon or Bluesky and their DMs show up here.'
        : 'Connect Facebook, Instagram, X, Mastodon or Bluesky in Connect, and their direct messages show up here.',
      '/connect',
      anyChannels ? 'Connect more channels' : 'Connect channels',
    );
  }

  /* ------------------------------ list pane ------------------------------ */

  const list = (
    <>
      <div className="space-y-2.5 border-b border-line px-4 pt-3.5 pb-3">
        <ChannelStrip channels={dmChannels} value={chan} onChange={setChan} />
        {found || !crm ? null : (
          <Segmented
            label="Filter conversations"
            value={view}
            onChange={pickView}
            options={[
              { value: 'all', label: 'All' },
              { value: 'waiting', label: counts.waiting ? `Waiting ${counts.waiting}` : 'Waiting' },
              { value: 'follow_up', label: counts.follow_up ? `Follow up ${counts.follow_up}` : 'Follow up' },
              ...(hasTeam ? [{ value: 'mine' as const, label: 'Mine' }] : []),
            ]}
          />
        )}
        <div className="flex items-center justify-between gap-2">
          {found || !crm ? (
            <p className="text-[11px] font-bold uppercase tracking-wide text-faint">
              {convs || found ? `${visibleConvs.length} conversation${visibleConvs.length === 1 ? '' : 's'}${found ? ' found' : ''}` : 'Inbox'}
            </p>
          ) : (
            <PillSelect
              label="Stage"
              value={stage}
              onChange={(v) => {
                setConvs(null);
                setStage(v);
              }}
              options={[{ value: '' as Stage | '', label: 'Any stage' }, ...STAGES]}
              active={stage !== ''}
            />
          )}
          {paid ? (
            <button
              type="button"
              onClick={() => setComposeNew(true)}
              className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-line px-2.5 py-1 text-[11px] font-bold text-soft transition hover:border-ink hover:text-ink"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              New message
            </button>
          ) : null}
          {found || !crm || view === 'all' || view === 'mine' ? (
            <PillSelect
              label="Sort conversations"
              value={order}
              onChange={setOrder}
              options={[
                { value: 'new', label: 'Newest' },
                { value: 'old', label: 'Oldest' },
              ]}
            />
          ) : null}
        </div>
        {blockedNote ? (
          <p className="whitespace-pre-line rounded-xl bg-surface px-3 py-2 text-[11px] leading-relaxed text-muted">{blockedNote}</p>
        ) : null}
      </div>
      {convs === null || (query && found?.term !== query) ? (
        <div className="flex flex-1 items-center justify-center">
          <LoaderCircle className="h-5 w-5 animate-spin text-faint" aria-hidden="true" />
        </div>
      ) : visibleConvs.length === 0 && found ? (
        <PaneEmpty icon={<Mail className="h-5 w-5" />} title={`No messages match "${found.term}"`}>
          {chan !== 'all' ? 'Try every channel, or other words.' : 'Search looks in message text and names. Try other words.'}
        </PaneEmpty>
      ) : visibleConvs.length === 0 && filtered ? (
        <PaneEmpty
          icon={<Check className="h-5 w-5" />}
          title={stage ? 'No chats match' : view === 'waiting' ? 'Nobody is waiting' : view === 'follow_up' ? 'No follow-ups' : 'No chats assigned to you'}
        >
          {stage
            ? 'Try another stage or filter.'
            : view === 'waiting'
              ? 'People who wrote in the last 7 days and have no answer yet show up here.'
              : view === 'follow_up'
                ? 'Set a follow-up time on a customer card and the chat shows up here.'
                : 'Chats a teammate gives you show up here.'}
        </PaneEmpty>
      ) : visibleConvs.length === 0 ? (
        <PaneEmpty
          icon={<Mail className="h-5 w-5" />}
          title={chan === 'all' ? 'No conversations yet' : 'No conversations on this channel yet'}
        >
          {chan === 'all'
            ? `When someone DMs ${dmChannels.map((c) => c.display_name || providerMeta(c.provider).label).join(', ')}, the conversation shows up here within a few minutes.`
            : 'Direct messages on this account show up here within a few minutes.'}
        </PaneEmpty>
      ) : (
        <ul className="min-h-0 flex-1 divide-y divide-line-soft overflow-y-auto">
          {visibleConvs.map((c) => {
            const ch = channelById.get(c.channel_id);
            const stamp = seen[c.id];
            const unread = stamp
              ? c.last_message_at && c.last_message_at > stamp && previews[c.id]?.direction !== 'out'
                ? 1
                : 0
              : Math.max(0, Number(c.unread_count ?? 0));
            const on = open?.id === c.id;
            const card = cards[cardKey(c)];
            const closing = crm ? replyWindowNote(c) : null;
            const due = !!card?.follow_up_at && new Date(card.follow_up_at).getTime() <= Date.now();
            const holder = card?.assigned_to ? nameOf(c.channel_id, card.assigned_to) : undefined;
            const marks = (card && card.stage !== 'new') || card?.follow_up_at || holder || closing;
            // Searching: the line that matched, else the newest one.
            const p = found?.lines[c.id] ?? previews[c.id];
            const line = p
              ? `${p.direction === 'out' ? 'You: ' : ''}${p.body || (p.attachments ? 'Sent an attachment' : '')}`
              : `via ${providerMeta(c.platform).label}${ch?.display_name ? ` · ${ch.display_name}` : ''}`;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => void openConv(c)}
                  aria-current={on ? 'true' : undefined}
                  className={`relative flex w-full items-center gap-3 px-4 py-3 text-left transition ${
                    on ? 'bg-accent-soft [--face-ring:var(--color-accent-soft)]' : 'hover:bg-surface hover:[--face-ring:var(--color-surface)]'
                  }`}
                >
                  {on ? <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-accent" aria-hidden="true" /> : null}
                  <Face name={c.participant_name} avatar={c.participant_avatar} platform={c.platform} size={44} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate text-sm ${unread > 0 ? 'font-extrabold text-ink' : 'font-bold text-soft'}`}>
                        <Highlight text={c.participant_name || 'Unknown'} term={term} />
                      </span>
                      <span className={`shrink-0 text-[11px] ${unread > 0 ? 'font-bold text-ink' : 'text-faint'}`}>
                        {when(c.last_message_at)}
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate text-[13px] ${unread > 0 ? 'text-ink' : 'text-muted'}`}>
                        <Highlight text={aroundMatch(line, term)} term={term} />
                      </span>
                      {unread > 0 ? (
                        <span className="min-w-[18px] shrink-0 rounded-full bg-accent px-1.5 text-center text-[10px] font-extrabold leading-[18px] text-[#0b1220]">
                          {unread > 9 ? '9+' : unread}
                        </span>
                      ) : null}
                    </span>
                    {marks ? (
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-bold text-soft">
                        {card && card.stage !== 'new' ? <span className="rounded-full border border-line bg-card px-2 leading-[18px]">{stageLabel(card.stage)}</span> : null}
                        {card?.follow_up_at ? (
                          <span className={`inline-flex items-center gap-1 ${due ? 'text-[#9F2F2D] dark:text-[#f2a8a8]' : ''}`}>
                            <CalendarClock className="h-3 w-3" aria-hidden="true" />
                            {followUpText(card.follow_up_at)}
                          </span>
                        ) : null}
                        {closing ? <span className={closing.over ? 'text-faint' : 'text-[#9F2F2D] dark:text-[#f2a8a8]'}>{closing.text}</span> : null}
                        {holder ? <span className="max-w-28 truncate font-normal text-muted">{holder.is_me ? 'You' : holder.name}</span> : null}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );

  /* ---------------------------- customer card ---------------------------- */

  const openTeam = open ? team.filter((p) => p.channel_id === open.channel_id) : [];
  // Someone without this channel gets no card at all; the database refuses it too.
  const canCard = openTeam.some((p) => p.is_me);
  const openCard = open ? cards[cardKey(open)] ?? null : null;
  const cardPane = open && canCard ? (
    <CustomerCard key={`${open.channel_id}:${open.customer_key}`} conversation={open} card={openCard} team={openTeam} onSaved={cardSaved} />
  ) : null;

  /* ------------------------------ chat pane ------------------------------ */

  const chat = (() => {
    if (!open) {
      return (
        <PaneEmpty icon={<Mail className="h-5 w-5" />} title="Pick a conversation">
          Open a chat on the left to read it and reply.
        </PaneEmpty>
      );
    }
    const ch = channelById.get(open.channel_id);
    const sendAs = ch?.display_name || providerMeta(open.platform).label;
    return (
      <>
        <header className={paneHead}>
          <button
            type="button"
            onClick={() => {
              setOpen(null);
              setMsgs(null);
            }}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-soft transition hover:bg-surface lg:hidden"
            aria-label="Back to conversations"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <Face name={open.participant_name} avatar={open.participant_avatar} platform={open.platform} size={36} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">{open.participant_name || 'Unknown'}</p>
            <p className="truncate text-[11px] text-muted">
              {providerMeta(open.platform).label} · {sendAs}
            </p>
          </div>
          {open.waiting_since && canCard ? (
            <button
              type="button"
              onClick={() => void noReplyNeeded(open)}
              title="Take this chat off Waiting until they write again"
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-line px-2.5 text-[11px] font-bold text-soft transition hover:border-ink hover:text-ink"
            >
              <Check className="h-3 w-3" aria-hidden="true" />
              No reply needed
            </button>
          ) : null}
          {canCard ? (
            <button
              type="button"
              onClick={() => setCardOpen((v) => !v)}
              aria-expanded={cardOpen}
              aria-label="Customer card"
              className="h-8 max-w-28 shrink-0 truncate rounded-full border border-line px-2.5 text-[11px] font-bold text-soft transition hover:border-ink hover:text-ink xl:hidden"
            >
              {stageLabel(openCard?.stage ?? 'new')}
            </button>
          ) : null}
        </header>
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-paper px-2.5 py-3 sm:px-5 sm:py-4">
          {msgs === null ? (
            <div className="py-10 text-center">
              <LoaderCircle className="mx-auto h-5 w-5 animate-spin text-faint" aria-hidden="true" />
            </div>
          ) : msgs.length === 0 ? (
            <p className="py-10 text-center text-xs text-muted">No messages in this thread yet.</p>
          ) : (
            msgs.map((m, i) => {
              const out = m.direction === 'out';
              const prev = msgs[i - 1];
              const next = msgs[i + 1];
              const newDay = !prev || new Date(prev.sent_at).toDateString() !== new Date(m.sent_at).toDateString();
              // Consecutive lines from one side sit tight and share one face.
              const joinPrev = !newDay && prev?.direction === m.direction;
              const joinNext =
                !!next &&
                next.direction === m.direction &&
                new Date(next.sent_at).toDateString() === new Date(m.sent_at).toDateString();
              return (
                <Fragment key={m.id}>
                  {newDay ? (
                    <div className="my-3 flex items-center gap-3 first:mt-0" role="separator">
                      <span className="h-px flex-1 bg-line" />
                      <span className="text-[10px] font-bold uppercase tracking-wide text-faint">{dayLabel(m.sent_at)}</span>
                      <span className="h-px flex-1 bg-line" />
                    </div>
                  ) : null}
                  <div className={`flex items-end gap-2 ${out ? 'justify-end' : 'justify-start'} ${joinPrev ? 'mt-0.5' : 'mt-2.5'}`}>
                    {!out ? (
                      joinNext ? (
                        <span className="w-7 shrink-0" aria-hidden="true" />
                      ) : (
                        <Face name={open.participant_name} avatar={open.participant_avatar} size={28} />
                      )
                    ) : null}
                    <div
                      className={`max-w-[82%] rounded-[20px] px-3 py-1.5 text-[15px] leading-snug sm:max-w-[68%] lg:px-3.5 lg:py-2 lg:text-sm lg:leading-relaxed ${
                        out
                          ? `bg-accent text-[#0b1220] ${joinNext ? '' : 'rounded-br-md'}`
                          : `border border-line-soft bg-card text-ink ${joinNext ? '' : 'rounded-bl-md'}`
                      } ${m.status === 'pending' ? 'opacity-70' : ''}`}
                      title={clock(m.sent_at)}
                    >
                      {m.body ? <p className="whitespace-pre-wrap break-words"><Highlight text={m.body} term={term} /></p> : null}
                      {(m.attachments ?? []).map((a, k) =>
                        a?.url ? (
                          <SafeImg
                            key={k}
                            src={a.url}
                            alt=""
                            width={220}
                            height={140}
                            className="mt-1 max-w-full rounded-lg object-cover sm:max-w-[240px]"
                          />
                        ) : null,
                      )}
                      {!joinNext || m.status === 'pending' ? (
                        <p className={`mt-0.5 text-[10px] ${out ? 'text-right text-[#0b1220]/60' : 'text-faint'}`}>
                          {clock(m.sent_at)}
                          {out && m.status === 'pending' ? ' · sending…' : ''}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </Fragment>
              );
            })
          )}
        </div>
        {err ? <p className={`${errorBox} mx-3 mt-2`}>{err}</p> : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className={paneFoot}
        >
          <div className="flex items-end gap-2 rounded-2xl border border-line bg-paper py-1.5 pr-1.5 pl-3.5 transition focus-within:border-accent">
            <textarea
              ref={input}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                grow(e.target);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={1}
              placeholder={`Message as ${sendAs}…`}
              aria-label="Message text"
              className={composerText}
            />
            <button
              type="submit"
              disabled={busy || !draft.trim()}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent text-[#0b1220] transition hover:bg-accent-bright disabled:opacity-40"
              aria-label="Send message"
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
            </button>
          </div>
        </form>
      </>
    );
  })();

  return (
    <div className="space-y-3">
      {err && !open ? <p className={errorBox}>{err}</p> : null}
      <InboxShell
        list={list}
        detail={
          <div className="relative flex min-h-0 flex-1 flex-col">
            {chat}
            {cardOpen && cardPane ? (
              <div className="absolute inset-0 z-10 flex flex-col justify-end xl:hidden">
                <button type="button" aria-label="Close customer card" onClick={() => setCardOpen(false)} className="min-h-14 flex-1 bg-black/30" />
                <div role="dialog" aria-label="Customer card" className="flex max-h-[85%] min-h-0 flex-col rounded-t-2xl border-t border-line bg-card pb-[env(safe-area-inset-bottom)]">
                  <div className="flex items-center gap-2 border-b border-line-soft py-2 pr-2 pl-4">
                    <p className="min-w-0 flex-1 truncate text-sm font-bold">{open?.participant_name || 'Unknown'}</p>
                    <button type="button" onClick={() => setCardOpen(false)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-soft transition hover:bg-surface">
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                  {cardPane}
                </div>
              </div>
            ) : null}
          </div>
        }
        detailOpen={!!open}
        aside={wideCard ? cardPane : undefined}
      />
      {composeNew ? (
        <NewMessageDialog
          channels={channels}
          onClose={() => setComposeNew(false)}
          onSent={async (conversationId) => {
            setComposeNew(false);
            await loadConvs();
            if (!conversationId) return;
            const { data } = await createClient()
              .from('conversations')
              .select(CONV_COLUMNS)
              .eq('id', conversationId)
              .maybeSingle();
            // openConv also loads the thread; setOpen alone left a spinner.
            if (data) await openConv(data as ConversationRow);
          }}
        />
      ) : null}
    </div>
  );
}
