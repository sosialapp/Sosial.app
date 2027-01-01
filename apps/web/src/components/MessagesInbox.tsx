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
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Bot, Check, CalendarClock, Link2, LoaderCircle, Lock, Mail, Plus, Send, Smartphone, X } from '@/components/icons';
import SafeImg from '@/components/SafeImg';
import {
  ChannelStrip, Face, Highlight, InboxShell, PaneEmpty, PillSelect, chatTime, clock, dayLabel, composerText, errorBox, grow, isWide, paneFoot, paneHead, useSeen, when,
} from '@/components/community/parts';
import SendTemplate from '@/components/crm/SendTemplate';
import CustomerCard from '@/components/community/CustomerCard';
import { HeatBars } from '@/components/crm/Heat';
import { AttachMenu, ChatFileView, DeliveryMark, KindIcon, PickedFileRow, ChoiceRows, MessageActions, MessageMenu, Quote, Reactions, ReplyRow, type MessageExtra } from '@/components/community/WhatsappBits';
import {
  CARD_COLUMNS, STAGES, cardKey, followUpText, needsReply, replyClosed, replyUntil, replyWindowNote, stageLabel,
  type CustomerCardRow, type InboxTeammate, type InboxView, type Stage,
} from '@/lib/customerCards';
import { aroundMatch } from '@/lib/communitySearch';
import { BANDS, type Band } from '@/lib/leads';
import { createClient } from '@/lib/supabase/client';
import { EmojiButton, insertAtCaret } from '@/components/Emoji';
import { CAPTION_MAX, pickFile, uploadChatFile, type PickedFile } from '@/lib/chatFiles';
import { edgeErrorMessage } from '@/lib/functions';
import { autoText, fileHref, fileKind, type AutoState, type ChatFile } from '@/lib/whatsapp';
import { providerMeta } from '@/lib/providers';
import { usePostgresChanges } from '@/lib/realtime';
import NewMessageDialog from '@/components/NewMessageDialog';
import type { ConnectedChannel } from '@/lib/types';

/** Phase-1 unified DM providers (capabilities.inbox). */
const DM_PROVIDERS = new Set(['facebook', 'instagram', 'mastodon', 'bluesky', 'telegram', 'vk', 'tiktok_business', 'whatsapp', ...(X_INBOX ? ['x'] : [])]);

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
  attachments: ChatFile[];
  sent_at: string;
  status: string;
  /** WhatsApp only (p364): ticks, why it failed, where it came from. */
  delivery?: string | null;
  error?: string | null;
  source?: string | null;
  extra?: MessageExtra | null;
}

/** Latest line of each conversation, for the list preview. */
interface Preview {
  direction: 'in' | 'out';
  body: string;
  /** What to say when there are no words. */
  empty: string;
  /** WhatsApp: the kind of file, and the ticks of a message you sent. */
  file?: string;
  tick?: string | null;
}

function previewOf(m: MessageRow): Preview {
  const file = m.attachments?.[0];
  const empty = m.extra?.deleted ? 'Deleted message' : !file ? '' : file.type ? fileKind(file) : 'Sent an attachment';
  return {
    direction: m.direction, body: m.body ?? '', empty, file: m.extra?.deleted ? undefined : file?.type,
    ...(m.direction === 'out' && m.status === 'sent' && m.delivery !== undefined ? { tick: m.delivery } : {}),
  };
}

/** WhatsApp lets a business react to what the customer wrote, up to 30 days back. */
const canReact = (m: MessageRow): boolean =>
  m.direction === 'in' && !!m.external_id && !m.extra?.deleted && m.delivery !== 'failed' && Date.now() - new Date(m.sent_at).getTime() < 30 * 86_400_000;

/** WhatsApp shows a quote for 30 days; a message still on its way has no id to quote. */
const canQuote = (m: MessageRow): boolean =>
  !!m.external_id && m.status === 'sent' && !m.extra?.deleted && Date.now() - new Date(m.sent_at).getTime() < 30 * 86_400_000;

/** What a quote shows of the message it answers. */
function quoteOf(m: MessageRow | undefined, name: string | null) {
  if (!m) return { from: null, text: 'An earlier message', thumb: null };
  const f = m.attachments?.[0];
  const p = previewOf(m);
  return {
    from: m.direction === 'out' ? 'You' : name || 'Customer',
    text: p.body || p.empty || 'Message',
    thumb: f?.state === 'ready' && (f.type === 'image' || f.type === 'sticker') ? fileHref(m.id, f) : null,
  };
}

export interface CrmStart {
  team: InboxTeammate[];
  chat?: string;
  /** Also open that person's card on screens without room for it beside the chat. */
  card?: boolean;
  view?: InboxView;
  /** Heat and promotions (p374) are open to this person. */
  leads?: boolean;
}

