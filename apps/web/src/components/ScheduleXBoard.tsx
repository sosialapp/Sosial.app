'use client';

// The calendar: week and day are the hour-slot board (components/calendar),
// month is a ruled wall calendar, plus year, list and the channels board.
// Everything here is drawn by the app itself, no calendar library.
import { navMessages } from '@/lib/i18n/nav';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react';
import type { TouchEvent as ReactTouchEvent } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import SafeImg from '@/components/SafeImg';
import StatusIcon from '@/components/StatusIcon';
import CancelPostDialog, { canCancel } from '@/components/CancelPostDialog';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Pencil, Plus, Send, SlidersHorizontal, Trash2, X } from '@/components/icons';
import SlotBoard from '@/components/calendar/SlotBoard';
import { OwnTexts } from '@/components/ChannelTexts';
import { byHour, composeHref, createAtFor, hourLabel } from '@/lib/calendarSlots';
import type { ConnectedChannel, MediaAssetRow, PostWithTargets } from '@/lib/types';
import ChannelAvatar, { ChannelAvatarStack } from '@/components/ChannelAvatar';
import { channelAvatar } from '@/lib/channelAvatar';
import { createClient } from '@/lib/supabase/client';
import { moveTargetChannel, publishPostNow, rescheduleChannels, reschedulePost } from '@/lib/posts';
import { checkCompatibility } from '@/lib/compat';
import { chainPartsByChain, isChainHead, threadCount } from '@/lib/chains';
import { primaryTarget } from '@/lib/postTargets';
import { readyTarget } from '@/lib/substack';
import OneTapDialog, { oneTapOf, startOneTap, type OneTap } from '@/components/OneTapPost';
import { queueTooSoon } from '@/lib/queue';
import {
  addDays,
  addMonths,
  dayKey,
  formatDateTime,
  formatTime,
  monthMatrix,
} from '@/lib/format';
import { POST_STATUS_META, providerMeta } from '@/lib/providers';
import { imageThumb, THUMB_WIDTHS } from '@/lib/media';
import { useLocale, useMessages, useT } from '@/lib/i18n/client';
import { cancelPostMessages } from '@/lib/i18n/cancelPost';
import { fill } from '@/lib/i18n/locales';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import SegmentedPills from '@/components/ui/segmented-pills';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

function snippet(p: PostWithTargets): string {
  const text = (p.title || p.body || 'Untitled').replace(/\s+/g, ' ').trim();
  return text.length > 68 ? `${text.slice(0, 68)}…` : text;
}

/** Provider → card edge colour. Cards themselves stay on the neutral surface;
 *  the brand hue is a 3px rail (time grid) or a 6px dot (month chips), which
 *  keeps a busy month readable instead of a wall of pastel blocks. Monochrome
 *  brands point at the ink token so they flip with the theme. */
const EVENT_ACCENT: Record<string, string> = {
  facebook: '#1877F2',
  instagram: '#D6249F',
  threads: 'var(--color-ink)',
  tiktok: 'var(--color-ink)',
  x: 'var(--color-ink)',
  bluesky: '#0A7AFF',
  linkedin: '#0A66C2',
  mastodon: '#6364FF',
  pinterest: '#E60023',
  youtube: '#FF0000',
  telegram: '#229ED9',
  discord: '#5865F2',
  wordpress: '#21759B',
  devto: 'var(--color-ink)',
  hashnode: '#2962FF',
  ghost: 'var(--color-ink)',
  vk: '#0077FF',
  gmb: '#4285F4',
  substack: '#FF6719',
};
const accentOf = (provider: string | undefined): string =>
  (provider && EVENT_ACCENT[provider]) || 'var(--color-ink)';

/** Channels board: each card is filled with its network's colour (white text on
 *  every one), like a wall of brand tiles. Monochrome brands get a fixed near-black
 *  so the card reads the same in light and dark themes. */
const CARD_FILL: Record<string, string> = {
  instagram: 'linear-gradient(135deg,#7B3FE4 0%,#D6249F 55%,#F77737 100%)',
  facebook: '#1877F2',
  threads: '#141414',
  tiktok: '#141414',
  x: '#141414',
  bluesky: '#0A7AFF',
  linkedin: '#0A66C2',
  mastodon: '#6364FF',
  pinterest: '#E60023',
  youtube: '#FF0000',
  telegram: '#229ED9',
  discord: '#5865F2',
  wordpress: '#21759B',
  devto: '#141414',
  hashnode: '#2962FF',
  ghost: '#15171A',
  vk: '#0077FF',
  gmb: '#4285F4',
  substack: '#E4550D',
};
const fillOf = (provider: string | undefined): string => (provider && CARD_FILL[provider]) || '#141414';

/** Status dot colours for the status filter list. */

const STATUS_OPTIONS = [
  'draft',
  'approval',
  'queued',
  'publishing',
  'sent',
  'partial',
  'failed',
] as const;

/** Local wall-clock parts of an ISO instant. */
function partsOf(iso: string | null): { h: number; m: number } {
  const d = iso ? new Date(iso) : new Date();
  return { h: d.getHours(), m: d.getMinutes() };
}

/** ISO instant for a day-key + wall time, in local time. */
function isoAt(key: string, h: number, m: number): string {
  const [y, mo, d] = key.split('-').map(Number);
  return new Date(y, mo - 1, d, h, m, 0, 0).toISOString();
}

/** HH:MM for <input type="time">. The format is always 24h on the wire; the
 *  browser renders it the way the reader expects (3:00 PM in en-US). */