export default function MessagesInbox({
  workspaceId,
  channels,
  limited = false,
  paid,
  reloadKey = 0,
  query = '',
  crm: start,
  tools,
}: {
  workspaceId: string;
  channels: ConnectedChannel[];
  /** This teammate has only some of the team's channels. */
  limited?: boolean;
  paid: boolean;
  reloadKey?: number;
  /** Search words (lib/communitySearch searchTerm); empty = every conversation. */
  query?: string;
  /** Inside the CRM (p360): who can use what, the chat to open and the filter to start on. */
  crm?: CrmStart;
  /** The CRM's search box and refresh button, on top of the list. */
  tools?: ReactNode;
}) {
  const [convs, setConvs] = useState<ConversationRow[] | null>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [chan, setChan] = useState<string>('all');
  const [order, setOrder] = useState<'new' | 'old'>('new');
  const [view, setView] = useState<InboxView>(start?.view ?? 'all');
  const [stage, setStage] = useState<Stage | ''>('');
  const [heat, setHeat] = useState<Band | ''>('');
  const [counts, setCounts] = useState<{ waiting: number; follow_up: number }>({ waiting: 0, follow_up: 0 });
  /** Customer cards of the chats on screen, by cardKey. No entry = nothing saved yet (New). */
  const [cards, setCards] = useState<Record<string, CustomerCardRow>>({});
  /** Who can use which channel. Channels that are not in here have no card for the reader.
   *  Only filled in the CRM: Community shows plain chats, without customer cards. */
  const [team, setTeam] = useState<InboxTeammate[]>(start?.team ?? []);
  const inCrm = !!start;
  const crm = inCrm && team.length > 0;
  const filtered = crm && (view !== 'all' || stage !== '' || heat !== '');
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
  /** At the newest line, so stay there while photos load or the keyboard opens. */
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  const stay = () => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  };
  /** WhatsApp (p371): the file that goes with the next message, and the message being reacted to. */
  const [file, setFile] = useState<PickedFile | null>(null);
  const [reacting, setReacting] = useState<string | null>(null);
  /** The message the next one answers (p379). */
  const [replying, setReplying] = useState<MessageRow | null>(null);
  const [templates, setTemplates] = useState(false);
  const [auto, setAuto] = useState<AutoState | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);
  /** Done when the message sent before the next one has left. */
  const line = useRef<Promise<void>>(Promise.resolve());
  /** Which stored message took the place of which line on screen. */
  const took = useRef(new Map<string, string>());
  const chatId = open?.id;
  const openNow = useRef(chatId);
  openNow.current = chatId;
  useEffect(() => () => {
    setFile(null);
    setReacting(null);
    setReplying(null);
    setTemplates(false);
  }, [chatId]);
  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url);
  }, [file]);
  const input = useRef<HTMLTextAreaElement | null>(null);
  // Also back to one line after sending.
  useEffect(() => grow(input.current), [draft]);
  /** Id of the open conversation, read by the change handlers so that opening
   *  another chat does not tear the subscription down. */
  const openId = useRef<string | null>(null);
  // "Reply until" closes by itself while the chat is open.
  const [, setTick] = useState(0);
  // So do "Needs reply" and its minutes in the list.
  const timed = open?.platform === 'whatsapp' || inCrm;
  useEffect(() => {
    if (!timed) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [timed]);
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
          .rpc('inbox_conversations', { p_workspace: workspaceId, p_view: view, p_stage: stage || null, p_channel: null, ...(heat ? { p_heat: heat } : {}) })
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
      .select('conversation_id,direction,body,attachments,extra,sent_at,status,delivery')
      .in('conversation_id', rows.map((r) => r.id))
      .order('sent_at', { ascending: false })
      .limit(400);
    const next: Record<string, Preview> = {};
    for (const m of (last ?? []) as MessageRow[]) {
      if (next[m.conversation_id]) continue;
      next[m.conversation_id] = previewOf(m);
    }
    setPreviews((prev) => ({ ...prev, ...next }));
  }, [workspaceId, view, stage, heat, filtered, loadCounts, loadCards]);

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
    const kept = pending.filter((p) => {
      const stored = next.find(
        (n) =>
          n.direction === 'out' &&
          n.body === p.body &&
          // "ok" sent twice is two messages: one stored "ok" stands for one of them.
          (took.current.get(n.id) ?? p.id) === p.id &&
          Math.abs(new Date(n.sent_at).getTime() - new Date(p.sent_at).getTime()) < 5 * 60_000,
      );
      if (stored) took.current.set(stored.id, p.id);
      return !stored;
    });
    return kept.length ? [...next, ...kept] : next;
  }, []);

  const loadThread = useCallback(async (cid: string) => {
    const sb = createClient();
    const { data } = await sb
      .from('messages')
      .select('id,conversation_id,external_id,direction,body,attachments,sent_at,status,delivery,error,source,extra')
      .eq('conversation_id', cid)
      .order('sent_at', { ascending: false })
      .limit(500);
    // The newest 500: an imported WhatsApp chat can be longer than that.
    const next = ((data ?? []) as MessageRow[]).reverse();
    // Another chat was opened while this one loaded.
    if (openNow.current === cid) setMsgs((prev) => reconcileThread(prev, next));
    return next;
  }, [reconcileThread]);

  // May automatic replies go out in the open chat? Every new message can change it (p372).
  const autoChat = open?.platform === 'whatsapp' ? open.id : null;
  const newestId = msgs?.at(-1)?.id;
  useEffect(() => {
    setAuto(null);
  }, [autoChat]);
  useEffect(() => {
    if (!autoChat) return;
    let gone = false;
    void createClient().rpc('whatsapp_auto_chat', { p_conversation: autoChat }).then(({ data }) => {
      if (!gone) setAuto((data as AutoState | null) ?? null);
    });
    return () => {
      gone = true;
    };
  }, [autoChat, newestId]);
  const switchAuto = async (on: boolean) => {
    if (!autoChat) return;
    setAutoBusy(true);
    const { data, error } = await createClient().rpc('whatsapp_auto_chat', { p_conversation: autoChat, p_on: on });
    setAutoBusy(false);
    if (error) setErr(error.message);
    else if (openNow.current === autoChat) setAuto(data as AutoState);
  };

  useEffect(() => {
    if (!paid || dmChannels.length === 0) return;
    void loadConvs();
  }, [paid, dmChannels.length, loadConvs, reloadKey]);

  useEffect(() => {
    if (inCrm && paid && dmChannels.length > 0) void loadTeam();
  }, [inCrm, paid, dmChannels.length, loadTeam]);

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
      byConv[m.conversation_id] = { direction: m.direction, body: m.body ?? '', empty: '' };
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

  // A link to one chat (CRM lists): it may be older than the list goes back.
  const wanted = start?.chat;
  const wantedCard = !!start?.card;
  const [asked, setAsked] = useState(!!wanted);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    setAsked(true);
    void (async () => {
      const { data } = await createClient().from('conversations').select(CONV_COLUMNS).eq('id', wanted).eq('workspace_id', workspaceId).maybeSingle();
      if (!live) return;
      if (data) {
        const c = data as unknown as ConversationRow;
        void loadCards([c]);
        void openConv(c);
        if (wantedCard && !window.matchMedia('(min-width: 1280px)').matches) setCardOpen(true);
      } else setErr('That chat is gone, or you do not have its channel.');
      setAsked(false);
    })();
    return () => {
      live = false;
    };
    // Once per link, not on every reload of the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, wantedCard, workspaceId]);

  // Desktop shows both panes: open the newest chat instead of an empty side.
  useEffect(() => {
    if (asked || open || !visibleConvs.length || !isWide()) return;
    void openConv(visibleConvs[0]);
  }, [visibleConvs, open, openConv, asked]);

  // Down to the newest line when there is one, not on every reload: someone
  // reading or reacting further up stays where they are.
  const newest = msgs?.length ? `${msgs[msgs.length - 1].id}:${msgs[msgs.length - 1].status}` : msgs && 'none';
  useEffect(() => {
    atEnd.current = true;
    stay();
  }, [newest, chatId]);

  // The keyboard opening shrinks the chat on a phone; keep the newest line
  // in view instead of letting it slide under the composer.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !open) return;
    const ro = new ResizeObserver(stay);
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

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    const cid = openNow.current;
    try {
      const got = await pickFile(f);
      if (openNow.current === cid) setFile(got);
      else URL.revokeObjectURL(got.url);
      input.current?.focus();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'This file could not be opened.');
    }
  };

  const reply = (m: MessageRow) => {
    setReacting(null);
    setReplying(m);
    input.current?.focus();
  };

  const react = async (m: MessageRow, emoji: string) => {
    setReacting(null);
    setErr(null);
    const show = (extra: MessageRow['extra']) => setMsgs((all) => (all ?? []).map((x) => (x.id === m.id ? { ...x, extra } : x)));
    show({ ...m.extra, reaction_out: emoji || undefined, reaction_error: undefined });
    try {
      const { data, error } = await createClient().functions.invoke('inbox-send', {
        body: { conversation_id: m.conversation_id, reaction: { message_id: m.id, emoji } },
      });
      if (error) throw new Error((await edgeErrorMessage(error)) ?? error.message);
      const res = data as { ok?: boolean; error?: string } | null;
      if (res?.ok === false) throw new Error(res.error ?? 'Could not send the reaction.');
      // Read again once it went out, or did not.
      setTimeout(() => {
        if (openNow.current === m.conversation_id) void loadThread(m.conversation_id);
      }, 5000);
    } catch (e) {
      show(m.extra ?? null);
      setErr(e instanceof Error ? e.message : 'Could not send the reaction.');
    }
  };

  const send = async () => {
    const sending = file;
    const answers = replying;
    // Audio takes no words: what is written stays for the next message.
    const text = sending?.kind === 'audio' ? '' : draft.trim();
    if ((!text && !sending) || !open || busy) return;
    if (sending && text.length > CAPTION_MAX) {
      setErr(`The words with a file can be up to ${CAPTION_MAX.toLocaleString('en')} characters.`);
      return;
    }
    // On WhatsApp the box is free again at once. The messages still leave one
    // after the other: the server works on several at a time, and a text would
    // overtake the photo before it.
    const quick = open.platform === 'whatsapp';
    const before = quick ? line.current : null;
    let next = () => {};
    if (quick) line.current = new Promise<void>((r) => { next = r; });
    else setBusy(true);
    setErr(null);
    const optimistic: MessageRow = {
      id: `local:${Date.now()}`,
      conversation_id: open.id,
      external_id: null,
      direction: 'out',
      body: text,
      attachments: sending ? [{ type: sending.kind, name: sending.name, state: 'sending' }] : [],
      sent_at: new Date().toISOString(),
      status: 'pending',
      ...(answers?.external_id ? { extra: { reply_to: answers.external_id } } : {}),
    };
    setMsgs((m) => [...(m ?? []), optimistic]);
    if (sending?.kind !== 'audio') setDraft('');
    setFile(null);
    setReplying(null);
    try {
      await before;
      const sb = createClient();
      const uploaded = sending ? await uploadChatFile({ conversationId: open.id }, sending) : null;
      const { data, error } = await sb.functions.invoke('inbox-send', {
        body: { conversation_id: open.id, text, ...(uploaded ? { file: uploaded } : {}), ...(answers?.external_id ? { reply_to: answers.external_id } : {}) },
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
        const rows = await loadThread(open.id);
        await latestLoad.current();
        // On WhatsApp the answer is in the thread: no need to wait longer.
        const last = quick ? rows.filter((r) => r.direction === 'out' && r.body === text).pop() : undefined;
        if (last && last.status !== 'pending' && new Date(last.sent_at).getTime() > new Date(optimistic.sent_at).getTime() - 5000) break;
      }
    } catch (e) {
      setMsgs((m) => (m ?? []).filter((x) => x.id !== optimistic.id));
      if (openNow.current === open.id) {
        // Something new may be in the box already: keep both.
        if (text) setDraft((d) => (d ? `${text}\n${d}` : text));
        // The old local link is gone by now.
        if (sending) setFile((f) => f ?? { ...sending, url: URL.createObjectURL(sending.blob) });
        if (answers) setReplying((r) => r ?? answers);
      }
      setErr(e instanceof Error ? e.message : 'Could not send the message.');
    } finally {
      next();
      if (!quick) setBusy(false);
    }
  };

  /** A template (p375) was handed in: show it, then look for the stored one. */
  const templateSent = async (cid: string, text: string) => {
    setTemplates(false);
    const at = Date.now();
    setMsgs((m) => [...(m ?? []), { id: `local:${at}`, conversation_id: cid, external_id: null, direction: 'out', body: text, attachments: [], sent_at: new Date(at).toISOString(), status: 'pending' }]);
    for (let i = 0; i < 5 && openNow.current === cid; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      if (openNow.current !== cid) return;
      const rows = await loadThread(cid);
      const last = rows.filter((r) => r.direction === 'out' && r.body === text).pop();
      if (last && last.status !== 'pending' && new Date(last.sent_at).getTime() > at - 5000) return;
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

  const chip = (on: boolean) =>
    `inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full border px-3 text-[13px] transition ${on ? 'border-transparent bg-[var(--wa-tint)] font-bold text-[var(--wa-text)]' : 'border-line text-soft hover:bg-surface'}`;
  const views: { value: InboxView; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'waiting', label: counts.waiting ? `Waiting ${counts.waiting}` : 'Waiting' },
    { value: 'follow_up', label: counts.follow_up ? `Follow up ${counts.follow_up}` : 'Follow up' },
    ...(hasTeam ? [{ value: 'mine' as const, label: 'Mine' }] : []),
  ];

  const list = (
    <>
      {tools ? (
        <div className="space-y-2.5 px-3 pt-3 pb-2">
          <div className="flex items-center gap-1">
            {tools}
            <button
              type="button"
              onClick={() => setComposeNew(true)}
              aria-label="New message"
              title="New message"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--wa-green)] text-white transition hover:brightness-110"
            >
              <Plus className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <ChannelStrip channels={dmChannels} value={chan} onChange={setChan} />
          {found ? (
            <p className="px-1 text-xs text-muted">{`${visibleConvs.length} chat${visibleConvs.length === 1 ? '' : 's'} found`}</p>
          ) : (
            <div role="group" aria-label="Filter chats" className="-mx-3 flex items-center gap-1.5 overflow-x-auto px-3 lg:flex-wrap [scrollbar-width:none]! [&::-webkit-scrollbar]:hidden!">
              {views.map((v) => (
                <button key={v.value} type="button" aria-pressed={view === v.value} onClick={() => pickView(v.value)} className={chip(view === v.value)}>{v.label}</button>
              ))}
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
              {start?.leads ? (
                <PillSelect
                  label="How close to buying"
                  value={heat}
                  onChange={(v) => {
                    setConvs(null);
                    setHeat(v);
                  }}
                  options={[{ value: '' as Band | '', label: 'Any heat' }, ...[...BANDS].reverse()]}
                  active={heat !== ''}
                />
              ) : null}
            </div>
          )}
          {blockedNote ? (
            <p className="whitespace-pre-line rounded-xl bg-surface px-3 py-2 text-[11px] leading-relaxed text-muted">{blockedNote}</p>
          ) : null}
        </div>
      ) : (
      <div className="space-y-2.5 border-b border-line px-4 pt-3.5 pb-3">
        <ChannelStrip channels={dmChannels} value={chan} onChange={setChan} />
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-bold uppercase tracking-wide text-faint">
            {convs || found ? `${visibleConvs.length} conversation${visibleConvs.length === 1 ? '' : 's'}${found ? ' found' : ''}` : 'Inbox'}
          </p>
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
          <PillSelect
            label="Sort conversations"
            value={order}
            onChange={setOrder}
            options={[
              { value: 'new', label: 'Newest' },
              { value: 'old', label: 'Oldest' },
            ]}
          />
        </div>
        {blockedNote ? (
          <p className="whitespace-pre-line rounded-xl bg-surface px-3 py-2 text-[11px] leading-relaxed text-muted">{blockedNote}</p>
        ) : null}
      </div>
      )}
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
          title={stage || heat ? 'No chats match' : view === 'waiting' ? 'Nobody is waiting' : view === 'follow_up' ? 'No follow-ups' : 'No chats assigned to you'}
        >
          {stage || heat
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
        <ul className={`min-h-0 flex-1 overflow-y-auto ${tools ? 'px-1.5 pb-2' : 'divide-y divide-line-soft'}`}>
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
            const needs = crm ? needsReply(c) : null;
            const marks = needs || (card && card.stage !== 'new') || card?.follow_up_at || holder || closing;
            // Searching: the line that matched, else the newest one.
            const p = found?.lines[c.id] ?? previews[c.id];
            const line = p
              ? `${p.direction === 'out' && !(p.tick !== undefined && !found && c.platform === 'whatsapp') ? 'You: ' : ''}${p.body || p.empty}`
              : `via ${providerMeta(c.platform).label}${ch?.display_name ? ` · ${ch.display_name}` : ''}`;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => void openConv(c)}
                  aria-current={on ? 'true' : undefined}
                  className={`relative flex w-full items-center gap-3 text-left transition ${tools ? 'rounded-2xl px-2.5 py-2.5' : 'px-4 py-3'} ${
                    on ? (tools ? 'bg-surface [--face-ring:var(--color-surface)]' : 'bg-accent-soft [--face-ring:var(--color-accent-soft)]') : 'hover:bg-surface hover:[--face-ring:var(--color-surface)]'
                  }`}
                >
                  {on && !tools ? <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-accent" aria-hidden="true" /> : null}
                  <Face name={c.participant_name} avatar={c.participant_avatar} platform={c.platform} size={tools ? 48 : 44} tint={c.platform === 'whatsapp'} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      {crm ? <HeatBars heat={card?.heat} /> : null}
                      <span className={`min-w-0 flex-1 truncate ${tools ? `text-[15px] text-ink ${unread > 0 ? 'font-extrabold' : 'font-semibold'}` : `text-sm ${unread > 0 ? 'font-extrabold text-ink' : 'font-bold text-soft'}`}`}>
                        <Highlight text={c.participant_name || 'Unknown'} term={term} />
                      </span>
                      <span className={`shrink-0 ${tools ? `text-xs ${unread > 0 ? 'font-bold text-[var(--wa-green)]' : 'text-muted'}` : `text-[11px] ${unread > 0 ? 'font-bold text-ink' : 'text-faint'}`}`}>
                        {tools ? chatTime(c.last_message_at) : when(c.last_message_at)}
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate text-[13px] ${unread > 0 ? 'text-ink' : 'text-muted'}`}>
                        {p && !found && p.tick !== undefined && c.platform === 'whatsapp' ? <span className="mr-1"><DeliveryMark delivery={p.tick} /></span> : null}
                        {p?.file && !found ? <KindIcon type={p.file} /> : null}
                        <Highlight text={aroundMatch(line, term)} term={term} />
                      </span>
                      {unread > 0 ? (
                        <span className={`min-w-5 shrink-0 rounded-full px-1.5 text-center text-[11px] font-extrabold leading-5 ${tools ? 'bg-[var(--wa-green)] text-white dark:text-[#06140c]' : 'bg-accent text-[#0b1220]'}`}>
                          {unread > 9 ? '9+' : unread}
                        </span>
                      ) : null}
                    </span>
                    {marks ? (
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-bold text-soft">
                        {needs ? <span className="rounded-full bg-[#fdecee] px-2 leading-5 text-[#a11b38] dark:bg-[#3b1820] dark:text-[#f6b3c0]" suppressHydrationWarning>{needs}</span> : null}
                        {card && card.stage !== 'new' ? <span className="rounded-full border border-line bg-card px-2 leading-[18px]">{stageLabel(card.stage)}</span> : null}
                        {card?.follow_up_at ? (
                          <span className={`inline-flex items-center gap-1 ${due ? 'rounded-full bg-[#fdf3d7] px-2 leading-5 text-[#8a4b08] dark:bg-[#3a2e12] dark:text-[#fde9c0]' : ''}`}>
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
    <CustomerCard key={`${open.channel_id}:${open.customer_key}`} workspaceId={workspaceId} conversation={open} card={openCard} team={openTeam} leads={start?.leads} onSaved={cardSaved} />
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
    const wa = open.platform === 'whatsapp';
    const off = wa && ch?.status !== 'connected';
    const closed = off ? 'This number is not connected, so you cannot reply here.' : replyClosed(open.platform, open.last_in_at);
    // Templates (p375) also go out when the 24 hours are over.
    const canTemplate = wa && !off && !!start?.leads;
    const until = closed ? null : replyUntil(open.platform, open.last_in_at);
    const lastIn = msgs?.findLast((m) => canReact(m))?.id;
    const autoLine = auto && wa && !off ? autoText(auto, open.participant_name) : null;
    return (
      <>
        <header className={`${paneHead} ${wa ? 'bg-[var(--wa-bar)]' : ''}`}>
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
          <Face name={open.participant_name} avatar={open.participant_avatar} platform={wa ? undefined : open.platform} size={wa ? 40 : 36} tint={wa} />
          <div className="min-w-0 flex-1">
            <p className={`truncate font-bold ${wa ? 'text-[15px]' : 'text-sm'}`}>{open.participant_name || 'Unknown'}</p>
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
        {autoLine ? (
          <div className="flex shrink-0 items-center gap-2 border-b border-line bg-[var(--wa-bar)] px-3 py-1.5 text-xs text-soft">
            <Bot className={`h-4 w-4 shrink-0 ${auto?.state === 'on' ? 'text-[var(--wa-green)]' : 'text-muted'}`} aria-hidden="true" />
            <p className="min-w-0 flex-1">{autoLine.text}</p>
            <button type="button" disabled={autoBusy} onClick={() => void switchAuto(auto?.state !== 'on')} className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11px] font-bold transition hover:border-ink hover:text-ink disabled:opacity-50">{autoLine.button}</button>
          </div>
        ) : null}
        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            // Only going up leaves the newest line. A photo that loads also makes
            // the chat longer, and that is not someone scrolling.
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) atEnd.current = true;
            else if (el.scrollTop < lastTop.current) atEnd.current = false;
            lastTop.current = el.scrollTop;
          }}
          onLoadCapture={stay}
          onLoadedMetadataCapture={stay}
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 bg-paper py-3 sm:py-4 ${wa ? 'sm:px-[5%]' : 'sm:px-5'}`}
        >
          {msgs === null ? (
            <div className="py-10 text-center">
              <LoaderCircle className="mx-auto h-5 w-5 animate-spin text-faint" aria-hidden="true" />
            </div>
          ) : msgs.length === 0 ? (
            <p className="py-10 text-center text-xs text-muted">No messages in this thread yet.</p>
          ) : (
            msgs.map((m, i) => {
              const out = m.direction === 'out';
              const reactable = canReact(m) && !closed;
              const quotable = wa && !closed && canQuote(m);
              const actions = reactable || quotable ? (
                <MessageActions
                  open={reacting === m.id}
                  newest={m.id === lastIn}
                  onReply={quotable ? () => reply(m) : undefined}
                  onReact={reactable ? () => setReacting((r) => (r === m.id ? null : m.id)) : undefined}
                />
              ) : null;
              const answered = m.extra?.reply_to && !m.extra.deleted ? msgs.find((x) => x.external_id === m.extra?.reply_to) : undefined;
              const prev = msgs[i - 1];
              const next = msgs[i + 1];
              const newDay = !prev || new Date(prev.sent_at).toDateString() !== new Date(m.sent_at).toDateString();
              // Consecutive lines from one side sit tight and share one face.
              const joinPrev = !newDay && prev?.direction === m.direction && !(out && prev?.status === 'failed');
              const failed = out && m.status === 'failed';
              const joinNext =
                !!next &&
                !failed &&
                next.direction === m.direction &&
                new Date(next.sent_at).toDateString() === new Date(m.sent_at).toDateString();
              const pic = wa && !m.body && !m.extra?.deleted && m.attachments?.[0]?.state === 'ready' && m.attachments[0].type === 'image';
              const sticker = wa && !m.body && !m.extra?.reply_to && m.attachments?.[0]?.state === 'ready' && m.attachments[0].type === 'sticker';
              const stamp = wa ? (
                <>
                  {m.extra?.auto ? <Bot className="mr-1 inline-block h-3.5 w-3.5 align-[-2.5px]" aria-label="Automatic reply" /> : null}
                  {m.source === 'phone' ? <Smartphone className="mr-1 inline-block h-3 w-3 align-[-1.5px]" aria-label="Sent from your phone" /> : null}
                  {m.extra?.edited ? 'Edited ' : ''}
                  {out && m.status === 'pending' ? 'Sending' : clock(m.sent_at)}
                  {out && m.status === 'sent' ? <span className="ml-1"><DeliveryMark delivery={m.delivery} /></span> : null}
                </>
              ) : null;
              return (
                <Fragment key={m.id}>
                  {newDay && wa ? (
                    <div className="my-3 text-center first:mt-0" role="separator">
                      <span className="inline-block rounded-full bg-[var(--wa-in)] px-3 py-1 text-xs text-[var(--wa-quiet)] shadow-[0_1px_1px_rgb(0_0_0/0.1)]">{dayLabel(m.sent_at)}</span>
                    </div>
                  ) : newDay ? (
                    <div className="my-3 flex items-center gap-3 first:mt-0" role="separator">
                      <span className="h-px flex-1 bg-line" />
                      <span className="text-[10px] font-bold uppercase tracking-wide text-faint">{dayLabel(m.sent_at)}</span>
                      <span className="h-px flex-1 bg-line" />
                    </div>
                  ) : null}
                  <div className={`group flex items-end gap-2 ${out ? 'justify-end' : 'justify-start'} ${joinPrev ? 'mt-0.5' : 'mt-2.5'}`}>
                    {!out && !wa ? (
                      joinNext ? (
                        <span className="w-7 shrink-0" aria-hidden="true" />
                      ) : (
                        <Face name={open.participant_name} avatar={open.participant_avatar} size={28} />
                      )
                    ) : null}
                    {out ? actions : null}
                    <div
                      data-message={m.id}
                      className={wa ? `min-w-0 max-w-[84%] text-[15px] leading-[1.35] ${/* As wide as its photo, so a wide one leaves no empty side. */ m.attachments?.some((a) => a.type === 'image' || a.type === 'video') ? 'sm:max-w-[min(68%,338px)]' : 'sm:max-w-[68%]'} lg:text-[14.5px] ${
                        sticker ? 'relative' : `${out ? 'wa-out' : 'wa-in'} ${joinPrev ? '' : 'wa-first'} ${m.attachments?.length ? 'p-1' : 'px-2.5 py-1.5'}`} ${m.status === 'pending' ? 'opacity-70' : ''}` : `min-w-0 max-w-[82%] rounded-[20px] px-3 py-1.5 text-[15px] leading-snug sm:max-w-[68%] lg:px-3.5 lg:py-2 lg:text-sm lg:leading-relaxed ${
                        out
                          ? `bg-accent text-[#0b1220] ${joinNext ? '' : 'rounded-br-md'}`
                          : `border border-line-soft bg-card text-ink ${joinNext ? '' : 'rounded-bl-md'}`
                      } ${m.status === 'pending' ? 'opacity-70' : ''}`}
                      title={clock(m.sent_at)}
                      // Phones: a tap on a message opens what you can do with it. The buttons beside it do that everywhere else.
                      onClick={actions ? (e) => {
                        if (isWide() || (e.target as HTMLElement).closest('button,a,audio,video') || window.getSelection()?.toString()) return;
                        setReacting((r) => (r === m.id ? null : m.id));
                      } : undefined}
                    >
                      {m.extra?.deleted ? <p className={`italic ${wa ? 'text-[var(--wa-quiet)]' : out ? 'text-[#0b1220]/60' : 'text-muted'}`}>This message was deleted.</p> : null}
                      {m.extra?.reply_to && !m.extra.deleted ? (
                        <Quote
                          {...quoteOf(answered, open.participant_name)}
                          out={out}
                          onGo={answered ? () => {
                            const el = scroller.current?.querySelector(`[data-message="${answered.id}"]`);
                            el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                            el?.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 900 });
                          } : null}
                        />
                      ) : null}
                      {m.body && !wa ? <p className="whitespace-pre-wrap break-words"><Highlight text={m.body} term={term} /></p> : null}
                      {(m.attachments ?? []).map((a, k) =>
                        a?.type && !a.url ? (
                          <ChatFileView key={a.media_id ?? k} messageId={m.id} file={a} />
                        ) : a?.url ? (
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
                      <div className={m.extra?.choices?.length ? 'relative' : 'contents'}>
                      {m.body && wa ? (
                        // The time sits at the end of the last line; the hidden copy keeps room for it.
                        <p className={`whitespace-pre-wrap break-words ${m.attachments?.length ? 'px-1.5 pt-1 pb-0.5' : ''}`}>
                          <Highlight text={m.body} term={term} />
                          <span className="invisible ml-2 inline-block select-none text-[11px]" aria-hidden="true">{stamp}</span>
                        </p>
                      ) : null}
                      {wa ? (
                        <p className={`text-[11px] leading-none ${
                          pic ? 'pointer-events-none absolute right-2 bottom-2 rounded-full bg-black/55 px-2 py-1 text-white [--wa-tick:#7fd3ff]'
                            : sticker ? 'ml-auto w-fit rounded-full bg-[var(--wa-in)] px-2 py-1 text-[var(--wa-quiet)]'
                              : m.body ? `absolute text-[var(--wa-quiet)] ${m.extra?.choices?.length ? 'right-0 bottom-0' : 'right-2 bottom-1.5'}`
                                : `text-right text-[var(--wa-quiet)] ${m.attachments?.length ? 'px-1.5 py-1' : 'pt-1'}`}`}>
                          {stamp}
                        </p>
                      ) : !joinNext || m.status === 'pending' ? (
                        <p className={`mt-0.5 text-[10px] ${out ? 'text-right text-[#0b1220]/60' : 'text-faint'}`}>
                          {clock(m.sent_at)}
                          {out && m.status === 'pending' ? ' · sending…' : ''}
                        </p>
                      ) : null}
                      </div>
                      {wa && m.extra?.choices?.length && !m.extra.deleted ? <ChoiceRows titles={m.extra.choices} className={m.attachments?.length ? '-mx-1 -mb-1' : undefined} /> : null}
                    </div>
                    {out ? null : actions}
                  </div>
                  <Reactions extra={m.extra} out={out} />
                  {reacting === m.id && actions ? <MessageMenu now={m.extra?.reaction_out} out={out} onPick={reactable ? (e) => void react(m, e) : undefined} onReply={quotable ? () => reply(m) : undefined} onClose={() => setReacting(null)} /> : null}
                  {m.extra?.reaction_error ? <p className="mt-1 w-fit rounded-xl bg-card px-2.5 py-1 text-xs text-[#9F2F2D] dark:text-[#f2a8a8]">Reaction not sent. {m.extra.reaction_error}</p> : null}
                  {failed ? <p className={`mt-1 ml-auto max-w-[82%] text-right text-xs text-[#9F2F2D] sm:max-w-[68%] dark:text-[#f2a8a8] ${wa ? 'w-fit rounded-xl bg-card px-2.5 py-1' : ''}`}>Not sent. {m.error || 'Try again.'}</p> : null}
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
          className={wa ? 'border-t border-line bg-[var(--wa-bar)] px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[var(--wa-text)] sm:px-3 lg:pb-3' : paneFoot}
        >
          {closed ? (
            <div className="flex items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-[13px] text-soft">
              <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="min-w-0 flex-1">{canTemplate ? 'More than 24 hours since they wrote. Until they write again, only a template can go out.' : closed}</p>
              {canTemplate ? <button type="button" onClick={() => setTemplates(true)} className="shrink-0 rounded-full bg-[var(--wa-green)] px-3.5 py-2 text-xs font-bold text-white transition hover:brightness-110 dark:text-[#06140c]">Send a template</button> : null}
              {off && crm ? <Link href="/crm/whatsapp" className="shrink-0 rounded-full bg-card px-3 py-1.5 text-xs font-bold text-ink">Open WhatsApp</Link> : null}
            </div>
          ) : (
          <>
          {until ? <p className={`mb-1.5 text-[11px] ${wa ? 'px-3 text-[var(--wa-quiet)]' : 'px-1 text-muted'}`}>{until}</p> : null}
          {wa && replying ? <ReplyRow {...quoteOf(replying, open.participant_name)} busy={busy} onRemove={() => { setReplying(null); input.current?.focus(); }} /> : null}
          {wa && file ? <PickedFileRow file={file} busy={busy} onRemove={() => setFile(null)} /> : null}
          <div className={wa ? 'flex items-end gap-1.5' : 'flex items-end gap-2 rounded-2xl border border-line bg-paper py-1.5 pr-1.5 pl-3.5 transition focus-within:border-accent'}>
          <div className={wa ? 'flex min-w-0 flex-1 items-end rounded-[24px] bg-[var(--wa-field)] p-0.5 pr-3' : 'contents'}>
            {wa ? (
              <>
                <AttachMenu disabled={busy} onPick={(f) => void pick(f)} onTemplate={canTemplate ? () => setTemplates(true) : undefined} />
                <EmojiButton
                  align="top"
                  className="mr-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-[var(--wa-quiet)] transition hover:bg-black/[0.06] hover:text-[var(--wa-text)] dark:hover:bg-white/10 [&_svg]:h-5 [&_svg]:w-5"
                  onPick={(e) => setDraft(insertAtCaret(input.current, e) ?? draft + e)}
                />
              </>
            ) : null}
            <textarea
              ref={input}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                } else if (e.key === 'Escape' && replying) setReplying(null);
              }}
              onPaste={(e) => {
                const f = wa && !busy ? e.clipboardData.files[0] : undefined;
                if (!f) return;
                e.preventDefault();
                void pick(f);
              }}
              rows={1}
              maxLength={wa ? (file ? CAPTION_MAX : 4096) : undefined}
              disabled={file?.kind === 'audio'}
              placeholder={file ? (file.kind === 'audio' ? 'Audio goes without words' : 'Add a caption') : wa ? 'Type a message' : `Message as ${sendAs}…`}
              aria-label="Message text"
              className={wa ? `${composerText} !py-2 !leading-6 placeholder:!text-[var(--wa-quiet)] lg:!text-[15px]` : composerText}
            />
            </div>
            <button
              type="submit"
              disabled={busy || (!draft.trim() && !file)}
              className={`grid shrink-0 place-items-center rounded-full transition disabled:opacity-40 ${wa ? 'h-11 w-11 bg-[var(--wa-green)] text-white hover:brightness-110' : 'h-8 w-8 bg-accent text-[#0b1220] hover:bg-accent-bright'}`}
              aria-label="Send message"
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className={wa ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />}
            </button>
          </div>
          </>
          )}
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
        tall={!!tools}
        aside={wideCard ? cardPane : undefined}
      />
      {templates && open ? <SendTemplate conversationId={open.id} onClose={() => setTemplates(false)} onSent={(text) => void templateSent(open.id, text)} /> : null}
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