function hhmm(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Post status → Schedule-X calendar id (drives the default chrome + colors). */
function statusCalendar(status: string): string {
  if (status === 'sent') return 'sent';
  if (status === 'failed') return 'failed';
  if (status === 'draft') return 'draft';
  if (status === 'approval') return 'approval';
  return 'queued';
}

/** True while today falls inside the viewed span, the hour band only
 *  means "now" then, so the wash stays off elsewhere. */
function todayInView(view: 'day' | 'week' | 'month', anchorKey: string): boolean {
  const today = dayKey(new Date());
  if (view === 'day') return anchorKey === today;
  if (view !== 'week') return false;
  // Monday-first week containing the anchor (matches firstDayOfWeek: 1).
  const [y, m, d] = anchorKey.split('-').map(Number);
  if (!y || !m || !d) return false;
  const a = new Date(y, m - 1, d);
  const mon = new Date(a);
  mon.setDate(a.getDate() - ((a.getDay() + 6) % 7));
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  return today >= dayKey(mon) && today <= dayKey(sun);
}

/** Translated status pill for a PostStatus, shared by the calendar surfaces. */
function statusMetaOf(status: PostWithTargets['status'], t: (k: string) => string) {
  const meta = POST_STATUS_META[status];
  const key: Record<string, string> = {
    draft: 'stDraft',
    approval: 'stApproval',
    queued: 'stQueued',
    publishing: 'stPublishing',
    sent: 'stSent',
    partial: 'stPartial',
    failed: 'stFailed',
  };
  return { ...meta, label: t(key[status] ?? 'stQueued') };
}

/** Time editor for the selected post (keyed by post so it resets). */
function TimeEditor({
  post,
  dayLabel,
  avatarOf,
  onSave,
  onSaveChannels,
  onPublish,
  onCancel,
  busy,
}: {
  post: PostWithTargets;
  dayLabel: string;
  avatarOf: (channelId: string) => string | undefined;
  onSave: (iso: string) => void;
  onSaveChannels: (times: { channelId: string; iso: string }[]) => void;
  onPublish: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const t = useMessages();
  const tc = useT(cancelPostMessages);
  const init = partsOf(post.scheduled_at);
  const [hh, setHh] = useState(init.h);
  const [mm, setMm] = useState(init.m);
  const targets = post.post_targets.filter((t) => t.status === 'queued' || t.status === 'pending');
  // Per-channel times, every channel can publish at its own instant.
  const [times, setTimes] = useState<Record<string, { h: number; m: number }>>(() =>
    Object.fromEntries(targets.map((t) => [t.channel_id, partsOf(t.scheduled_at)])),
  );
  const perChannel = targets.length > 1;
  // Everything else went out; only the person's own tap is missing.
  const onlyMyTap = targets.length === 0 && !!readyTarget(post.post_targets);

  const applyAll = (h: number, m: number) => onSave(isoAt(dayLabel, h, m));

  const savePerChannel = () => {
    onSaveChannels(
      targets.map((t) => {
        const v = times[t.channel_id] ?? partsOf(t.scheduled_at);
        return { channelId: t.channel_id, iso: isoAt(dayLabel, v.h, v.m) };
      }),
    );
  };

  return (
    <div className="mt-4 border-t border-line-soft bg-inherit pt-4">
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow">{t('calMoveTo')}</p>
        {post.status !== 'sent' ? (
          <Link
            href={`/post?edit=${post.id}`}
            className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-muted transition hover:text-ink"
          >
            {t('calEditPost')}
            <Pencil className="h-3 w-3" aria-hidden="true" />
          </Link>
        ) : null}
      </div>

      {perChannel ? (
        <>
          <p className="mt-2 text-[11px] text-muted">{t('calTimePerChannel')}</p>
          <div className="mt-1.5 divide-y divide-line-soft">
            {targets.map((tg) => {
              const meta = providerMeta(tg.provider);
              const v = times[tg.channel_id] ?? partsOf(tg.scheduled_at);
              return (
                <div key={tg.channel_id} className="flex items-center gap-2 py-1.5">
                  <ChannelAvatar provider={tg.provider} avatar={avatarOf(tg.channel_id)} size={20} />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{meta.label}</span>
                  <input
                    type="time"
                    value={hhmm(v.h, v.m)}
                    onChange={(e) => {
                      const [h, m] = e.target.value.split(':');
                      if (h === undefined || m === undefined) return;
                      setTimes((prev) => ({
                        ...prev,
                        [tg.channel_id]: { h: Number(h), m: Number(m) },
                      }));
                    }}
                    aria-label={fill(t('calHour'), { label: meta.label })}
                    className="field !h-9 !w-auto min-w-[7rem] shrink-0 !px-3 !py-0 !text-xs tabular-nums"
                  />
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="mt-2 flex items-center gap-2">
          <label className="shrink-0">
            <span className="sr-only">{t('calMoveTo')}</span>
            <input
              type="time"
              value={hhmm(hh, mm)}
              onChange={(e) => {
                const [h, m] = e.target.value.split(':');
                if (h === undefined || m === undefined) return;
                setHh(Number(h));
                setMm(Number(m));
              }}
              className="field !h-9 !w-auto min-w-[7.5rem] !px-3 !py-0 !text-sm tabular-nums"
            />
          </label>
          <Button className="!h-9 shrink-0 !px-3.5 !py-0 !text-xs" onClick={() => applyAll(hh, mm)} disabled={busy}>
            {t('calSetTime')}
          </Button>
        </div>
      )}

      {/* Stays in view while a small window scrolls. */}
      <div className="sticky bottom-0 z-10 -mx-5 mt-2 flex flex-wrap items-center gap-2 border-t border-line-soft bg-inherit px-5 pt-2.5 pb-2.5">
        {post.status !== 'sent' && post.status !== 'partial' && !onlyMyTap ? (
          <Button variant="outline" className="!h-9 !px-3.5 !py-0 !text-xs" onClick={onPublish} disabled={busy}>
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {t('cpPostNow')}
          </Button>
        ) : null}
        {canCancel(post) || post.status === 'draft' || post.status === 'failed' ? (
          <Button
            variant="outline"
            className="!h-9 !px-3.5 !py-0 !text-xs !text-[#9F2F2D] dark:!text-[#f2a8a8]"
            onClick={onCancel}
            disabled={busy}
          >
            {canCancel(post) ? <X className="h-3.5 w-3.5" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
            {tc(canCancel(post) ? 'cancel' : 'del')}
          </Button>
        ) : null}
        {perChannel ? (
          <Button className="ml-auto !h-9 !px-5 !py-0 !text-xs" title={t('calSaveTimes')} onClick={() => savePerChannel()} disabled={busy}>
            {t('hubSave')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type BoardView = 'day' | 'week' | 'month' | 'year' | 'list' | 'channels';

export default function ScheduleXBoard({
  posts,
  channels,
  initialView = 'week',
  initialAnchor,
  media = {},
  variant = 'page',
}: {
  posts: PostWithTargets[];
  channels: ConnectedChannel[];
  /** View from the route path (/calendar-month → month). The URL is the source of truth. */
  initialView?: BoardView;
  /** Day-key (YYYY-MM-DD) the calendar opens on, carried in ?d= across view switches. */
  initialAnchor?: string;
  /** Signed media per post id, for the thumbnail row on schedule cards. */
  media?: Record<string, MediaAssetRow[]>;
  /** 'page' = full calendar; 'mini' = bare week grid for embedding (dashboard). */
  variant?: 'page' | 'mini';
}) {
  const t = useMessages();
  const tn = useT(navMessages);
  const locale = useLocale();
  const router = useRouter();
  const [view, setView] = useState<BoardView>(initialView);
  const [anchor, setAnchor] = useState(() => {
    if (initialAnchor) {
      const [y, m, d] = initialAnchor.split('-').map(Number);
      if (y && m && d) return new Date(y, m - 1, d);
    }
    return new Date();
  });
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
  /** The open post's "Cancel post" question is showing. */
  const [cancelling, setCancelling] = useState(false);
  /** The post being finished on its network with one tap (Substack). */
  const [oneTap, setOneTap] = useState<OneTap | null>(null);
  const [selectedKey, setSelectedKey] = useState(() => dayKey(new Date()));
  const [err, setErr] = useState<string | null>(null);
  /** Null = all. Set = only these channel ids / statuses. */
  const [chanPick, setChanPick] = useState<string[] | null>(null);
  /** Disconnected accounts stay as 'revoked' rows so old posts keep their name
   *  and picture, but they get no column on the board and no filter button. */
  const shownChannels = useMemo(() => channels.filter((c) => c.status !== 'revoked'), [channels]);
  /** A picked channel that is disconnected while the page is open drops out. */
  const chanFilter = useMemo(() => {
    const kept = chanPick?.filter((id) => shownChannels.some((c) => c.id === id));
    return kept?.length ? kept : null;
  }, [chanPick, shownChannels]);
  const [statusFilter, setStatusFilter] = useState<string[] | null>(null);
  const [pending, startTransition] = useTransition();
  // Schedule-X renders client-side only (local timezone + Temporal).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Below md the time grid gives way to the phone agenda.
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  /** Avatar per channel for the identity tiles (brand disc fallback). */
  const avatarByChannel = useMemo(
    () => new Map(channels.map((c) => [c.id, channelAvatar(c.metadata)])),
    [channels],
  );
  const avatarOf = (channelId: string): string | undefined => avatarByChannel.get(channelId);
  const channelById = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  /** Real handle only, never numeric ids, URLs or site names. */
  const cleanHandle = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const t = raw.trim().replace(/^@+/, '');
    if (!t || t.includes('://') || /[:\s/\\]/.test(t)) return null;
    if (/^\d+$/.test(t)) return null;
    if (t.length > 64) return null;
    return `@${t}`;
  };

  /** Every account a post goes out on, once each (picture + channel logo). */
  const accountsOf = (p: PostWithTargets): { provider: string; avatar?: string }[] => {
    const seen = new Set<string>();
    return p.post_targets.flatMap((tg) => {
      if (seen.has(tg.channel_id)) return [];
      seen.add(tg.channel_id);
      return [{ provider: tg.provider, avatar: avatarOf(tg.channel_id) }];
    });
  };

  /** Chain parts grouped by chain_id, only the head renders anywhere. */
  const chainParts = useMemo(() => chainPartsByChain(posts), [posts]);
  /** Chain size: sibling rows, or the worker thread length for collapsed chains. */
  const partCount = (p: PostWithTargets): number => threadCount(p, chainParts);
  const isHead = (p: PostWithTargets): boolean => isChainHead(p, chainParts);

  /** Display set: full posts drive chains/actions, this drives what renders. */
  const visiblePosts = useMemo(
    () =>
      posts.filter((p) => {
        if (
          chanFilter &&
          !p.post_targets.some((t) => chanFilter.includes(t.channel_id))
        )
          return false;
        if (statusFilter && !statusFilter.includes(p.status)) return false;
        return true;
      }),
    [posts, chanFilter, statusFilter],
  );

  /** Channel rail: the first pick narrows to that channel, later picks add
   *  or drop channels; nothing left (or everything) means all again. */
  const pickChan = (id: string) => {
    if (!chanFilter) return setChanPick([id]);
    const next = chanFilter.includes(id) ? chanFilter.filter((x) => x !== id) : [...chanFilter, id];
    setChanPick(next.length === 0 || next.length === shownChannels.length ? null : next);
  };

  const toggleStatus = (s: string) => {
    setStatusFilter((prev) => {
      const cur = prev ?? [...STATUS_OPTIONS];
      const next = cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s];
      return next.length === 0 || next.length === STATUS_OPTIONS.length ? null : next;
    });
  };

  const byDay = useMemo(() => {
    const m = new Map<string, PostWithTargets[]>();
    for (const p of visiblePosts) {
      if (!p.scheduled_at) continue;
      if (!isHead(p)) continue;
      const k = dayKey(new Date(p.scheduled_at));
      const arr = m.get(k) ?? [];
      arr.push(p);
      m.set(k, arr);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => (a.scheduled_at ?? '').localeCompare(b.scheduled_at ?? ''));
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visiblePosts, chainParts]);

  const selectedPost = posts.find((p) => p.id === selectedPostId) ?? null;

  /*
   * The post popup shows its media whole: measure what the dialog's cap
   * (88dvh phone / 90vh desktop) leaves after the header, text and time
   * editor, and give the media exactly that. CSS alone can't: the dialog only
   * has a max-height, so a percentage cap on the image never resolves, the
   * image renders full size and the box crops it. On a small window the media
   * stops at 120px and the dialog scrolls, so nothing sits on top of the times.
   */
  const dialogRef = useRef<HTMLDivElement>(null);
  const mediaBoxRef = useRef<HTMLDivElement>(null);
  const [mediaRoom, setMediaRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!selectedPostId) return;
    const measure = () => {
      const dlg = dialogRef.current;
      const box = mediaBoxRef.current;
      if (!dlg || !box) return;
      const cap = window.innerHeight * (window.innerWidth >= 640 ? 0.9 : 0.88);
      // Everything in the dialog except the media box (its padding included).
      const others = dlg.scrollHeight - box.offsetHeight;
      setMediaRoom(Math.max(120, Math.floor(cap - others - 4)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (dialogRef.current) {
      for (const el of Array.from(dialogRef.current.children)) if (el !== mediaBoxRef.current) ro.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [selectedPostId]);

  /** All parts that move as one: the post alone, or its whole chain. */
  function chainOf(id: string): PostWithTargets[] {
    const post = posts.find((p) => p.id === id);
    if (!post) return [];
    return post.chain_id ? (chainParts.get(post.chain_id) ?? [post]) : [post];
  }

  /** Retime the head to `iso`, shifting every part by the same delta so chain gaps survive. */
  async function retime(id: string, iso: string) {
    const parts = chainOf(id);
    const head = parts.find((p) => p.id === id) ?? parts[0];
    if (!head) return;
    const delta = new Date(iso).getTime() - new Date(head.scheduled_at ?? iso).getTime();
    const moves = parts.map((part) => ({
      id: part.id,
      iso: new Date(new Date(part.scheduled_at ?? iso).getTime() + delta).toISOString(),
    }));
    // Pre-validate everything: a chain never half-moves.
    if (moves.some((m) => queueTooSoon(m.iso))) {
      setErr(t('leadTime'));
      return;
    }
    setErr(null);
    try {
      const sb = createClient();
      await Promise.all(moves.map((m) => reschedulePost(sb, m.id, m.iso)));
      startTransition(() => router.refresh());
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('calErrResched'));
    }
  }

  async function persistChannels(times: { channelId: string; iso: string }[]) {
    if (!selectedPostId) return;
    setErr(null);
    try {
      const sb = createClient();
      await rescheduleChannels(sb, selectedPostId, times);
      startTransition(() => router.refresh());
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('calErrTimes'));
    }
  }

  async function publishNow() {
    if (!selectedPostId) return;
    setErr(null);
    try {
      const sb = createClient();
      await publishPostNow(sb, selectedPostId);
      startTransition(() => router.refresh());
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('calErrQueue'));
    }
  }


  const title =
    view === 'day'
      ? anchor.toLocaleDateString(locale, { month: 'long', day: 'numeric', year: 'numeric' })
      : anchor.toLocaleDateString(locale, { month: 'long', year: 'numeric' });

  // Muted period line under the title: the exact span the current view covers.
  const rangeLabel = (() => {
    const fmt = (d: Date) => d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    if (view === 'week' || view === 'channels') {
      const start = addDays(anchor, -((anchor.getDay() + 6) % 7)); // Monday start
      const end = addDays(start, 6);
      return `${fmt(start)} – ${fmt(end)}, ${end.getFullYear()}`;
    }
    if (view === 'list') {
      const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
      return `${fmt(start)} – ${fmt(addDays(start, 13))}`;
    }
    if (view === 'day') return anchor.toLocaleDateString(locale, { weekday: 'long' });
    return null;
  })();

  const stepPrev = () => {
    if (view === 'month') setAnchor(addMonths(anchor, -1));
    else if (view === 'week' || view === 'channels') setAnchor(addDays(anchor, -7));
    else if (view === 'day') setAnchor(addDays(anchor, -1));
    else if (view === 'list') setAnchor(addDays(anchor, -14));
    else setAnchor(addMonths(anchor, -12));
  };
  const stepNext = () => {
    if (view === 'month') setAnchor(addMonths(anchor, 1));
    else if (view === 'week' || view === 'channels') setAnchor(addDays(anchor, 7));
    else if (view === 'day') setAnchor(addDays(anchor, 1));
    else if (view === 'list') setAnchor(addDays(anchor, 14));
    else setAnchor(addMonths(anchor, 12));
  };
  const stepToday = () => {
    const now = new Date();
    setAnchor(now);
    setSelectedKey(dayKey(now));
  };

  /** Switch views instantly in-page, the posts are already in memory, so
   *  just remount the calendar instead of a full page load. The URL is
   *  replaced (never pushed) so refresh and bookmarks still land on the
   *  right view; the per-view routes remain as entry points. */
  const goView = (next: BoardView, at: Date = anchor) => {
    if (next === view && at === anchor) return;
    setView(next);
    const d = dayKey(at);
    const path =
      next === 'month'
        ? '/calendar-month'
        : next === 'day'
          ? '/calendar-day'
          : next === 'year'
            ? '/calendar-year'
            : next === 'list'
              ? '/calendar-list'
              : next === 'channels'
                ? '/calendar-channels'
                : '/calendar';
    window.history.replaceState(null, '', `${path}?d=${d}`);
  };

  /** On the switch; the rest wait in the filter menu. */
  const MAIN_VIEWS: BoardView[] = ['day', 'week', 'month', 'list'];
  const VIEW_TABS: { id: BoardView; key: string }[] = [
    { id: 'day', key: 'calDay' },
    { id: 'week', key: 'calWeek' },
    { id: 'month', key: 'calMonth' },
    { id: 'year', key: 'calYear' },
    { id: 'list', key: 'calList' },
    { id: 'channels', key: 'calChannels' },
  ];

  const todayKey = dayKey(new Date());

  /** The middle stepper pill names the period it sits on, in the calendar's
   *  own unit ("Today" / "This week" / "October" / "2025"). Stepping the
   *  chevrons moves it; clicking it always jumps back to today's period. */
  const pill = (() => {
    const now = new Date();
    const fmt = (d: Date) => d.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
    if (view === 'day') {
      return todayInView('day', dayKey(anchor)) ? t('today') : fmt(anchor);
    }
    if (view === 'week' || view === 'channels') {
      if (todayInView('week', dayKey(anchor))) return t('thisWeek');
      const start = addDays(anchor, -((anchor.getDay() + 6) % 7));
      return `${fmt(start)} – ${fmt(addDays(start, 6))}`;
    }
    if (view === 'month') {
      const current =
        anchor.getFullYear() === now.getFullYear() && anchor.getMonth() === now.getMonth();
      return current ? t('thisMonth') : anchor.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    }
    if (view === 'year') {
      return anchor.getFullYear() === now.getFullYear()
        ? t('thisYear')
        : String(anchor.getFullYear());
    }
    const base = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    const inWindow = todayKey >= dayKey(base) && todayKey <= dayKey(addDays(base, 13));
    return inWindow ? t('today') : `${fmt(base)} – ${fmt(addDays(base, 13))}`;
  })();

  /** Year view: posts per month for the anchor year (drives the count pills). */
  const yearCounts = useMemo(() => {
    const y = anchor.getFullYear();
    const counts = Array.from({ length: 12 }, () => 0);
    byDay.forEach((items, k) => {
      const [yy, mm] = k.split('-').map(Number);
      if (yy === y && mm >= 1 && mm <= 12) counts[mm - 1] += items.length;
    });
    return counts;
  }, [byDay, anchor]);

  /** List view: 14-day window from the anchor, days with posts only. */
  const listDays = useMemo(() => {
    const base = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    const days: { key: string; date: Date; items: PostWithTargets[] }[] = [];
    for (let i = 0; i < 14; i++) {
      const d = addDays(base, i);
      const items = byDay.get(dayKey(d)) ?? [];
      if (items.length) days.push({ key: dayKey(d), date: d, items });
    }
    return days;
  }, [anchor, byDay]);

  /** List view: visible drafts with no date yet. */
  const undatedVisible = useMemo(
    () => visiblePosts.filter((p) => !p.scheduled_at && isHead(p)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visiblePosts, chainParts],
  );

  const dayLabelFor = (d: Date, k: string): string => {
    const date = d.toLocaleDateString(locale, { day: 'numeric', month: 'long' });
    if (k === todayKey) return fill(t('calTodayDate'), { date });
    if (k === dayKey(addDays(new Date(), 1))) return fill(t('calTomorrowDate'), { date });
    return d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const authorLine = (p: PostWithTargets): { name: string; handle: string | null; provider: string } => {
    const t0 = primaryTarget(p);
    const provider = t0?.provider ?? 'x';
    const ch = t0 ? channelById.get(t0.channel_id) : undefined;
    return {
      name: ch?.display_name?.trim() || providerMeta(provider).label,
      handle: cleanHandle(ch?.handle),
      provider,
    };
  };

  /** One list row: time · account · text · status. Opens the same popup. */
  const listRow = (p: PostWithTargets, k: string, timeText: string, timeFaint?: boolean) => {
    const t0 = primaryTarget(p);
    const a = authorLine(p);
    const st = statusMetaOf(p.status, t);
    return (
      <button
        key={p.id}
        type="button"
        onClick={() => {
          setSelectedKey(k);
          setSelectedPostId(p.id);
        }}
        className={`flex w-full items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-left transition ${
          selectedPostId === p.id
            ? 'border-ink/25 ring-1 ring-accent'
            : 'border-line hover:border-ink/20 hover:bg-paper-dim/40'
        }`}
      >
        <span
          className={`w-14 shrink-0 text-xs font-medium tabular-nums ${timeFaint ? 'text-faint' : 'text-ink'}`}
        >
          {timeText}
        </span>
        <span className="h-8 w-px shrink-0 bg-line" aria-hidden="true" />
        {t0 ? (
          <ChannelAvatar provider={t0.provider} avatar={avatarOf(t0.channel_id)} size={22} />
        ) : null}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-snug">{snippet(p)}</span>
          <span className="mt-0.5 block truncate text-xs text-muted">
            {a.handle ? `${a.handle} · ` : ''}
            {a.name}
            {partCount(p) > 1 ? ` · ${fill(t('sxThreadN'), { n: partCount(p) })}` : ''}
          </span>
        </span>
        <Badge className={`${st.className} hidden shrink-0 sm:inline-flex`}>{st.label}</Badge>
      </button>
    );
  };

  /* ----------------------- shared bits for new surfaces ----------------------- */

  /** Monday of the anchor's week and its seven days. */
  const weekDays = useMemo(() => {
    const mon = addDays(anchor, -((anchor.getDay() + 6) % 7));
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }, [anchor]);

  const openPost = (p: PostWithTargets) => {
    if (p.scheduled_at) setSelectedKey(dayKey(new Date(p.scheduled_at)));
    setSelectedPostId(p.id);
  };

  /** Slot drop: the post (and its chain) to an exact new instant. */
  const moveTo = (id: string, iso: string) => {
    const p = posts.find((x) => x.id === id);
    if (!p || (p.scheduled_at && new Date(p.scheduled_at).getTime() === new Date(iso).getTime())) return;
    void retime(id, iso);
  };

  /** Every account a post goes to, with its display name (slot preview). */
  const namedAccountsOf = (p: PostWithTargets) => {
    const seen = new Set<string>();
    return p.post_targets.flatMap((tg) => {
      if (seen.has(tg.channel_id)) return [];
      seen.add(tg.channel_id);
      const ch = channelById.get(tg.channel_id);
      return [{ provider: tg.provider, avatar: avatarOf(tg.channel_id), name: ch?.display_name?.trim() || providerMeta(tg.provider).label }];
    });
  };

  /** First media of a post as a thumbnail URL ('' when it has none). */
  const thumbOf = (p: PostWithTargets, size: 'xs' | 'md'): string => {
    const m = (media[p.id] ?? [])[0];
    if (!m) return '';
    if (m.kind === 'image' && m.signed_url) return imageThumb(m.signed_url, THUMB_WIDTHS[size]) ?? '';
    return m.thumb_url ?? '';
  };

  /** Posts the current filters leave on the calendar. */
  const shownCount = useMemo(() => {
    let n = 0;
    for (const items of byDay.values()) n += items.length;
    return n;
  }, [byDay]);

  /** Composer time for a new post on a whole day (month cell, phone agenda):
   *  9 AM for a day ahead, the next free slot today, none for a past day. */
  const createAtDay = (key: string): string | null => {
    if (key < todayKey) return null;
    if (key > todayKey) return createAtFor(key, 9);
    for (let h = new Date().getHours(); h < 24; h++) {
      const at = createAtFor(key, h);
      if (at) return at;
    }
    return null;
  };

  /** Drop on another day: same wall-clock time, new date (whole chain moves). */
  const moveToDay = (id: string, key: string) => {
    const p = posts.find((x) => x.id === id);
    if (!p?.scheduled_at || dayKey(new Date(p.scheduled_at)) === key) return;
    const { h, m } = partsOf(p.scheduled_at);
    void retime(id, isoAt(key, h, m));
  };

  /** Compact post card used by the phone agenda, sidebar and dashboard week. */
  const postChip = (p: PostWithTargets, opts: { compact?: boolean; draggable?: boolean } = {}) => {
    const t0 = primaryTarget(p);
    const thumb = (media[p.id] ?? [])[0];
    const thumbSrc = thumb
      ? thumb.kind === 'image' && thumb.signed_url
        ? imageThumb(thumb.signed_url, THUMB_WIDTHS.xs)
        : (thumb.thumb_url ?? '')
      : '';
    const canDrag = !!opts.draggable && p.status !== 'sent' && p.status !== 'partial';
    return (
      <button
        key={p.id}
        type="button"
        draggable={canDrag}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/sosial-post', p.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onClick={() => openPost(p)}
        className={`group relative flex w-full items-start gap-2 overflow-hidden rounded-xl border border-line bg-card text-left transition hover:border-ink/20 hover:shadow-[0_2px_10px_rgba(28,26,20,0.08)] ${
          opts.compact ? 'p-2' : 'p-2.5'
        } ${canDrag ? 'cursor-grab active:cursor-grabbing' : ''}`}
        style={{ boxShadow: `inset 3px 0 0 ${accentOf(t0?.provider)}` }}
      >
        {t0 ? <ChannelAvatar provider={t0.provider} avatar={avatarOf(t0.channel_id)} size={opts.compact ? 18 : 22} /> : null}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold tabular-nums text-ink">{formatTime(p.scheduled_at)}</span>
            <StatusIcon status={p.status} className="h-3 w-3" />
            {partCount(p) > 1 ? (
              <span className="text-[10px] text-faint">{fill(t('sxThreadN'), { n: partCount(p) })}</span>
            ) : null}
          </span>
          <span className={`mt-0.5 block text-xs leading-snug text-soft ${opts.compact ? 'line-clamp-2' : 'line-clamp-3'}`}>
            {snippet(p)}
          </span>
        </span>
        {thumbSrc ? (
          <SafeImg
            src={thumbSrc}
            alt=""
            loading="lazy"
            className={`shrink-0 rounded-lg object-cover ${opts.compact ? 'h-8 w-8' : 'h-10 w-10'}`}
          />
        ) : null}
      </button>
    );
  };

  const oneTapDialog = oneTap ? (
    <OneTapDialog
      post={oneTap}
      onClose={() => setOneTap(null)}
      onSettled={() => {
        setOneTap(null);
        setSelectedPostId(null);
        startTransition(() => router.refresh());
      }}
    />
  ) : null;

  /** Post details: centered dialog on desktop, bottom sheet on a phone. */
  const detailsPortal =
    selectedPost && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label={t('calDetails')}
          >
            <button
              type="button"
              aria-label={t('close')}
              onClick={() => setSelectedPostId(null)}
              className="absolute inset-0 cursor-default bg-black/40 backdrop-blur-[2px]"
            />
            <div ref={dialogRef} className="relative flex max-h-[88dvh] w-full flex-col overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-3xl border border-line bg-card px-5 pt-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-2xl sm:max-h-[90vh] sm:max-w-md sm:rounded-2xl sm:pt-5">
              <span className="mx-auto mb-3 block h-1 w-10 rounded-full bg-line sm:hidden" aria-hidden="true" />
              <div className="mb-3 flex items-center justify-between gap-2">
              <p className="eyebrow">
                {fill(t('calPostEyebrow'), { key: selectedKey })}
                {partCount(selectedPost) > 1 ? fill(t('calThreadOf'), { n: partCount(selectedPost) }) : ''}
              </p>
              <button
                type="button"
                onClick={() => setSelectedPostId(null)}
                aria-label={t('calCloseDetails')}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-medium text-muted transition hover:bg-paper-dim hover:text-ink"
              >
                ✕
              </button>
            </div>
            {partCount(selectedPost) > 1 ? (
              <p className="mb-2 text-xs text-muted">
                {t('calThreadNote')}
              </p>
            ) : null}
            {/* The post: every account it goes to, when, the text, then the
                media whole (fitted, never cropped). */}
            {(() => {
              const p = selectedPost;
              const seen = new Set<string>();
              const who = p.post_targets.flatMap((tg) => {
                if (seen.has(tg.channel_id)) return [];
                seen.add(tg.channel_id);
                const ch = channelById.get(tg.channel_id);
                return [{
                  provider: tg.provider,
                  avatar: avatarOf(tg.channel_id),
                  name: ch?.display_name?.trim() || providerMeta(tg.provider).label,
                }];
              });
              const names = who.length === 0 ? 'Sosial' : who.length === 1 ? who[0].name : `${who[0].name} +${who.length - 1}`;
              const at = p.sent_at ?? p.scheduled_at;
              const st = statusMetaOf(p.status, t);
              const items = (media[p.id] ?? [])
                .map((m) => ({
                  id: m.id,
                  kind: m.kind,
                  src:
                    m.kind === 'video'
                      ? (m.signed_url ?? '')
                      : m.signed_url
                        ? (imageThumb(m.signed_url, THUMB_WIDTHS.lg) ?? '')
                        : (m.thumb_url ?? ''),
                  poster: m.thumb_url ?? undefined,
                }))
                .filter((m) => m.src);
              const text = (p.body || p.title || '').trim();
              return (
                <div className="flex shrink-0 flex-col gap-3">
                  <div className="flex shrink-0 items-center gap-3">
                    {who.length ? <ChannelAvatarStack accounts={who} size={32} max={6} ring="card" /> : null}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-ink" title={who.map((w) => w.name).join(', ')}>{names}</p>
                      <p className="truncate text-xs text-muted">{at ? formatDateTime(at) : t('noTextMedia')}</p>
                    </div>
                    <Badge className={`${st.className} shrink-0`}>{readyTarget(p.post_targets) ? t('stReady') : st.label}</Badge>
                  </div>
                  {p.title && p.body && !p.body.trim().startsWith(p.title.trim()) ? (
                    <p className="shrink-0 text-[15px] font-extrabold leading-snug text-ink">{p.title}</p>
                  ) : null}
                  {text ? (
                    <p className="max-h-[14vh] shrink-0 overflow-y-auto [@media(min-height:860px)]:max-h-[20vh] whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink">
                      {p.body || p.title}
                    </p>
                  ) : (
                    <p className="shrink-0 text-sm text-muted">{t('noTextMedia')}</p>
                  )}
                  <div className="max-h-[24vh] shrink-0 overflow-y-auto empty:hidden">
                    <OwnTexts post={p} open />
                  </div>
                  {items.length ? (
                    <div ref={mediaBoxRef} className="flex shrink-0 flex-col gap-2">
                      {items.map((m) => (
                        <div key={m.id} className="flex items-center justify-center rounded-xl bg-surface">
                          {m.kind === 'video' ? (
                            <video
                              src={m.src}
                              poster={m.poster}
                              controls
                              muted
                              autoPlay
                              loop
                              playsInline
                              style={mediaRoom ? { maxHeight: Math.floor((mediaRoom - 8 * (items.length - 1)) / items.length) } : { maxHeight: '40vh' }}
                              className="block h-auto w-auto max-w-full rounded-xl object-contain"
                            />
                          ) : (
                            <SafeImg
                              src={m.src}
                              alt=""
                              style={mediaRoom ? { maxHeight: Math.floor((mediaRoom - 8 * (items.length - 1)) / items.length) } : { maxHeight: '40vh' }}
                              className="block h-auto w-auto max-w-full rounded-xl object-contain"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })()}
            {(() => {
              const o = oneTapOf(selectedPost, avatarOf);
              return o ? (
                <button
                  type="button"
                  onClick={() => setOneTap(startOneTap(o))}
                  className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition hover:opacity-90"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {fill(t('otPostOn'), { n: providerMeta(o.provider).label })}
                </button>
              ) : null;
            })()}
            {selectedPost.status === 'sent' ? null : (
              <TimeEditor
                key={selectedPost.id}
                post={selectedPost}
                dayLabel={selectedKey}
                avatarOf={avatarOf}
                onSave={(iso) => void retime(selectedPost.id, iso)}
                onSaveChannels={(times) => void persistChannels(times)}
                onPublish={() => void publishNow()}
                onCancel={() => setCancelling(true)}
                busy={pending}
              />
            )}
          </div>
          </div>,
          // Inside the theme scope so `.theme-dark` variables apply;
          // document.body would strand the panel outside dark mode.
          document.querySelector('[data-theme-root]') ?? document.body,
        )
      : null;

  /* ------------------------------ phone agenda ------------------------------ */

  // Below md the time grid has no room; Day/Week/Month become a date strip
  // (or compact month) with the chosen day's posts listed underneath.
  const agendaKey = (() => {
    if (view === 'month') {
      const [y, m] = selectedKey.split('-').map(Number);
      return y === anchor.getFullYear() && m === anchor.getMonth() + 1 ? selectedKey : dayKey(anchor);
    }
    if (view === 'day') return dayKey(anchor);
    return weekDays.some((d) => dayKey(d) === selectedKey) ? selectedKey : dayKey(weekDays[0]) <= todayKey && todayKey <= dayKey(weekDays[6]) ? todayKey : dayKey(weekDays[0]);
  })();
  const agendaItems = byDay.get(agendaKey) ?? [];
  const agendaDate = (() => {
    const [y, m, d] = agendaKey.split('-').map(Number);
    return new Date(y, m - 1, d);
  })();

  /**
   * Month as a real wall calendar: equal cells on a ruled grid, the date in
   * each corner, posts inside the day. Desktop cells hold up to three post
   * chips (drag one to another day to move it); the phone version is the
   * same grid with brand dots, and tapping a day lists it underneath.
   */
  const monthGrid = (compact: boolean) => {
    const cells = monthMatrix(anchor).flat();
    return (
      <div className="cal-lines overflow-hidden rounded-[22px] border border-line bg-card lg:rounded-[var(--radius-card)] lg:border-0">
        <div className="grid grid-cols-7 border-b border-line-soft">
          {Array.from({ length: 7 }, (_, wi) => {
            const d = new Date(2023, 0, 2 + wi); // 2023-01-02 is a Monday
            return (
              <span
                key={wi}
                className={`py-2.5 text-[10px] font-bold tracking-[0.14em] uppercase lg:text-xs lg:font-normal lg:tracking-normal lg:text-muted lg:normal-case ${wi >= 5 ? 'text-faint' : 'text-muted'} ${compact ? 'text-center' : 'px-2.5 text-left lg:px-3'}`}
              >
                {d.toLocaleDateString(locale, { weekday: compact ? 'narrow' : 'short' })}
              </span>
            );
          })}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((d, i) => {
            const k = dayKey(d);
            const inMonth = d.getMonth() === anchor.getMonth();
            const items = byDay.get(k) ?? [];
            const isT = k === todayKey;
            const edges = `${i % 7 === 6 ? '' : 'border-r'} ${i >= cells.length - 7 ? '' : 'border-b'} border-line-soft`;
            const past = k < todayKey;
            const createAt = createAtDay(k);
            const dateNum = (
              <span
                className={`grid h-6 min-w-6 place-items-center rounded-[8px] px-1 text-xs tabular-nums ${
                  isT ? 'bg-bolt font-medium text-on-accent' : inMonth && !past ? 'text-ink' : 'text-faint'
                }`}
              >
                {d.getDate()}
              </span>
            );

            if (compact) {
              const on = k === agendaKey;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSelectedKey(k)}
                  aria-pressed={on}
                  aria-label={`${d.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })}${items.length ? `, ${fill(t('calNPosts'), { n: items.length })}` : ''}`}
                  className={`relative flex h-14 flex-col items-center gap-1 pt-1 transition ${edges} ${
                    on ? 'bg-accent-soft' : i % 7 >= 5 || !inMonth ? 'bg-surface/40' : ''
                  } ${inMonth ? '' : 'opacity-50'}`}
                >
                  {on ? <span className="absolute inset-0 ring-2 ring-inset ring-ink" aria-hidden="true" /> : null}
                  {dateNum}
                  {items.length ? (
                    <span className="flex items-center gap-0.5" aria-hidden="true">
                      {items.slice(0, 3).map((p) => (
                        <BrandIcon
                          key={p.id}
                          provider={(primaryTarget(p)?.provider ?? 'instagram') as BrandProvider}
                          className="h-2.5 w-2.5"
                          badge={false}
                        />
                      ))}
                      {items.length > 3 ? <span className="text-[9px] font-bold leading-none text-muted">+</span> : null}
                    </span>
                  ) : null}
                </button>
              );
            }

            return (
              <div
                key={k}
                onDragOver={(e) => {
                  if (!past && e.dataTransfer.types.includes('text/sosial-post')) {
                    e.preventDefault();
                    e.currentTarget.dataset.over = '1';
                  }
                }}
                onDragLeave={(e) => {
                  delete e.currentTarget.dataset.over;
                }}
                onDrop={(e) => {
                  delete e.currentTarget.dataset.over;
                  if (past) return;
                  const id = e.dataTransfer.getData('text/sosial-post');
                  if (id) moveToDay(id, k);
                }}
                className={`group/day flex min-h-[128px] lg:min-h-[clamp(112px,14.6vh,168px)] min-w-0 flex-col gap-1 p-1.5 transition data-[over]:shadow-[inset_0_0_0_2px_var(--color-bolt-deep)] ${edges} ${
                  !inMonth ? 'cal-slot-past' : past ? 'cal-slot-past lg:!bg-transparent' : isT ? 'max-lg:bg-accent-soft/40' : d.getDay() % 6 === 0 ? 'max-lg:bg-surface/30' : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={inMonth ? '' : 'opacity-60'}>{dateNum}</span>
                  {items.length ? <span className="text-[10px] font-bold text-faint tabular-nums lg:hidden">{items.length}</span> : null}
                </div>
                {items.slice(0, 3).map((p) => {
                  const canDrag = p.status !== 'sent' && p.status !== 'partial';
                  return (
                    <button
                      key={p.id}
                      type="button"
                      draggable={canDrag}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/sosial-post', p.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onClick={() => openPost(p)}
                      title={`${formatTime(p.scheduled_at)} · ${snippet(p)}`}
                      data-st={statusCalendar(p.status)}
                      className={`sx-pill cal-ticket flex h-[24px] w-full min-w-0 items-center gap-1.5 rounded-[8px] border px-1 text-left lg:h-[26px] lg:px-1.5 ${
                        canDrag ? 'cursor-grab active:cursor-grabbing' : ''
                      } ${inMonth ? '' : 'opacity-60'}`}
                    >
                      <ChannelAvatarStack accounts={accountsOf(p)} size={15} max={2} ring="card" />
                      <span className="sx-pill-sub shrink-0 text-[10px] font-bold tabular-nums lg:hidden">{formatTime(p.scheduled_at)}</span>
                      <span className="sx-pill-text min-w-0 flex-1 truncate text-[11px] font-semibold lg:text-[11.5px]">{snippet(p)}</span>
                      <StatusIcon status={p.status} className="h-3 w-3 shrink-0 lg:hidden" />
                      {p.status === 'failed' || p.status === 'partial' || p.status === 'approval' ? (
                        <StatusIcon status={p.status} className="hidden h-3.5 w-3.5 shrink-0 lg:block" />
                      ) : (
                        <span className="sx-pill-sub hidden shrink-0 text-[10.5px] tabular-nums 2xl:block">{formatTime(p.scheduled_at)}</span>
                      )}
                    </button>
                  );
                })}
                {items.length > 3 ? (
                  <button
                    type="button"
                    onClick={() => {
                      // Open that day; the URL follows like any view switch.
                      setAnchor(d);
                      setSelectedKey(k);
                      setView('day');
                      window.history.replaceState(null, '', `/calendar-day?d=${k}`);
                    }}
                    className="rounded-md px-1.5 text-left text-[11px] font-bold text-muted transition hover:text-ink"
                  >
                    +{items.length - 3}
                  </button>
                ) : null}
                {createAt ? (
                  <Link
                    href={composeHref(createAt)}
                    aria-label={fill(t('calAddAt'), { time: d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }) })}
                    className={`cal-slot-add mt-auto flex items-center justify-center gap-1 rounded-[8px] text-[11px] font-bold text-ink opacity-0 transition focus-visible:opacity-100 group-hover/day:opacity-100 ${
                      items.length ? 'h-6' : 'min-h-[3.5rem] flex-1'
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {items.length ? null : formatTime(createAt)}
                  </Link>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  /** Phone: move the listed day by one, crossing weeks and months freely. */
  const agendaSwipe = useRef<{ x: number; y: number } | null>(null);
  const [agendaDir, setAgendaDir] = useState<'next' | 'prev' | null>(null);
  const pickAgendaDay = (d: Date) => {
    const k = dayKey(d);
    if (k === agendaKey) return;
    setAgendaDir(k > agendaKey ? 'next' : 'prev');
    setSelectedKey(k);
    setAnchor(d);
  };
  const onAgendaTouchStart = (e: ReactTouchEvent) => {
    const tt = e.touches[0];
    agendaSwipe.current = tt ? { x: tt.clientX, y: tt.clientY } : null;
  };
  const onAgendaTouchEnd = (e: ReactTouchEvent) => {
    const st = agendaSwipe.current;
    agendaSwipe.current = null;
    const tt = e.changedTouches[0];
    if (!st || !tt) return;
    const dx = tt.clientX - st.x;
    const dy = tt.clientY - st.y;
    if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) pickAgendaDay(addDays(agendaDate, dx < 0 ? 1 : -1));
  };
  const agendaHours = useMemo(() => {
    const m = byHour(agendaItems, (p) => p.scheduled_at);
    return [...m.entries()].sort((x, y) => x[0] - y[0]);
  }, [agendaItems]);
  const agendaCreateAt = createAtDay(agendaKey);
  const nowHourPhone = new Date().getHours();

  const phoneAgenda = (
    <div className="space-y-4" onTouchStart={onAgendaTouchStart} onTouchEnd={onAgendaTouchEnd}>
      {view === 'month' ? (
        monthGrid(true)
      ) : (
        <div className="grid grid-cols-7 gap-1 rounded-[20px] border border-line bg-card p-1.5">
          {(view === 'day' ? Array.from({ length: 7 }, (_, i) => addDays(anchor, i - ((anchor.getDay() + 6) % 7))) : weekDays).map((d) => {
            const k = dayKey(d);
            const on = k === agendaKey;
            const n = (byDay.get(k) ?? []).length;
            return (
              <button
                key={k}
                type="button"
                onClick={() => pickAgendaDay(d)}
                aria-pressed={on}
                aria-label={`${d.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })}${n ? `, ${fill(t('calNPosts'), { n })}` : ''}`}
                className={`flex flex-col items-center gap-1 rounded-[14px] py-2 transition active:scale-95 ${
                  on ? 'bg-ink text-bone' : k === todayKey ? 'bg-accent-soft text-ink' : k < todayKey ? 'text-faint' : 'text-soft'
                }`}
              >
                <span className={`text-[10px] font-bold uppercase ${on ? 'text-bone/70' : 'text-faint'}`}>
                  {d.toLocaleDateString(locale, { weekday: 'narrow' })}
                </span>
                <span className="font-display text-base leading-none font-extrabold tabular-nums">{d.getDate()}</span>
                <span className="flex h-1.5 items-center gap-0.5" aria-hidden="true">
                  {Array.from({ length: Math.min(n, 3) }, (_, i) => (
                    <span key={i} className={`h-1 w-1 rounded-full ${on ? 'bg-bolt' : 'bg-bolt-deep'}`} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      )}
      <section
        key={agendaKey}
        className={agendaDir === 'next' ? 'cal-swipe-next' : agendaDir === 'prev' ? 'cal-swipe-prev' : undefined}
      >
        <div className="mb-3 flex items-center justify-between gap-2 px-1">
          <h2 className="font-display text-[15px] font-bold tracking-tight">{dayLabelFor(agendaDate, agendaKey)}</h2>
          <span className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => pickAgendaDay(addDays(agendaDate, -1))}
              aria-label={t('calPrev')}
              className="grid h-8 w-8 place-items-center rounded-full text-muted transition active:bg-surface"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => pickAgendaDay(addDays(agendaDate, 1))}
              aria-label={t('calNext')}
              className="grid h-8 w-8 place-items-center rounded-full text-muted transition active:bg-surface"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </span>
        </div>
        {agendaItems.length ? (
          <ol className="space-y-3">
            {agendaHours.map(([h, items], i) => {
              const nowBefore =
                agendaKey === todayKey && h > nowHourPhone && (i === 0 || agendaHours[i - 1][0] <= nowHourPhone);
              return (
                <li key={h}>
                  {nowBefore ? (
                    <div className="mb-3 flex items-center gap-2 pl-1" aria-hidden="true">
                      <span className="w-[3.25rem] text-right text-[10px] font-bold text-ink tabular-nums">{t('calNow')}</span>
                      <span className="h-2 w-2 rounded-full bg-ink" />
                      <span className="h-[2px] flex-1 rounded-full bg-ink" />
                    </div>
                  ) : null}
                  <div className="grid grid-cols-[3.25rem_1fr] gap-3 pl-1">
                    <span className={`pt-2.5 text-right text-[11px] font-bold tabular-nums ${h === nowHourPhone && agendaKey === todayKey ? 'text-ink' : 'text-faint'}`}>
                      {hourLabel(h, locale)}
                    </span>
                    <div className="space-y-2 border-l-2 border-line-soft pl-3">{items.map((p) => postChip(p))}</div>
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="rounded-[20px] border border-dashed border-line px-4 py-9 text-center">
            <p className="text-sm text-muted">{t('calNothingDay')}</p>
          </div>
        )}
        {agendaCreateAt ? (
          <Link
            href={composeHref(agendaCreateAt)}
            className="cal-slot-add mt-3 flex h-12 items-center justify-center gap-1.5 rounded-full text-sm font-bold text-ink transition active:scale-[0.99]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {fill(t('calPlanAt'), { time: formatTime(agendaCreateAt) })}
          </Link>
        ) : null}
      </section>
      <p className="cal-hint px-1">{t('calSwipeHint')}</p>
    </div>
  );

  /* ----------------------------- channels board ----------------------------- */

  /** The viewed week, one column per channel, each split into its seven days
   *  (a post to three channels shows in all three). Respects the filters. */
  const boardColumns = useMemo(() => {
    const shown = shownChannels.filter((c) => !chanFilter || chanFilter.includes(c.id));
    return shown.map((c) => ({
      channel: c,
      days: weekDays.map((d) => {
        const k = dayKey(d);
        return {
          key: k,
          date: d,
          items: (byDay.get(k) ?? []).filter((p) => p.post_targets.some((tg) => tg.channel_id === c.id)),
        };
      }),
    }));
  }, [shownChannels, chanFilter, weekDays, byDay]);

  /** Drag and drop on the board. A card can land on any day of its own column
   *  (new day) or of a channel the post doesn't go to yet (new channel). The
   *  drop opens the Move sheet, where the time can be changed too; nothing is
   *  saved until Move is pressed. Sent posts stay put. */
  const [boardDrag, setBoardDrag] = useState<{ post: PostWithTargets; from: string } | null>(null);
  const [boardOver, setBoardOver] = useState<string | null>(null);
  const [moveDraft, setMoveDraft] = useState<{ post: PostWithTargets; from: string; to: string; key: string; time: string } | null>(null);
  const [moving, setMoving] = useState(false);
  const canMove = (p: PostWithTargets) => p.status !== 'sent' && p.status !== 'partial';
  const dropsIn = (channelId: string) =>
    !!boardDrag &&
    (channelId === boardDrag.from || !boardDrag.post.post_targets.some((tg) => tg.channel_id === channelId));
  const endBoardDrag = () => {
    setBoardDrag(null);
    setBoardOver(null);
  };
  const hhmm = (iso: string | null) => {
    const { h, m } = partsOf(iso);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };

  /** What blocks the move to a new channel: that network's own rules for this post. */
  const moveIssues = (d: NonNullable<typeof moveDraft>): string[] => {
    if (d.from === d.to) return [];
    const dest = channelById.get(d.to);
    if (!dest) return [t('calErrResched')];
    if (dest.provider === 'tiktok') return [t('calMoveTikTok')];
    const head = d.post.post_targets.find((tg) => tg.channel_id === d.from);
    const body = (head?.caption ?? d.post.body ?? '').trim();
    return checkCompatibility([{ provider: dest.provider, metadata: dest.metadata as Record<string, unknown> | null }], {
      thread: partCount(d.post) > 1,
      parts: [{ body, kinds: (media[d.post.id] ?? []).map((m) => m.kind) }],
      title: d.post.title ?? '',
    })
      .filter((i) => i.level === 'error')
      .map((i) => i.message);
  };

  async function confirmMove() {
    const d = moveDraft;
    if (!d || moving) return;
    const [h, m] = d.time.split(':').map(Number);
    const iso = isoAt(d.key, Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0);
    // Check the time first so a channel switch never lands on a time that is then refused.
    if (queueTooSoon(iso)) {
      setErr(t('leadTime'));
      return;
    }
    setMoving(true);
    setErr(null);
    try {
      if (d.to !== d.from) {
        const dest = channelById.get(d.to);
        if (!dest) throw new Error(t('calErrResched'));
        await moveTargetChannel(createClient(), chainOf(d.post.id).map((x) => x.id), d.from, { id: dest.id, provider: dest.provider });
      }
      if (iso !== d.post.scheduled_at) await retime(d.post.id, iso);
      else startTransition(() => router.refresh());
      setMoveDraft(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('calErrResched'));
    } finally {
      setMoving(false);
    }
  }

  const moveSheet =
    moveDraft && typeof document !== 'undefined'
      ? createPortal(
          (() => {
            const d = moveDraft;
            const from = channelById.get(d.from);
            const to = channelById.get(d.to);
            const issues = moveIssues(d);
            const switching = d.from !== d.to;
            // "LinkedIn · Northwind Coffee": accounts often share one name across networks.
            const nameOf = (c?: ConnectedChannel) => {
              if (!c) return '';
              const net = providerMeta(c.provider).label;
              const own = c.display_name?.trim();
              return own && own !== net ? `${net} · ${own}` : net;
            };
            const [y, mo, da] = d.key.split('-').map(Number);
            return (
              <div
                className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-3 sm:items-center"
                onClick={(e) => {
                  if (e.target === e.currentTarget && !moving) setMoveDraft(null);
                }}
              >
                <div role="dialog" aria-modal="true" aria-label={t('calMoveTitle')} className="w-full max-w-sm rounded-2xl border border-line bg-card p-5 shadow-2xl">
                  <p className="font-display text-lg font-bold tracking-tight">{t('calMoveTitle')}</p>
                  <p className="mt-0.5 line-clamp-2 text-sm text-muted">{snippet(d.post)}</p>

                  <div className="mt-4 flex items-center gap-2 rounded-xl bg-paper-dim/60 px-3 py-2.5">
                    {switching && from ? (
                      <>
                        <ChannelAvatar provider={from.provider} avatar={avatarOf(from.id)} size={22} />
                        <span className="min-w-0 truncate text-xs text-muted line-through">{nameOf(from)}</span>
                        <span aria-hidden="true" className="text-faint">→</span>
                      </>
                    ) : null}
                    {to ? <ChannelAvatar provider={to.provider} avatar={avatarOf(to.id)} size={22} /> : null}
                    <span className="min-w-0 truncate text-sm font-bold">{nameOf(to)}</span>
                  </div>
                  {switching && from && to ? (
                    <p className="mt-1.5 text-xs text-muted">{fill(t('calMoveSwitch'), { to: nameOf(to), from: nameOf(from) })}</p>
                  ) : null}

                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="text-[11px] font-bold tracking-wide text-faint uppercase">{t('calMoveDay')}</span>
                      <span className="mt-1 block rounded-xl border border-line px-3 py-2 text-sm font-medium">
                        {new Date(y, mo - 1, da).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })}
                      </span>
                    </label>
                    <label className="block">
                      <span className="text-[11px] font-bold tracking-wide text-faint uppercase">{t('calMoveTime')}</span>
                      <input
                        type="time"
                        value={d.time}
                        onChange={(e) => setMoveDraft({ ...d, time: e.target.value })}
                        className="mt-1 block w-full rounded-xl border border-line bg-card px-3 py-2 text-sm font-medium tabular-nums"
                      />
                    </label>
                  </div>

                  {issues.length ? (
                    <ul className="mt-4 space-y-1 rounded-xl bg-[#FDEBEC] px-3 py-2.5 text-xs font-bold text-[#9F2F2D]">
                      {issues.map((i) => (
                        <li key={i}>{i}</li>
                      ))}
                    </ul>
                  ) : null}
                  {err ? <p className="mt-3 rounded-xl bg-[#FDEBEC] px-3 py-2 text-xs font-bold text-[#9F2F2D]">{err}</p> : null}

                  <div className="mt-5 flex justify-end gap-2">
                    <button type="button" className="btn btn-ghost" disabled={moving} onClick={() => setMoveDraft(null)}>
                      {t('cancel')}
                    </button>
                    <button type="button" className="btn btn-bolt" disabled={moving || issues.length > 0} onClick={() => void confirmMove()}>
                      {moving ? t('calMoveSaving') : t('calMoveConfirm')}
                    </button>
                  </div>
                </div>
              </div>
            );
          })(),
          document.querySelector('[data-theme-root]') ?? document.body,
        )
      : null;

  /** One post as a brand-coloured tile: picture on top, caption underneath. */
  const boardCard = (p: PostWithTargets, provider: string, key: string, channelId: string) => {
    const all = media[p.id] ?? [];
    const thumb = all[0];
    const src = thumb
      ? thumb.kind === 'image' && thumb.signed_url
        ? imageThumb(thumb.signed_url, THUMB_WIDTHS.md)
        : (thumb.thumb_url ?? '')
      : '';
    const text = snippet(p);
    const movable = canMove(p);
    return (
      <button
        type="button"
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/sosial-post', p.id);
          e.dataTransfer.effectAllowed = 'move';
          setBoardDrag({ post: p, from: channelId });
        }}
        onDragEnd={endBoardDrag}
        onClick={() => {
          setSelectedKey(key);
          setSelectedPostId(p.id);
        }}
        className={`group block w-full rounded-[14px] p-[5px] text-left text-white shadow-[0_6px_18px_-10px_rgba(0,0,0,0.45)] transition hover:-translate-y-0.5 hover:shadow-[0_14px_28px_-14px_rgba(0,0,0,0.55)] lg:rounded-[10px] lg:!bg-surface lg:!bg-none lg:text-ink lg:shadow-none lg:hover:translate-y-0 lg:hover:!bg-line-soft lg:hover:shadow-none ${
          selectedPostId === p.id ? 'ring-2 ring-accent ring-offset-2 ring-offset-card' : ''
        } ${movable ? 'cursor-grab active:cursor-grabbing' : ''} ${boardDrag?.post.id === p.id && boardDrag.from === channelId ? 'opacity-40' : ''}`}
        style={{ background: fillOf(provider) }}
      >
        {src ? (
          <span className="relative block overflow-hidden rounded-[10px] bg-black/25 text-white lg:rounded-[7px]">
            {/* The whole picture, never cropped: the card takes the media's own
                shape (known width/height reserve the space, so nothing jumps),
                and very tall media is capped and shown in full inside the frame. */}
            <SafeImg
              src={src}
              alt=""
              loading="lazy"
              draggable={false}
              className="block h-auto max-h-[360px] w-full object-contain"
              style={thumb?.width && thumb?.height ? { aspectRatio: `${thumb.width} / ${thumb.height}` } : undefined}
            />
            {thumb?.kind === 'video' ? (
              <span className="absolute right-1.5 bottom-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[9px] font-bold tracking-wide uppercase">
                {t('fVideo')}
              </span>
            ) : null}
            {all.length > 1 ? (
              <span className="absolute top-1.5 right-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[9px] font-bold tabular-nums">
                1/{all.length}
              </span>
            ) : null}
          </span>
        ) : null}
        <span
          className={`block px-1.5 pt-1.5 pb-1 text-[11.5px] leading-snug font-medium ${
            src ? 'truncate' : 'line-clamp-5 min-h-[3.5rem] lg:line-clamp-3 lg:min-h-0'
          }`}
        >
          {text || ' '}
        </span>
      </button>
    );
  };

  const channelBoard =
    boardColumns.length === 0 ? (
      <p className="rounded-2xl border border-line bg-card px-4 py-10 text-center text-sm text-muted">{t('calNoChannels')}</p>
    ) : (
      <div className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-3 [scrollbar-width:thin] md:mx-0 md:grid md:grid-cols-2 md:overflow-visible md:px-0 xl:grid-cols-3">
        {boardColumns.map(({ channel: c, days }) => {
          const handle = cleanHandle(c.handle);
          const name = c.display_name?.trim() || providerMeta(c.provider).label;
          const count = days.reduce((n, d) => n + d.items.length, 0);
          const dropping = dropsIn(c.id);
          return (
            <section
              key={c.id}
              aria-label={name}
              className={`flex w-[232px] shrink-0 snap-start flex-col rounded-2xl border bg-card/70 transition-colors sm:w-[244px] md:w-auto md:min-w-0 md:shrink ${
                dropping ? 'border-accent/60' : 'border-line'
              }`}
            >
              <header className="flex items-center gap-2 rounded-t-2xl border-b border-line bg-card px-3 py-2.5">
                <ChannelAvatar provider={c.provider} avatar={avatarOf(c.id)} size={24} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-bold tracking-wide uppercase lg:text-[13px] lg:tracking-normal lg:normal-case">{name}</span>
                  {handle ? <span className="block truncate text-[11px] text-muted">{handle}</span> : null}
                </span>
                <span className="rounded-full bg-paper-dim px-2 py-0.5 text-[10px] font-bold tabular-nums text-soft">{count}</span>
              </header>
              <div className="flex flex-1 flex-col gap-3 p-2.5">
                {count === 0 && !dropping ? (
                  <p className="rounded-xl border border-dashed border-line px-3 py-6 text-center text-xs text-faint">
                    {t('calChannelsEmpty')}
                  </p>
                ) : null}
                {days.map((day) => {
                  // Empty days only open up while a post that belongs here is dragged.
                  if (!day.items.length && !dropping) return null;
                  const zone = `${c.id}:${day.key}`;
                  const over = dropping && boardOver === zone;
                  return (
                    <div
                      key={day.key}
                      onDragOver={(e) => {
                        if (!dropping) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (boardOver !== zone) setBoardOver(zone);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && boardOver === zone) setBoardOver(null);
                      }}
                      onDrop={(e) => {
                        if (!dropping) return;
                        e.preventDefault();
                        const drag = boardDrag;
                        endBoardDrag();
                        if (!drag) return;
                        // Same column and same day: nothing to move.
                        if (drag.from === c.id && drag.post.scheduled_at && dayKey(new Date(drag.post.scheduled_at)) === day.key) return;
                        setErr(null);
                        setMoveDraft({ post: drag.post, from: drag.from, to: c.id, key: day.key, time: hhmm(drag.post.scheduled_at) });
                      }}
                      className={`rounded-xl transition-colors ${
                        dropping ? `-m-1 border border-dashed p-1 ${over ? 'border-accent bg-accent-soft/60' : 'border-line'}` : ''
                      }`}
                    >
                      <p
                        className={`mb-1.5 px-0.5 text-[10px] font-extrabold tracking-[0.12em] uppercase lg:text-xs lg:tracking-normal lg:normal-case ${
                          day.key === todayKey ? 'text-bolt-deep lg:text-ink' : 'text-faint'
                        }`}
                      >
                        {day.key === todayKey
                          ? t('today')
                          : day.date.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })}
                      </p>
                      <div className="flex flex-col gap-3">
                        {day.items.map((p) => (
                          <div key={`${p.id}-${c.id}`}>
                            <p className="mb-1 flex items-center gap-1.5 px-0.5 text-[11px] font-bold tabular-nums">
                              <BrandIcon provider={c.provider as BrandProvider} className="h-3.5 w-3.5 lg:hidden" />
                              {formatTime(p.scheduled_at)}
                              <StatusIcon status={p.status} className="h-3 w-3" />
                              {partCount(p) > 1 ? (
                                <span className="font-medium text-faint">{fill(t('sxThreadN'), { n: partCount(p) })}</span>
                              ) : null}
                            </p>
                            {boardCard(p, c.provider, day.key, c.id)}
                          </div>
                        ))}
                        {!day.items.length ? <span className="block h-8" aria-hidden="true" /> : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    );

  /* ---------------------- dashboard: channels this week --------------------- */

  // Same board as /calendar-channels, with just a week stepper on top.
  if (variant === 'mini') {
    const weekLabel = `${weekDays[0].toLocaleDateString(locale, { month: 'short', day: 'numeric' })} – ${weekDays[6].toLocaleDateString(locale, { month: 'short', day: 'numeric' })}`;
    return (
      <div>
        <div className="mb-3 flex items-center gap-2">
          <div className="flex items-center rounded-full border border-line bg-card p-0.5">
            <button
              type="button"
              onClick={() => setAnchor(addDays(anchor, -7))}
              aria-label={t('calPrev')}
              className="grid h-7 w-7 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={stepToday}
              title={t('calJumpToday')}
              className="rounded-full px-2.5 py-1 text-xs font-bold text-ink transition hover:bg-surface"
            >
              {todayInView('week', dayKey(anchor)) ? t('thisWeek') : weekLabel}
            </button>
            <button
              type="button"
              onClick={() => setAnchor(addDays(anchor, 7))}
              aria-label={t('calNext')}
              className="grid h-7 w-7 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <span className="cal-count hidden sm:inline">{weekLabel}</span>
        </div>
        {/* Days and times depend on the viewer's timezone, so draw in the browser only. */}
        {mounted ? channelBoard : <div className="min-h-[220px] animate-pulse rounded-2xl bg-paper-dim" />}
        <p className="cal-hint mt-2.5">{t('calChannelsHint')}</p>
        {err && !moveDraft ? <p className="mt-2 rounded-xl bg-[#FDEBEC] px-3 py-2 text-xs font-bold text-[#9F2F2D]">{err}</p> : null}
        {moveSheet}
        {detailsPortal}
        {oneTapDialog}
      </div>
    );
  }

  return (
    <div>
      {/* Phones and tablets: title and arrows, then the views and filters. */}
      <div className="lg:hidden">
        <header className="flex flex-wrap items-center justify-between gap-3 px-1 pt-4 pb-3 sm:px-2">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-extrabold leading-tight tracking-tight text-ink sm:text-[28px]">
              {title}
            </h1>
            <p className="cal-count mt-0.5">
              {t(VIEW_TABS.find((v) => v.id === view)?.key ?? 'calMonth')}
              {rangeLabel ? ` · ${rangeLabel}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-full border border-line bg-card p-0.5">
              <button
                type="button"
                onClick={stepPrev}
                aria-label={t('calPrev')}
                className="grid h-8 w-8 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={stepToday}
                title={t('calJumpToday')}
                className="min-w-[4.75rem] rounded-full px-2.5 py-1.5 text-center text-xs font-bold text-ink transition hover:bg-surface"
              >
                {pill}
              </button>
              <button
                type="button"
                onClick={stepNext}
                aria-label={t('calNext')}
                className="grid h-8 w-8 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <Link href="/post" className="btn btn-bolt btn-sm !h-9" aria-label={t('cNewPost')}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{t('cNewPost')}</span>
            </Link>
          </div>
        </header>

        {/* View tabs swipe sideways on a phone; filters and count follow. */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-1 pb-3 sm:px-2">
          <div className="w-full sm:w-auto">
            <SegmentedPills
              tour="calendar-views"
              ariaLabel={t('calMonth')}
              role="tablist"
              variant="paper"
              value={view}
              onChange={goView}
              className="flex-wrap rounded-2xl sm:flex-nowrap sm:rounded-full"
              trackClassName="w-full sm:w-max"
              buttonClassName="font-medium"
              options={VIEW_TABS.map((tb) => ({ value: tb.id, label: t(tb.key) }))}
            />
          </div>
          <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />
          {/* Channel rail: every connected account as an avatar. Tap one to
              see only it, tap more to add them, tap All to bring back the lot. */}
          {shownChannels.length > 1 ? (
            <div
              role="group"
              aria-label={t('cChannels')}
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1 py-0.5"
            >
              <button
                type="button"
                onClick={() => setChanPick(null)}
                aria-pressed={!chanFilter}
                className={`h-8 shrink-0 rounded-full px-3 text-xs font-bold transition ${
                  chanFilter ? 'text-muted hover:bg-surface hover:text-ink' : 'bg-ink text-bone'
                }`}
              >
                {t('calAllShort')}
              </button>
              {shownChannels.map((c) => {
                const net = providerMeta(c.provider).label;
                const own = c.display_name?.trim();
                const label = own && own !== net ? `${net} · ${own}` : net;
                const on = !!chanFilter && chanFilter.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    title={label}
                    aria-label={label}
                    aria-pressed={on}
                    onClick={() => pickChan(c.id)}
                    className={`relative grid h-8 w-8 shrink-0 place-items-center rounded-full transition ${
                      on
                        ? 'ring-2 ring-bolt-deep ring-offset-2 ring-offset-paper'
                        : chanFilter
                          ? 'opacity-40 grayscale hover:opacity-80 hover:grayscale-0'
                          : 'hover:-translate-y-0.5'
                    }`}
                  >
                    <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={28} />
                  </button>
                );
              })}
            </div>
          ) : null}

          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  statusFilter
                    ? 'border-transparent bg-accent-soft text-ink'
                    : 'border-line text-soft hover:bg-paper-dim'
                }`}
              >
                {t('calStatus')}{statusFilter ? ` · ${statusFilter.length}` : ''}
                <ChevronDown className="h-3 w-3 opacity-60" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="!w-56 !p-2">
              <div className="flex items-center justify-between gap-2 px-2 pt-0.5 pb-1">
                <span className="text-[11px] font-medium text-muted">{t('calAllStatuses')}</span>
                {/* Always shown so it's where you look for it; inert until
                    something is unticked. */}
                <button
                  type="button"
                  onClick={() => setStatusFilter(null)}
                  disabled={!statusFilter}
                  className="rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-ink transition hover:bg-paper-dim disabled:cursor-default disabled:text-faint disabled:hover:bg-transparent"
                >
                  {t('calResetAll')}
                </button>
              </div>
              {STATUS_OPTIONS.map((s) => {
                const meta = statusMetaOf(s as PostWithTargets['status'], t);
                const checked = !statusFilter || statusFilter.includes(s);
                return (
                  <label
                    key={s}
                    className="flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 transition hover:bg-paper-dim"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleStatus(s)}
                      className="h-3.5 w-3.5 shrink-0"
                    />
                    <StatusIcon status={s} className="h-3.5 w-3.5" />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">{meta.label}</span>
                  </label>
                );
              })}
            </PopoverContent>
          </Popover>

          {chanFilter || statusFilter ? (
            <button
              type="button"
              onClick={() => {
                setChanPick(null);
                setStatusFilter(null);
              }}
              className="text-xs font-medium text-muted underline-offset-2 transition hover:text-ink hover:underline"
            >
              {t('cpClear')}
            </button>
          ) : null}
          <span className="flex-1" />
          <span className="cal-count">{fill(t('calShown'), { n: shownCount })}</span>
        </div>
      </div>
      {/* Computers, one row: when you are, then what you see. */}
      <header className="hidden flex-wrap items-center gap-x-2 gap-y-3 pt-8 pb-4 lg:flex">
        <h1 className="mr-1 text-[22px] leading-tight font-medium tracking-[-0.02em] first-letter:uppercase">
          {title}
          {rangeLabel && view !== 'month' && view !== 'year' ? (
            <span className="ml-2 hidden text-sm font-normal tracking-normal text-muted xl:inline">{rangeLabel}</span>
          ) : null}
        </h1>
        <div className="flex items-center">
          <button type="button" onClick={stepPrev} aria-label={t('calPrev')} className="icon-btn">
            <ChevronLeft className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <button type="button" onClick={stepNext} aria-label={t('calNext')} className="icon-btn">
            <ChevronRight className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <button type="button" onClick={stepToday} title={t('calJumpToday')} className="btn btn-ghost btn-sm ml-1">
            {tn('today')}
          </button>
        </div>
        <span className="hidden flex-1 sm:block" />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <SegmentedPills
            tour="calendar-views"
            ariaLabel={t('dockCalendar')}
            role="tablist"
            value={view}
            onChange={goView}
            className="min-w-0 flex-1 sm:flex-none"
            buttonClassName="flex-1 sm:flex-none"
            options={VIEW_TABS.filter((tb) => MAIN_VIEWS.includes(tb.id) || tb.id === view).map((tb) => ({ value: tb.id, label: t(tb.key) }))}
          />
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={t('filters')}
                title={t('filters')}
                data-tour="calendar-filter"
                className="icon-btn relative !bg-surface !text-ink"
              >
                <SlidersHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
                {chanFilter || statusFilter ? (
                  <span className="absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] leading-none text-on-accent">
                    {(chanFilter?.length ?? 0) + (statusFilter?.length ?? 0)}
                  </span>
                ) : null}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" sideOffset={8} className="max-h-[min(34rem,75vh)] w-72 overflow-y-auto !p-1.5">
              <div className="flex items-center justify-between px-3 pt-1.5 pb-1 text-xs text-muted">
                <span>{fill(t('calShown'), { n: shownCount })}</span>
                {chanFilter || statusFilter ? (
                  <button
                    type="button"
                    onClick={() => {
                      setChanPick(null);
                      setStatusFilter(null);
                    }}
                    className="font-medium text-ink hover:underline"
                  >
                    {t('cpClear')}
                  </button>
                ) : null}
              </div>
              {shownChannels.length > 1
                ? shownChannels.map((ch) => {
                    const net = providerMeta(ch.provider).label;
                    const own = ch.display_name?.trim();
                    return (
                      <label key={ch.id} className="menu-row cursor-pointer">
                        <ChannelAvatar provider={ch.provider} avatar={channelAvatar(ch.metadata)} size={22} />
                        <span className="min-w-0 flex-1 truncate">{own && own !== net ? own : net}</span>
                        <input type="checkbox" checked={!!chanFilter?.includes(ch.id)} onChange={() => pickChan(ch.id)} className="h-4 w-4 shrink-0" />
                      </label>
                    );
                  })
                : null}
              <p className="px-3 pt-3 pb-1 text-xs text-muted">{t('calStatus')}</p>
              {STATUS_OPTIONS.map((s) => (
                <label key={s} className="menu-row cursor-pointer">
                  <StatusIcon status={s} className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">{statusMetaOf(s as PostWithTargets['status'], t).label}</span>
                  <input type="checkbox" checked={!statusFilter || statusFilter.includes(s)} onChange={() => toggleStatus(s)} className="h-4 w-4 shrink-0" />
                </label>
              ))}
              <p className="px-3 pt-3 pb-1 text-xs text-muted">{tn('otherViews')}</p>
              {VIEW_TABS.filter((tb) => !MAIN_VIEWS.includes(tb.id)).map((tb) => (
                <button key={tb.id} type="button" onClick={() => goView(tb.id)} className="menu-row w-full text-left">
                  <span className="min-w-0 flex-1">{t(tb.key)}</span>
                  {view === tb.id ? <Check className="h-4 w-4" aria-hidden="true" /> : null}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </header>

      {err && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
          <div className="pointer-events-auto flex max-w-full items-center gap-3 rounded-full bg-ink py-2.5 pr-2.5 pl-4 text-sm text-paper shadow-xl">
            <span className="truncate">{err}</span>
            <button
              type="button"
              onClick={() => setErr(null)}
              aria-label={t('calDismiss')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs opacity-70 transition hover:opacity-100"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <div
        className="min-w-0 px-1 pt-4 pb-6 sm:px-2 lg:p-0"
        data-tour={mounted && !narrow && (view === 'day' || view === 'week' || view === 'month') ? 'calendar-board' : undefined}
      >
        {view === 'year' ? (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 12 }, (_, m) => {
                const name = new Date(anchor.getFullYear(), m, 1).toLocaleDateString(locale, { month: 'long' });
                return (
                <div
                  key={name}
                  className={`rounded-2xl border bg-card p-4 transition hover:border-ink/20 ${
                    m === anchor.getMonth() && anchor.getFullYear() === new Date().getFullYear()
                      ? 'border-ink/25 ring-1 ring-accent/50'
                      : 'border-line'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        router.push(
                          `/calendar-month?d=${anchor.getFullYear()}-${String(m + 1).padStart(2, '0')}-01`,
                        )
                      }
                      className="font-display text-[13px] font-medium tracking-tight transition hover:underline"
                    >
                      {name}
                    </button>
                    {yearCounts[m] ? (
                      <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium tabular-nums text-bolt-deep">
                        {yearCounts[m]}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-2.5 grid grid-cols-7 gap-y-1 text-center">
                    {Array.from({ length: 7 }, (_, wi) => (
                      // Monday-first: 2023-01-02 is a Monday.
                      <span key={wi} className="text-[9px] font-medium text-faint">
                        {new Date(2023, 0, 2 + wi).toLocaleDateString(locale, { weekday: 'narrow' })}
                      </span>
                    ))}
                    {monthMatrix(new Date(anchor.getFullYear(), m, 1))
                      .flat()
                      .map((d) => {
                        const k = dayKey(d);
                        const inMonth = d.getMonth() === m;
                        const has = (byDay.get(k) ?? []).length > 0;
                        const isT = k === todayKey;
                        return (
                          <span
                            key={k}
                            className={`flex flex-col items-center py-0.5 text-[11px] font-medium tabular-nums ${
                              inMonth ? 'text-soft' : 'text-faint opacity-40'
                            }`}
                          >
                            <span
                              className={
                                isT
                                  ? 'flex h-4 w-4 items-center justify-center rounded-full bg-bolt font-medium text-on-accent'
                                  : ''
                              }
                            >
                              {d.getDate()}
                            </span>
                            <span
                              className={`mt-0.5 h-1 w-1 rounded-full ${has ? 'bg-accent' : 'bg-transparent'}`}
                            />
                          </span>
                        );
                      })}
                  </div>
                </div>
                );
              })}
            </div>
              <p className="cal-hint mt-3">
                {t('calYearHint')}
              </p>
            </>
          ) : view === 'list' && !mounted ? (
            // Like the board, the list draws in the browser only: its days and
            // times depend on the viewer's timezone and locale.
            <div className="h-full min-h-[480px] animate-pulse rounded-2xl bg-paper-dim" />
          ) : view === 'list' ? (
            <>
              {listDays.length === 0 && undatedVisible.length === 0 ? (
                <p className="rounded-2xl border border-line bg-card px-4 py-10 text-center text-sm text-muted">
                  {t('calNothing14')}
                </p>
              ) : (
                <div className="mx-auto w-full max-w-3xl space-y-6">
                  {listDays.map((day) => (
                    <section key={day.key}>
                      <div className="mb-2 flex items-baseline gap-2 px-1">
                        <h2 className="font-display text-[15px] font-medium tracking-tight">
                          {dayLabelFor(day.date, day.key)}
                        </h2>
                        <span className="cal-count">
                          {fill(t('calNPosts'), { n: day.items.length })}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {day.items.map((p) => listRow(p, day.key, formatTime(p.scheduled_at)))}
                      </div>
                    </section>
                  ))}
                  {undatedVisible.length > 0 ? (
                    <section>
                      <div className="mb-2 flex items-baseline gap-2 px-1">
                        <h2 className="font-display text-[15px] font-medium tracking-tight">
                          {t('calNoDateYet')}
                        </h2>
                        <span className="cal-count">
                          {fill(t('calNDrafts'), { n: undatedVisible.length })}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {undatedVisible
                          .slice(0, 10)
                          .map((p) => listRow(p, dayKey(new Date()), t('calNoDate'), true))}
                      </div>
                    </section>
                  ) : null}
                </div>
              )}
              <p className="cal-hint mt-3">
                {t('calListHint')}
              </p>
            </>
          ) : view === 'channels' ? (
            // Like the time grid, the board draws in the browser only: days and
            // times depend on the viewer's timezone and locale, which the server
            // doesn't have (otherwise times and day columns mismatch on hydration).
            mounted ? (
              <>
                {channelBoard}
                <p className="cal-hint mt-3">{t('calChannelsHint')}</p>
                {moveSheet}
              </>
            ) : (
              <div className="h-full min-h-[480px] animate-pulse rounded-2xl bg-paper-dim" />
            )
          ) : mounted && narrow ? (
            phoneAgenda
          ) : mounted && view === 'month' ? (
            monthGrid(false)
          ) : mounted && (view === 'week' || view === 'day') ? (
            <SlotBoard
              mode={view}
              days={view === 'day' ? [anchor] : weekDays}
              dayKeyOf={dayKey}
              todayKey={todayKey}
              byDay={byDay}
              locale={locale}
              media={media}
              accountsOf={namedAccountsOf}
              partCount={partCount}
              snippet={snippet}
              thumbOf={thumbOf}
              selectedId={selectedPostId}
              onOpen={openPost}
              onMove={moveTo}
              onPickDay={(d) => {
                setAnchor(d);
                setSelectedKey(dayKey(d));
                goView('day', d);
              }}
            />
          ) : (
            <div className="h-full min-h-[480px] animate-pulse rounded-2xl bg-paper-dim" />
          )}
        {view !== 'year' && view !== 'list' && view !== 'channels' && !narrow ? (
          <p className="cal-hint mt-3">
            {t(view === 'month' ? 'calMonthHint' : 'calSlotHint')}
          </p>
        ) : null}
      </div>

      {detailsPortal}
      {selectedPost && cancelling ? (
        <CancelPostDialog
          parts={chainOf(selectedPost.id)}
          onClose={() => setCancelling(false)}
          onDone={() => {
            setCancelling(false);
            setSelectedPostId(null);
            startTransition(() => router.refresh());
          }}
        />
      ) : null}
      {oneTapDialog}
    </div>
  );
}
