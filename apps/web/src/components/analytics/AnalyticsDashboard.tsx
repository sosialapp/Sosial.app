'use client';

import { useT } from '@/lib/i18n/client';
import { navMessages } from '@/lib/i18n/nav';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import SafeImg from '@/components/SafeImg';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { imageThumb, THUMB_WIDTHS } from '@/lib/media';
import Link from 'next/link';
import {
  CalendarDays, Download, ExternalLink, Eye, FileDown, FileText, Heart, Info, MessageCircle, Percent, Repeat2, Send, Users,
} from '@/components/icons';
import StatusIcon from '@/components/StatusIcon';
import type { DateRange } from 'react-day-picker';
import ChannelAvatar, { ChannelAvatarStack } from '@/components/ChannelAvatar';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import SegmentedPills from '@/components/ui/segmented-pills';
import { Tooltip } from '@/components/ui/tooltip';
import { useLocale, useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { ChartModeToggle, ChartMulti, ChartTrend, HBarList, type ChartMode, type ChartSeries, type HBarRow } from '@/components/ui/chart';
import { PaidAnalytics, PaidToolNote } from '@/components/FreePlanLimits';
import AnalyticsSync from '@/components/analytics/AnalyticsSync';
import ChannelBreakdownDialog from '@/components/analytics/ChannelBreakdownDialog';
import YoutubeCard from '@/components/analytics/YoutubeCard';
import CommentReportCard, { type CommentReportRow } from '@/components/analytics/CommentReportCard';
import { channelAvatar } from '@/lib/channelAvatar';
import {
  addLocalDays,
  addStats,
  emptyTotals,
  engagementRate,
  fillBuckets,
  followerSeries,
  interactionsOf,
  isYoutube,
  localDayOf,
  rangeBuckets,
  recentWeeks,
  startOfLocalDay,
  weekdayCounts as countWeekdays,
  youtubeNumbers,
  type EngagementTotals,
} from '@/lib/analyticsMath';
import { primaryTarget } from '@/lib/postTargets';
import { fetchMediaForPosts } from '@/lib/posts';
import { createClient } from '@/lib/supabase/client';
import PostPreviewDialog, { type PreviewPostData } from '@/components/PostPreviewDialog';
import PostingInsights from '@/components/PostingInsights';
import { providerMeta } from '@/lib/providers';
import { requiresTitle } from '@/lib/compat';
import { isTikTokProvider } from '@/lib/ttChoice';
import { ShopSalesCard } from '@/components/TikTokShopSales';
import { ShopVideosCard } from '@/components/TikTokShopSeller';
import type { ConnectedChannel, MediaAssetRow, PostStatus, PostWithTargets, ProviderKey } from '@/lib/types';

export interface StatSnapshotRow {
  post_id: string;
  channel_id: string;
  provider: string;
  likes: number;
  comments: number;
  shares: number;
  saves?: number | null;
  clicks?: number | null;
  views: number | null;
}

export interface FollowerSnapshotRow {
  channel_id: string;
  provider: string;
  followers: number | null;
  fetched_at: string;
}

export interface FollowerHistoryRow {
  channel_id: string;
  provider: string;
  followers: number | null;
  captured_on: string;
}

type RangePreset = 'last7' | 'last30' | 'mtd' | 'custom';
type TopSortKey = 'interactions' | 'sent_at';
type PerfMetric = 'posts' | 'followers' | 'engagement' | 'interactions';

/** One colour per metric when several share the performance chart. */
const PERF_COLORS: Record<PerfMetric, string> = {
  posts: 'var(--color-chart)',
  followers: '#8656DB',
  engagement: '#12914A',
  interactions: '#E5484D',
};

/** Sun…Sat short names in the UI locale (2026-01-04 is a Sunday). */
const weekdayNames = (locale: string) =>
  Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + i))),
  );

const PRESETS: { id: RangePreset; label: string; key?: string }[] = [
  { id: 'last7', label: '7 days', key: 'an7' },
  { id: 'last30', label: '30 days', key: 'an30' },
  { id: 'mtd', label: 'Month to date', key: 'anMtd' },
  { id: 'custom', label: 'Custom', key: 'anCustom' },
];

/** Dates in the app locale (server and browser agree, so hydration matches). */
const fmtDate = (iso: string | null, locale: string): string => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
};

const full = (n: number | null): string => (n === null ? '-' : n.toLocaleString('en-US'));

const csvCell = (v: string | number | null): string => {
  const s = v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function download(name: string, mime: string, text: string): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** A post made directly on the platform (p120 channel_posts), with its
 *  latest numbers. Only rows Sosial didn't publish are loaded. */
export interface NativePostRow {
  id: string;
  channel_id: string;
  provider: string;
  url: string | null;
  body: string | null;
  thumbnail?: string | null;
  posted_at: string | null;
  likes: number;
  comments: number;
  shares: number;
  saves?: number | null;
  clicks?: number | null;
  views: number | null;
}

/** Which posts the numbers cover. */
type PostSource = 'all' | 'sosial' | 'native';

interface TopPost extends EngagementTotals {
  id: string;
  title: string;
  sentAt: string | null;
  providers: ProviderKey[];
  /** The accounts it went out on, for the avatar stack. */
  accounts: { provider: string; avatar?: string }[];
  interactions: number;
  /** Posted directly on the platform: opens there, no Sosial preview. */
  native?: boolean;
  href?: string;
}

export default function AnalyticsDashboard({
  posts,
  channels,
  postStats,
  channelStats,
  followerHistory,
  commentRows,
  nativePosts = [],
  workspaceId,
  locked = false,
}: {
  /** Free plan (p324): the last 7 days in total; the rest is blurred behind an offer. */
  locked?: boolean;
  workspaceId: string;
  posts: PostWithTargets[];
  channels: ConnectedChannel[];
  postStats: StatSnapshotRow[];
  channelStats: FollowerSnapshotRow[];
  followerHistory: FollowerHistoryRow[];
  commentRows: CommentReportRow[];
  nativePosts?: NativePostRow[];
}) {
  const t = useMessages();
  const nav = useT(navMessages);
  const locale = useLocale();
  const now = Date.now();
  const [preset, setPreset] = useState<RangePreset>(locked ? 'last7' : 'last30');
  const [custom, setCustom] = useState<DateRange | undefined>();
  const [calOpen, setCalOpen] = useState(false);
  const [chanSel, setChanSel] = useState<string[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [perfMode, setPerfMode] = useState<ChartMode>('line');
  const [rhythmMode, setRhythmMode] = useState<ChartMode>('bar');
  const [source, setSource] = useState<PostSource>('all');
  /** Metrics drawn on the performance chart: pick one or several stat cards. */
  const [perfMetrics, setPerfMetrics] = useState<PerfMetric[]>(['posts']);
  const perfMetric = perfMetrics[0];
  const togglePerf = (m: PerfMetric) =>
    setPerfMetrics((cur) => (cur.includes(m) ? (cur.length > 1 ? cur.filter((x) => x !== m) : cur) : [...cur, m]));
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [topSort, setTopSort] = useState<{ key: TopSortKey; dir: 'asc' | 'desc' }>({
    key: 'interactions',
    dir: 'desc',
  });

  // Click-to-preview: any post row opens the shared social preview (media is
  // fetched on demand and cached per post).
  const [preview, setPreview] = useState<PreviewPostData | null>(null);
  const [previewMedia, setPreviewMedia] = useState<Record<string, MediaAssetRow[]>>({});
  const openToken = useRef(0);

  const channelById = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const cleanHandle = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const t = raw.trim().replace(/^@+/, '');
    if (!t) return null;
    if (t.includes('://') || t.includes('/') || t.includes(' ') || t.includes('\\')) return null;
    if (/^\d+$/.test(t)) return null;
    if (t.length > 64) return null;
    return `@${t}`;
  };
  const authorOf = (channelId: string, provider: string) => {
    const c = channelById.get(channelId);
    const display = c?.display_name?.trim() || providerMeta(provider).label;
    const handle = cleanHandle(c?.handle) ?? (display.startsWith('@') ? cleanHandle(display) : null);
    return { name: display.replace(/^@+/, '') || display, handle };
  };
  const avatarOf = (channelId: string): string | undefined => {
    const c = channelById.get(channelId);
    return c ? channelAvatar(c.metadata) : undefined;
  };

  const openPreview = (
    post: PostWithTargets,
    stats: { likes: number; comments: number; shares: number; views: number | null } | null,
  ) => {
    const t = ++openToken.current;
    const t0 = primaryTarget(post);
    const provider = t0?.provider ?? 'instagram';
    const author = t0
      ? authorOf(t0.channel_id, provider)
      : { name: providerMeta(provider).label, handle: null };
    const when = post.sent_at ?? post.scheduled_at ?? post.created_at ?? '';
    const base: PreviewPostData = {
      id: post.id,
      text: post.body || post.title || '',
      status: post.status,
      timeLabel: when
        ? new Date(when).toLocaleString(locale, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })
        : '',
      timeTitle: when || undefined,
      provider,
      authorName: author.name,
      authorHandle: author.handle,
      avatar: t0 ? avatarOf(t0.channel_id) : undefined,
      media: previewMedia[post.id] ?? [],
      stats,
    };
    setPreview(base);
    // An empty cached list (text post, or the grid's fetch failed) is checked again.
    if (previewMedia[post.id]?.length || !post.workspace_id) return;
    void (async () => {
      try {
        const sb = createClient();
        const map = await fetchMediaForPosts(sb, post.workspace_id, [post.id]);
        const list = map[post.id] ?? [];
        if (openToken.current !== t) return;
        setPreviewMedia((prev) => ({ ...prev, [post.id]: list }));
        setPreview({ ...base, media: list });
      } catch {
        /* text-only preview stands */
      }
    })();
  };

  const range = useMemo((): { from: number; to: number; label: string } => {
    // Calendar days, not n × 24h: a DST switch inside the range must not add
    // or drop a day (lib/analyticsMath, same as mobile).
    const endOfToday = addLocalDays(now, 1) - 1;
    if (preset === 'last7') return { from: addLocalDays(now, -6), to: endOfToday, label: t('anLast7') };
    if (preset === 'last30') return { from: addLocalDays(now, -29), to: endOfToday, label: t('anLast30') };
    if (preset === 'mtd') {
      const d = new Date(now);
      return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: endOfToday, label: t('anMtd') };
    }
    const from = custom?.from ? startOfLocalDay(custom.from.getTime()) : addLocalDays(now, -29);
    const to = custom?.to ? addLocalDays(custom.to.getTime(), 1) - 1 : endOfToday;
    const fmt = (t: number) => new Date(t).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    return { from, to, label: `${fmt(from)} – ${fmt(to)}` };
  }, [preset, custom, now]);

  /** Connected channels on the account, one filter pill per account. */
  const connectedChannels = useMemo(
    () =>
      channels
        .filter((c) => c.status === 'connected')
        .sort((a, b) =>
          (a.display_name ?? providerMeta(a.provider).label).localeCompare(
            b.display_name ?? providerMeta(b.provider).label,
          ),
        ),
    [channels],
  );
  const chanLabel = (id: string): string => {
    const c = channels.find((x) => x.id === id);
    return c?.display_name || (c ? providerMeta(c.provider).label : id);
  };
  const chanSelLabels = (): string[] => chanSel.map(chanLabel);

  const inRange = (iso: string | null | undefined): boolean => {
    if (!iso) return false;
    const t = new Date(iso).getTime();
    return !Number.isNaN(t) && t >= range.from && t <= range.to;
  };
  const postDate = (p: PostWithTargets): string | null => p.sent_at ?? p.scheduled_at ?? p.created_at ?? null;
  const postInScope = (p: PostWithTargets): boolean => {
    if (!inRange(postDate(p))) return false;
    if (chanSel.length === 0) return true;
    return (p.post_targets ?? []).some((t) => chanSel.includes(t.channel_id));
  };

  const scoped = useMemo(() => posts.filter(postInScope), [posts, range, chanSel]);
  const byStatus = (s: string[]) => scoped.filter((p) => s.includes(p.status));
  const drafts = byStatus(['draft']).length;
  const queued = byStatus(['queued', 'publishing', 'approval']).length;
  const sent = byStatus(['sent', 'partial']);
  const failed = byStatus(['failed']).length;
  const funnelMax = Math.max(1, drafts, queued, sent.length, failed);

  // ---- engagement aggregates (latest snapshots; not date-bound) ----
  // Totals are about live accounts: a revoked or reconnected-away channel must
  // not keep contributing followers and reactions to the workspace numbers.
  const connectedIds = useMemo(
    () => new Set(channels.filter((c) => c.status === 'connected').map((c) => c.id)),
    [channels],
  );
  const chanOk = (channelId: string): boolean =>
    chanSel.length === 0 ? connectedIds.has(channelId) : chanSel.includes(channelId);
  // YouTube stays out of every total (lib/analyticsMath) and gets its own card.
  const sumOk = (channelId: string): boolean => chanOk(channelId) && !isYoutube(channelById.get(channelId)?.provider ?? '');
  /** TikTok Shop numbers show only while nothing but TikTok accounts is picked. */
  const pickedChannels = connectedChannels.filter((c) => chanSel.includes(c.id));
  const shopChannels = pickedChannels.every((c) => isTikTokProvider(c.provider)) ? pickedChannels : [];
  const scopeChannels = pickedChannels.length ? pickedChannels : connectedChannels;
  const ytChannels = scopeChannels.filter((c) => isYoutube(c.provider));
  const onlyYoutube = ytChannels.length > 0 && ytChannels.length === scopeChannels.length;
  // Comment report: same range as the cards above, own replies excluded so
  // the rate reflects incoming comments only. With no channel picked we keep
  // history from disconnected accounts too; comments are a record, not a
  // live stat.
  const reportRows = commentRows.filter(
    (c) => !c.is_own && inRange(c.created_at) && (chanSel.length === 0 || chanSel.includes(c.channel_id)),
  );
  // Two kinds of post: what Sosial sent (post_stats) and what was posted
  // directly on the platform (channel_posts rows Sosial didn't publish, so
  // nothing is counted twice). The source filter picks one or both.
  const withSosial = source !== 'native';
  const withNative = source !== 'sosial';
  const statsScoped = useMemo(
    () => (withSosial ? postStats.filter((r) => sumOk(r.channel_id)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [postStats, chanSel, withSosial, connectedIds],
  );
  const nativeAll = useMemo(
    () => (withNative ? nativePosts.filter((r) => chanOk(r.channel_id)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nativePosts, chanSel, withNative, connectedIds],
  );
  const nativeScoped = useMemo(() => nativeAll.filter((r) => !isYoutube(r.provider)), [nativeAll]);
  const nativeInRange = nativeScoped.filter((r) => inRange(r.posted_at));
  const sentInScope = withSosial ? sent : [];
  // Audience interactions only; see lib/analyticsMath for the definition.
  const totals = useMemo(
    () => [...statsScoped, ...nativeScoped].reduce((acc, r) => addStats(acc, r), emptyTotals()),
    [statsScoped, nativeScoped],
  );
  const { likes, comments } = totals;
  const views = totals.views ?? 0;
  const hasViews = totals.views !== null;
  const chanStatsScoped = useMemo(
    () => channelStats.filter((r) => sumOk(r.channel_id)),
    [channelStats, chanSel],
  );
  const followerHistoryScoped = useMemo(
    () => followerHistory.filter((r) => sumOk(r.channel_id)),
    [followerHistory, chanSel],
  );
  const followers = chanStatsScoped.reduce((a, r) => a + (r.followers ?? 0), 0);
  const hasFollowers = chanStatsScoped.some((r) => r.followers !== null);
  // How much of the account the follower total actually covers, so a partial
  // sum never reads as the whole audience.
  const followersReporting = chanStatsScoped.filter((r) => r.followers !== null).length;
  const followersScope = scopeChannels.length - ytChannels.length;
  const interactions = interactionsOf(totals);
  const engPct = hasFollowers ? engagementRate(interactions, followers) : null;
  const eng = engPct === null ? null : `${engPct.toFixed(1)}%`;

  // `color` paints the proportion bar; the list rows use the status icon.
  const funnel: { label: string; value: number; href: string; status: string; color: string }[] = [
    { label: t('stDrafts'), value: drafts, href: '/queue', status: 'draft', color: 'var(--color-surface)' },
    { label: t('stQueued'), value: queued, href: '/calendar', status: 'queued', color: 'var(--color-bolt)' },
    { label: t('stSent'), value: sent.length, href: '/queue', status: 'sent', color: 'var(--color-ink)' },
    { label: t('stFailed'), value: failed, href: '/queue', status: 'failed', color: '#E60023' },
  ];

  // Stat cards are pickers: clicking one drives the Performance-over-time
  // chart, the ⓘ explains each number.
  const stats: {
    metric: PerfMetric;
    label: string;
    value: string;
    icon: typeof Send;
    hint: string;
    note?: string | null;
  }[] = [
    {
      metric: 'posts',
      label: t('anPostsPublished'),
      value: full(sentInScope.length + nativeInRange.length),
      icon: Send,
      hint: fill(t('anPostsHint'), { range: range.label }),
    },
    {
      metric: 'followers',
      label: t('anTotalFollowers'),
      value: hasFollowers ? full(followers) : '-',
      icon: Users,
      hint: t('anFollowersHint'),
      note:
        followersScope > 0 && followersReporting < followersScope
          ? fill(t('anFollowersPartial'), { n: followersReporting, m: followersScope })
          : null,
    },
    {
      metric: 'engagement',
      label: t('anEngRate'),
      value: eng ?? '-',
      icon: Percent,
      hint: t('anEngHint'),
    },
    {
      metric: 'interactions',
      label: t('anTotalInt'),
      value: full(interactions),
      icon: Heart,
      hint: t('anIntHint'),
    },
  ];

  const perfSeriesDefs: ChartSeries[] = perfMetrics.map((m) => ({
    key: m,
    label: stats.find((x) => x.metric === m)?.label ?? m,
    color: PERF_COLORS[m],
    format: (v: number) => (m === 'engagement' ? `${v.toFixed(1)}%` : full(v)),
  }));

  // ---- rhythm: the last 8 weeks (whatever the range), weekdays in range ----
  // Weeks used to be cut from the range-scoped posts, so "last 7 days" left
  // seven of the eight weeks at zero. Channel filter still applies.
  const sentTimes = (list: PostWithTargets[]): number[] =>
    list.flatMap((p) => (p.sent_at ? [new Date(p.sent_at).getTime()] : [])).filter(Number.isFinite);
  const weeks = recentWeeks(
    now,
    sentTimes(
      posts.filter(
        (p) =>
          (p.status === 'sent' || p.status === 'partial') &&
          (chanSel.length === 0 || (p.post_targets ?? []).some((tg) => chanSel.includes(tg.channel_id))),
      ),
    ),
  ).map((w) => ({
    label: new Date(w.start).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' }),
    count: w.value,
  }));
  const weekMax = Math.max(0, ...weeks.map((w) => w.count));
  const weekdayCounts = countWeekdays(sentTimes(sent));
  const weekdayData = weekdayNames(locale).map((label, i) => ({ label, count: weekdayCounts[i] }));

  // Recently sent mixes Sosial's posts with ones posted directly on the
  // network (labelled), following the source filter above.
  const recentItems: (
    | { kind: 'sosial'; at: string; post: PostWithTargets }
    | { kind: 'native'; at: string; row: NativePostRow }
  )[] = [
    ...sentInScope.filter((p) => p.sent_at).map((p) => ({ kind: 'sosial' as const, at: p.sent_at!, post: p })),
    ...nativeAll
      // Nothing to show (a Threads repost has no text or picture of its own).
      .filter((r) => r.posted_at && (r.body?.trim() || r.thumbnail))
      .map((r) => ({ kind: 'native' as const, at: r.posted_at!, row: r })),
  ]
    .sort((a, b) => +new Date(b.at) - +new Date(a.at))
    .slice(0, 8);
  const recent = recentItems.flatMap((it) => (it.kind === 'sosial' ? [it.post] : []));

  // Pictures for the Recently sent grid: fetched once for just these posts and
  // shared with the preview's cache, so opening one shows its media at once.
  const recentKey = recent.map((p) => p.id).join(',');
  useEffect(() => {
    const ids = recent.map((p) => p.id).filter((id) => !(id in previewMedia));
    if (!ids.length || !workspaceId) return;
    let stale = false;
    void (async () => {
      try {
        const map = await fetchMediaForPosts(createClient(), workspaceId, ids);
        if (stale) return;
        setPreviewMedia((prev) => {
          const next = { ...prev };
          for (const id of ids) next[id] = map[id] ?? [];
          return next;
        });
      } catch {
        // Couldn't load pictures: mark them done so the text tiles show
        // instead of empty squares (opening a post retries).
        if (stale) return;
        setPreviewMedia((prev) => {
          const next = { ...prev };
          for (const id of ids) if (!(id in next)) next[id] = [];
          return next;
        });
      }
    })();
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentKey, workspaceId]);

  // ---- top posts: interactions summed across the post's targets ----
  const statsByPost = useMemo(() => {
    const map = new Map<string, EngagementTotals>();
    for (const r of statsScoped) {
      if (!r.post_id) continue;
      map.set(r.post_id, addStats(map.get(r.post_id) ?? emptyTotals(), r));
    }
    return map;
  }, [statsScoped]);
  /** The numbers on one post's card. A post only on YouTube shows YouTube's. */
  const cardStats = (p: PostWithTargets): EngagementTotals | null => {
    const mixed = statsByPost.get(p.id);
    if (mixed) return mixed;
    const own = withSosial ? postStats.filter((r) => r.post_id === p.id && chanOk(r.channel_id)) : [];
    return own.length === 1 && (p.post_targets ?? []).length === 1 ? addStats(emptyTotals(), own[0]) : null;
  };
  const youtube = youtubeNumbers(
    ytChannels.map((c) => c.id),
    [
      ...(withSosial ? postStats : []).filter((r) => isYoutube(r.provider)).flatMap((r) => {
        const p = posts.find((x) => x.id === r.post_id);
        const target = p?.post_targets?.find((x) => x.channel_id === r.channel_id);
        const at = Date.parse(target?.sent_at ?? p?.sent_at ?? '');
        if (!p || !Number.isFinite(at)) return [];
        const title = String(target?.options?.ytTitle ?? '').trim() || p.title || p.body?.slice(0, 100) || t('untitled');
        return [{ channel_id: r.channel_id, id: p.id, title, href: target?.remote_url ?? null, at, likes: r.likes, comments: r.comments, views: r.views }];
      }),
      ...nativeAll.filter((r) => isYoutube(r.provider) && r.posted_at).map((r) => ({
        channel_id: r.channel_id, id: r.id, title: r.body || t('untitled'), href: r.url, at: Date.parse(r.posted_at!), likes: r.likes, comments: r.comments, views: r.views,
      })),
    ],
    [
      ...followerHistory.map((r) => ({ channel_id: r.channel_id, at: localDayOf(r.captured_on), followers: r.followers })),
      ...channelStats.map((r) => ({ channel_id: r.channel_id, at: Date.parse(r.fetched_at), followers: r.followers })),
    ],
    range.from,
    range.to,
  ).map((n) => ({ ...n, label: chanLabel(n.channelId), avatar: avatarOf(n.channelId) }));

  /** One avatar per account a post went out on (first occurrence wins). */
  const accountsOf = (p: PostWithTargets, targets = p.post_targets ?? []): { provider: string; avatar?: string }[] => {
    const seen = new Set<string>();
    const out: { provider: string; avatar?: string }[] = [];
    for (const tg of targets) {
      if (seen.has(tg.channel_id)) continue;
      seen.add(tg.channel_id);
      out.push({ provider: tg.provider, avatar: avatarOf(tg.channel_id) });
    }
    return out;
  };

  const topPosts: TopPost[] = useMemo(() => {
    const rows: TopPost[] = [];
    for (const r of nativeInRange) {
      const agg = addStats(emptyTotals(), r);
      rows.push({
        ...agg,
        id: `native:${r.id}`,
        title: r.body?.slice(0, 60) || providerMeta(r.provider).label,
        sentAt: r.posted_at,
        providers: [r.provider as ProviderKey],
        accounts: [{ provider: r.provider, avatar: avatarOf(r.channel_id) }],
        interactions: interactionsOf(agg),
        native: true,
        href: r.url ?? undefined,
      });
    }
    for (const p of sentInScope) {
      // Ranked by interactions, so YouTube is not in it (it has its own list).
      const ranked = (p.post_targets ?? []).filter((x) => !isYoutube(x.provider));
      if (!ranked.length) continue;
      const agg = statsByPost.get(p.id) ?? emptyTotals();
      const providers = [...new Set(ranked.map((t) => t.provider))];
      rows.push({
        ...agg,
        id: p.id,
        title: p.title || p.body?.slice(0, 60) || (requiresTitle(providers) ? t('untitled') : ''),
        sentAt: p.sent_at,
        providers,
        accounts: accountsOf(p, ranked),
        interactions: interactionsOf(agg),
      });
    }
    const dir = topSort.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) =>
      topSort.key === 'interactions'
        ? (a.interactions - b.interactions) * dir
        : (new Date(a.sentAt ?? 0).getTime() - new Date(b.sentAt ?? 0).getTime()) * dir,
    );
    return rows.slice(0, 5);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentInScope, nativeInRange, statsByPost, topSort]);

  // ---- channel performance table (latest snapshots, channel-filtered) ----
  const totalsBy = new Map<string, EngagementTotals>();
  for (const r of [...statsScoped, ...nativeScoped]) {
    totalsBy.set(r.channel_id, addStats(totalsBy.get(r.channel_id) ?? emptyTotals(), r));
  }
  const perfRows = channels
    .filter((c) => (c.status === 'connected' || c.status === 'expired') && !isYoutube(c.provider))
    .filter((c) => chanSel.length === 0 || chanSel.includes(c.id))
    .map((c) => {
      const tot = totalsBy.get(c.id);
      const snap = chanStatsScoped.find((s) => s.channel_id === c.id);
      const fol = snap?.followers ?? null;
      const sn = sent.filter((p) => (p.post_targets ?? []).some((t) => t.channel_id === c.id && t.status === 'sent')).length;
      return {
        ...(tot ?? emptyTotals()),
        channelId: c.id,
        provider: c.provider,
        label: c.display_name?.trim() || providerMeta(c.provider).label,
        avatar: channelAvatar(c.metadata),
        followers: fol,
        sent: sn,
        fetchedAt: snap?.fetched_at ?? null,
      };
    })
    .filter((r) => r.sent > 0 || r.followers !== null || totalsBy.has(r.channelId));
  const chanEng = (r: EngagementTotals & { followers: number | null }): string | null => {
    const pct = engagementRate(interactionsOf(r), r.followers);
    return pct === null ? null : `${pct.toFixed(1)}%`;
  };

  // ---- performance over time: the selected stat card, bucketed ----
  // Every calendar day of the range is a bucket (weekly past ~2 months), days
  // with nothing published stay at 0. Post stats are latest-only, so a post's
  // interactions count on the day it went out. Followers come from p77's daily
  // history plus the latest snapshot: each channel's last known total carries
  // forward, and days before the first capture are a gap, not a guess.
  const seriesFor = (metric: PerfMetric): { label: string; value: number | null }[] => {
    const { buckets } = rangeBuckets(range.from, range.to);
    const label = (t: number): string => new Date(t).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' });
    if (metric === 'followers') {
      const captures = [
        ...followerHistoryScoped.map((r) => ({ channel_id: r.channel_id, at: localDayOf(r.captured_on), followers: r.followers })),
        ...chanStatsScoped.map((r) => ({ channel_id: r.channel_id, at: new Date(r.fetched_at).getTime(), followers: r.followers })),
      ];
      const values = followerSeries(buckets, captures);
      return buckets.map((b, i) => ({ label: label(b.start), value: values[i] }));
    }
    const events = [
      ...sentInScope.map((p) => ({
        at: p.sent_at ? new Date(p.sent_at).getTime() : Number.NaN,
        value: metric === 'posts' ? 1 : interactionsOf(statsByPost.get(p.id)),
      })),
      ...nativeInRange.map((r) => ({
        at: r.posted_at ? new Date(r.posted_at).getTime() : Number.NaN,
        value: metric === 'posts' ? 1 : interactionsOf(r),
      })),
    ].filter((e) => Number.isFinite(e.at));
    const filled = fillBuckets(buckets, events);
    if (metric === 'engagement') {
      return filled.map((b) => {
        const pct = hasFollowers ? engagementRate(b.value, followers) : null;
        return { label: label(b.start), value: pct === null ? 0 : Number(pct.toFixed(2)) };
      });
    }
    return filled.map((b) => ({ label: label(b.start), value: b.value }));
  };
  // One row per bucket with a column per selected metric (single metric:
  // the column is `value`, as the one-series chart expects).
  const perfSeries = useMemo(() => {
    const cols = perfMetrics.map((m) => seriesFor(m));
    return cols[0].map((row, i) => {
      const out: Record<string, string | number | null> = { label: row.label, value: row.value };
      perfMetrics.forEach((m, k) => {
        out[m] = cols[k][i]?.value ?? null;
      });
      return out;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentInScope, nativeInRange, statsByPost, range, perfMetrics, followers, hasFollowers, followerHistoryScoped, chanStatsScoped]);
  const perfXInterval = Math.max(0, Math.ceil(perfSeries.length / 8) - 1);
  const perfDesc: Record<PerfMetric, string> = {
    posts: t('anXDescPosts'),
    followers: t('anXDescFollowers'),
    engagement: t('anXDescEng'),
    interactions: t('anXDescInter'),
  };
  const chartLabels = { type: t('anChartType'), line: t('anChartLine'), bar: t('anChartBar') };
  const perfFmt = (v: string | number): string =>
    perfMetric === 'engagement' ? `${Number(v).toFixed(1)}%` : full(Number(v));

  // ---- channel breakdown: interactions + audience per channel, biggest first ----
  const breakdown = perfRows
    .map((r) => ({ r, total: interactionsOf(r) }))
    .sort((a, b) => b.total - a.total);
  const breakdownMax = Math.max(1, ...breakdown.map((b) => b.total));
  const breakdownRows: HBarRow[] = breakdown.map(({ r, total }) => ({
    key: r.channelId,
    label: (
      <span className="flex items-center gap-2">
        <ChannelAvatar provider={r.provider} avatar={r.avatar} size={24} />
        <span className="truncate">{r.label}</span>
      </span>
    ),
    value: total,
    max: breakdownMax,
    color: 'var(--color-bolt)',
    trailing: full(total),
    hint: `${r.followers === null ? '-' : full(r.followers)} ${t('anFollowersWord')} · ${chanEng(r) ?? '-'} ${t('anEngagementWord')} · ${r.sent} ${t('anSentWord')}`,
  }));

  // ---- exports ----
  const stamp = new Date().toISOString().slice(0, 10);
  // YouTube goes out as its own table, never next to a rate or a total.
  const ytHead = ['YouTube channel', 'Subscribers', 'Videos', 'Views', 'Likes', 'Comments'];
  const ytRows = youtube.map((y) => [y.label, y.subscribers, y.videos, y.views, y.likes, y.comments]);
  const exportCsv = (): void => {
    const lines = [
      `Sosial analytics,${range.label},exported ${stamp}`,
      '',
      'Channel,Followers,Likes,Comments,Shares,Saves,Clicks,Views,Engagement,Sent',
      ...perfRows.map((r) =>
        [
          csvCell(r.label),
          r.followers ?? '',
          r.likes,
          r.comments,
          r.shares,
          r.saves,
          r.clicks,
          r.views ?? '',
          chanEng(r) ?? '',
          r.sent,
        ].join(','),
      ),
      '',
      'Top posts,Sent,Channels,Likes,Comments,Shares,Saves,Clicks,Views,Interactions',
      ...topPosts.map((p) =>
        [
          csvCell(p.title),
          p.sentAt ? new Date(p.sentAt).toISOString().slice(0, 10) : '',
          csvCell(p.providers.map((pv) => providerMeta(pv).label).join(' + ')),
          p.likes,
          p.comments,
          p.shares,
          p.saves,
          p.clicks,
          p.views ?? '',
          p.interactions,
        ].join(','),
      ),
      ...(ytRows.length ? ['', ytHead.join(','), ...ytRows.map((r) => r.map(csvCell).join(','))] : []),
    ];
    download(`sosial-analytics-${stamp}.csv`, 'text/csv', lines.join('\n'));
  };

  const exportMarkdown = (): void => {
    const md = [
      `# Sosial analytics, ${range.label}`,
      `Exported ${stamp}`,
      '',
      `**Posts:** ${sent.length} · **Followers:** ${hasFollowers ? followers.toLocaleString('en-US') : '-'} · **Reactions:** ${likes.toLocaleString('en-US')} · **Comments:** ${comments.toLocaleString('en-US')} · **Eng. rate:** ${eng ?? '-'} · **Views:** ${hasViews ? views.toLocaleString('en-US') : '-'}`,
      '',
      '## Channels',
      '',
      '| Channel | Followers | Likes | Comments | Shares | Saves | Clicks | Views | Engagement | Sent |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...perfRows.map(
        (r) =>
          `| ${r.label} | ${r.followers ?? '-'} | ${r.likes} | ${r.comments} | ${r.shares} | ${r.saves} | ${r.clicks} | ${r.views ?? '-'} | ${chanEng(r) ?? '-'} | ${r.sent} |`,
      ),
      '',
      '## Top posts',
      '',
      '| Post | Sent | Channels | Likes | Comments | Shares | Saves | Clicks | Views | Interactions |',
      '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...topPosts.map(
        (p) =>
          `| ${p.title.replace(/\|/g, '\\|').slice(0, 80)} | ${p.sentAt ? new Date(p.sentAt).toISOString().slice(0, 10) : '-'} | ${p.providers.map((pv) => providerMeta(pv).label).join(' + ')} | ${p.likes} | ${p.comments} | ${p.shares} | ${p.saves} | ${p.clicks} | ${p.views ?? '-'} | ${p.interactions} |`,
      ),
      '',
      ...(ytRows.length
        ? ['## YouTube', '', `| ${ytHead.join(' | ')} |`, '| --- | ---: | ---: | ---: | ---: | ---: |', ...ytRows.map((r) => `| ${r.map((v) => String(v ?? '-').replace(/\|/g, '\\|')).join(' | ')} |`), '']
        : []),
    ];
    download(`sosial-analytics-${stamp}.md`, 'text/markdown', md.join('\n'));
  };

  const exportPdf = (): void => {
    const row = (cells: string[]): string =>
      `<tr>${cells.map((c, i) => `<td style="padding:7px 10px;border-bottom:1px solid #eee;${i > 0 ? 'text-align:right;' : ''}font-size:12px;">${c}</td>`).join('')}</tr>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Sosial analytics, ${range.label}</title></head><body style="font-family:system-ui,sans-serif;color:#1C1A14;max-width:900px;margin:32px auto;padding:0 24px;">
<h1 style="font-size:22px;">Sosial analytics, ${range.label}</h1>
<p style="color:#666;font-size:12px;">Exported ${stamp}${chanSel.length ? ` · Channels: ${chanSelLabels().join(', ')}` : ''}</p>
<p style="font-size:13px;"><b>Posts:</b> ${sent.length} · <b>Followers:</b> ${hasFollowers ? followers.toLocaleString('en-US') : '-'} · <b>Reactions:</b> ${likes.toLocaleString('en-US')} · <b>Comments:</b> ${comments.toLocaleString('en-US')} · <b>Eng. rate:</b> ${eng ?? '-'} · <b>Views:</b> ${hasViews ? views.toLocaleString('en-US') : '-'}</p>
<h2 style="font-size:16px;margin-top:28px;">${t('anPdfChannelsH')}</h2>
<table style="border-collapse:collapse;width:100%;"><thead><tr>${['Channel', 'Followers', 'Likes', 'Comments', 'Shares', 'Saves', 'Clicks', 'Views', 'Engagement', 'Sent'].map((h, i) => `<th style="text-align:${i === 0 ? 'left' : 'right'};padding:7px 10px;border-bottom:2px solid #1C1A14;font-size:12px;">${h}</th>`).join('')}</tr></thead><tbody>
${perfRows.map((r) => row([r.label, r.followers === null ? '-' : String(r.followers), String(r.likes), String(r.comments), String(r.shares), String(r.saves), String(r.clicks), r.views === null ? '-' : String(r.views), chanEng(r) ?? '-', String(r.sent)])).join('')}
</tbody></table>
<h2 style="font-size:16px;margin-top:28px;">${t('anPdfTopH')}</h2>
<table style="border-collapse:collapse;width:100%;"><thead><tr>${['Post', 'Sent', 'Channels', 'Likes', 'Comments', 'Shares', 'Saves', 'Clicks', 'Views', 'Interactions'].map((h, i) => `<th style="text-align:${i < 3 ? 'left' : 'right'};padding:7px 10px;border-bottom:2px solid #1C1A14;font-size:12px;">${h}</th>`).join('')}</tr></thead><tbody>
${topPosts.map((p) => `<tr>${[p.title.slice(0, 90), p.sentAt ? new Date(p.sentAt).toISOString().slice(0, 10) : '-', p.providers.map((pv) => providerMeta(pv).label).join(' + ')].map((c) => `<td style="padding:7px 10px;border-bottom:1px solid #eee;font-size:12px;">${c}</td>`).join('')}${[p.likes, p.comments, p.shares, p.saves, p.clicks, p.views ?? '-', p.interactions].map((c) => `<td style="padding:7px 10px;border-bottom:1px solid #eee;font-size:12px;text-align:right;">${c}</td>`).join('')}</tr>`).join('')}
</tbody></table>
${ytRows.length ? `<h2 style="font-size:16px;margin-top:28px;">YouTube</h2>
<table style="border-collapse:collapse;width:100%;"><tbody>${[ytHead, ...ytRows].map((r) => row(r.map((v) => String(v ?? '-')))).join('')}</tbody></table>` : ''}
<p style="color:#666;font-size:11px;margin-top:24px;">Interactions = likes and reactions + comments received + shares (reposts and quotes) + saves, from your audience only (your own replies and likes are excluded). Clicks are counted and shown separately, not in interactions. Engagement = interactions ÷ followers. Follower and engagement figures are the latest snapshots.</p>
</body></html>`;
    const w = window.open('', '_blank', 'width=900,height=700');
    if (!w) return;
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 400);
  };

  const toggleChan = (p: string): void =>
    setChanSel((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  const pipeTotal = Math.max(1, drafts + queued + sent.length + failed);

  return (
    <div className="w-full pt-3 sm:px-2 sm:pt-4 lg:px-0 lg:pt-8">
      {/* Header: title + the range in words, export on the right. */}
      <div className="flex flex-wrap items-end justify-between gap-3 lg:items-center">
        <div>
          <h1 className="page-title font-display text-2xl font-extrabold tracking-tight sm:text-3xl">
            <span className="lg:hidden">{t('anH1')}</span>
            <span className="hidden lg:inline">{nav('analytics')}</span>
          </h1>
          <p className="mt-0.5 text-sm text-muted lg:hidden">
            {range.label}
            {chanSel.length ? ` · ${chanSelLabels().join(', ')}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
        <AnalyticsSync
          workspaceId={workspaceId}
          lastFetchedAt={channelStats.reduce<string | null>((m, r) => (r.fetched_at && (!m || r.fetched_at > m) ? r.fetched_at : m), null)}
        />
        {locked ? null : (
        <Popover open={exportOpen} onOpenChange={setExportOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-card px-4 text-xs font-bold text-soft transition hover:bg-surface"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {t('anExport')}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-2" align="end">
            <p className="px-2 pt-1 pb-2 text-[11px] font-extrabold uppercase tracking-wide text-faint">{t('anExportReport')}</p>
            <div className="space-y-1">
              <ExportOption
                icon={<FileText className="h-4 w-4" aria-hidden="true" />}
                title="CSV"
                subtitle={t('anCsvSub')}
                onClick={() => {
                  exportCsv();
                  setExportOpen(false);
                }}
              />
              <ExportOption
                icon={<Download className="h-4 w-4" aria-hidden="true" />}
                title="Markdown"
                subtitle={t('anMdSub')}
                onClick={() => {
                  exportMarkdown();
                  setExportOpen(false);
                }}
              />
              <ExportOption
                icon={<FileDown className="h-4 w-4" aria-hidden="true" />}
                title="PDF"
                subtitle={t('anPdfSub')}
                onClick={() => {
                  exportPdf();
                  setExportOpen(false);
                }}
              />
            </div>
          </PopoverContent>
        </Popover>
        )}
        </div>
      </div>

      {/* Controls: range switch, then the channel filter as one swipeable row. */}
      <div className="mt-4 flex flex-col gap-2.5 lg:mt-6 lg:flex-row lg:flex-wrap lg:items-center" data-tour="analytics-range">
        {/* Free plan: the last 7 days only (p324). */}
        {locked ? <PaidToolNote text="flRange" className="shrink-0" /> : (
        <Popover open={calOpen} onOpenChange={setCalOpen}>
          <PopoverAnchor asChild>
            <div className="max-w-full shrink-0">
              <SegmentedPills
                ariaLabel={t('anCustom')}
                value={preset}
                onChange={setPreset}
                size="md"
                options={[
                  ...PRESETS.filter((p) => p.id !== 'custom').map((p) => ({
                    value: p.id,
                    label: t(p.key ?? p.label),
                  })),
                  {
                    value: 'custom' as const,
                    onSelect: () => {
                      setPreset('custom');
                      setCalOpen(true);
                    },
                    label: (
                      <>
                        <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                        {preset === 'custom' && custom?.from ? range.label : t('anCustom')}
                      </>
                    ),
                  },
                ]}
              />
            </div>
          </PopoverAnchor>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar mode="range" defaultMonth={custom?.from} selected={custom} onSelect={setCustom} numberOfMonths={1} />
            <div className="flex items-center justify-between gap-2 border-t border-line-soft p-3">
              <button
                type="button"
                onClick={() => setCustom(undefined)}
                className="rounded-full px-3 py-1.5 text-xs font-bold text-muted transition hover:text-ink"
              >
                {t('cpClear')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPreset('custom');
                  setCalOpen(false);
                }}
                className="rounded-full bg-accent px-4 py-1.5 text-xs font-bold text-on-accent transition hover:bg-accent-bright"
              >
                {t('hubSave')}
              </button>
            </div>
          </PopoverContent>
        </Popover>
        )}
        <div className="no-scrollbar -mx-1 flex min-w-0 gap-1.5 overflow-x-auto px-1 lg:order-1 lg:mx-0 lg:basis-full lg:flex-wrap lg:px-0" role="group" aria-label={t('anFilterChan')}>
          <button
            type="button"
            aria-pressed={chanSel.length === 0}
            onClick={() => setChanSel([])}
            className={`h-9 shrink-0 rounded-full border px-3.5 text-xs font-bold transition ${
              chanSel.length === 0 ? 'border-ink bg-ink text-bone' : 'border-line bg-card text-muted hover:text-ink'
            }`}
          >
            {t('calAllChannels')}
          </button>
          {connectedChannels.map((c) => {
            const on = chanSel.includes(c.id);
            const name = c.display_name || providerMeta(c.provider).label;
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggleChan(c.id)}
                title={`${name} · ${providerMeta(c.provider).label}`}
                className={`flex h-9 shrink-0 items-center gap-2 rounded-full border pr-3.5 pl-1 text-xs font-bold transition ${
                  on ? 'border-ink bg-ink text-bone' : 'border-line bg-card text-soft hover:border-faint'
                }`}
              >
                <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={26} />
                <span className="max-w-32 truncate">{name}</span>
              </button>
            );
          })}
        </div>
        <div className="shrink-0 lg:ml-auto">
          <SegmentedPills
            ariaLabel={t('anSrcAria')}
            size="sm"
            value={source}
            onChange={setSource}
            options={[
              { value: 'all' as const, label: t('anSrcAll') },
              { value: 'sosial' as const, label: t('anSrcSosial') },
              { value: 'native' as const, label: t('anSrcNative') },
            ]}
          />
        </div>
      </div>

      {/* Hero: the four numbers as tabs over one chart, like a real analytics
          home. Picking a number redraws the chart below it. */}
      {onlyYoutube ? null : (
      <Card className="mt-4 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4" role="group" aria-label={t('anPerfChart')} data-tour="analytics-metrics">
          {stats.map((s, i) => {
            const on = perfMetrics.includes(s.metric);
            const dot = PERF_COLORS[s.metric];
            return (
              <div
                key={s.label}
                role="checkbox"
                tabIndex={0}
                aria-checked={on}
                aria-label={fill(t('anShowChart'), { label: s.label })}
                onClick={() => togglePerf(s.metric)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    togglePerf(s.metric);
                  }
                }}
                className={`relative cursor-pointer border-line p-4 text-left transition sm:p-5 ${
                  i % 2 === 1 ? 'border-l' : ''
                } ${i > 1 ? 'border-t lg:border-t-0' : ''} ${i > 0 ? 'lg:border-l' : ''} ${
                  on ? 'bg-card' : 'bg-surface/50 hover:bg-surface'
                }`}
              >
                {on ? <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: perfMetrics.length > 1 ? dot : 'var(--color-accent)' }} aria-hidden="true" /> : null}
                <div className="flex items-center justify-between gap-2">
                  <span className={`flex items-center gap-1.5 text-xs font-bold ${on ? 'text-ink' : 'text-muted'}`}>
                    <s.icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {s.label}
                  </span>
                  {/* Opens downward: the card clips anything above its top edge. */}
                  <Tooltip content={s.hint} align="end" side="bottom">
                    <button
                      type="button"
                      aria-label={s.hint}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      className="grid h-5 w-5 place-items-center rounded-full text-faint transition hover:text-ink"
                    >
                      <Info className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
                <p className="mt-2 font-display text-[1.75rem] font-extrabold leading-none tracking-tight tabular-nums sm:text-[2rem]">
                  {s.value}
                </p>
                {s.note ? <p className="mt-1.5 text-[10px] leading-tight text-faint">{s.note}</p> : null}
              </div>
            );
          })}
        </div>
        <div className="border-t border-line px-4 pt-4 pb-3 sm:px-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              {perfMetrics.length > 1 ? t('anPerfPickMore') : `${perfDesc[perfMetric]} · ${range.label.toLowerCase()}`}
            </p>
            <ChartModeToggle value={perfMode} onChange={setPerfMode} labels={chartLabels} />
          </div>
          {perfMetrics.length > 1 ? (
            <>
              <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                {perfSeriesDefs.map((d) => (
                  <span key={d.key} className="inline-flex items-center gap-1.5 text-xs font-bold text-soft">
                    <span className="h-2.5 w-4 rounded-sm" style={{ background: d.color }} aria-hidden="true" />
                    {d.label}
                  </span>
                ))}
              </div>
              <ChartMulti mode={perfMode} data={perfSeries} series={perfSeriesDefs} labelKey="label" height={260} xInterval={perfXInterval} />
            </>
          ) : (
            <ChartTrend
              mode={perfMode}
              data={perfSeries}
              dataKey="value"
              labelKey="label"
              color="var(--color-chart)"
              height={260}
              xInterval={perfXInterval}
              formatter={perfFmt}
            />
          )}
        </div>
      </Card>
      )}

      <YoutubeCard channels={youtube} rangeLabel={range.label} alone={onlyYoutube} basic={locked} />

      <ShopSalesCard
        channels={shopChannels}
        posts={posts}
        from={range.from}
        to={range.to}
        rangeLabel={range.label}
      />
      <ShopVideosCard
        workspaceId={workspaceId}
        channels={shopChannels}
        from={range.from}
        to={range.to}
        rangeLabel={range.label}
      />

      {onlyYoutube ? null : (
      <PaidAnalytics locked={locked}>
      <div className={`${locked ? '' : 'mt-4 '}grid grid-cols-1 gap-4 lg:grid-cols-3`}>
        {/* Top posts: ranked rows with each post's numbers, not a wide table. */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>{t('anTopPosts')}</CardTitle>
                <CardDescription>{fill(t('anTopDesc'), { range: range.label })}</CardDescription>
              </div>
              <SegmentedPills
                ariaLabel={t('anXSortTop')}
                size="sm"
                value={topSort.key}
                onChange={(k) => setTopSort({ key: k, dir: 'desc' })}
                options={[
                  { value: 'interactions', label: t('anXMostEngaged') },
                  { value: 'sent_at', label: t('anXNewest') },
                ]}
              />
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            {topPosts.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">{t('anNoSent')}</p>
            ) : (
              <ol className="divide-y divide-line-soft">
                {topPosts.map((p, i) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (p.native) {
                          if (p.href) window.open(p.href, '_blank', 'noopener,noreferrer');
                          return;
                        }
                        const fullPost = sent.find((s) => s.id === p.id);
                        if (fullPost) {
                          openPreview(fullPost, p);
                        }
                      }}
                      className="group flex w-full items-center gap-3 py-3 text-left"
                    >
                      <span className="w-5 shrink-0 text-center font-display text-sm font-extrabold tabular-nums text-faint">
                        {i + 1}
                      </span>
                      <ChannelAvatarStack accounts={p.accounts} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold group-hover:underline">{p.title || t('untitled')}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                          <span>{fmtDate(p.sentAt, locale)}</span>
                          {p.native ? (
                            <span className="pill border border-line bg-paper font-bold text-muted">{t('anSrcNative')}</span>
                          ) : null}
                          <span className="inline-flex items-center gap-1">
                            <Heart className="h-3 w-3" aria-hidden="true" />
                            {full(p.likes)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <MessageCircle className="h-3 w-3" aria-hidden="true" />
                            {full(p.comments)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Repeat2 className="h-3 w-3" aria-hidden="true" />
                            {full(p.shares)}
                          </span>
                          {p.views !== null ? (
                            <span className="inline-flex items-center gap-1">
                              <Eye className="h-3 w-3" aria-hidden="true" />
                              {full(p.views)}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-display text-lg font-extrabold leading-none tabular-nums">{full(p.interactions)}</span>
                        <span className="text-[10px] font-bold uppercase tracking-wide text-faint">{t('anTotalInt')}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        {/* Channel breakdown */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>{t('anChanBreakdown')}</CardTitle>
              {breakdown.length > 4 ? (
                <button type="button" onClick={() => setBreakdownOpen(true)} className="text-xs font-bold text-ink hover:underline">
                  {t('anXSeeAll')}
                </button>
              ) : (
                <Link href="/channels" className="text-xs font-bold text-ink hover:underline">
                  {t('anXManage')}
                </Link>
              )}
            </div>
            <CardDescription>{t('anChanDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="pt-1">
            {breakdown.length === 0 ? (
              <p className="text-sm text-muted">{t('anXEmpty')}</p>
            ) : (
              <>
                <HBarList rows={breakdownRows.slice(0, 5)} />
                {breakdown.length > 5 ? (
                  <button
                    type="button"
                    onClick={() => setBreakdownOpen(true)}
                    className="mt-3 w-full rounded-full bg-surface px-3 py-2 text-xs font-bold text-ink transition hover:bg-line-soft"
                  >
                    {fill(t('anSeeAllN'), { n: breakdown.length })}
                  </button>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>
      </PaidAnalytics>
      )}

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Pipeline as one stacked bar with a legend: where everything stands. */}
        <Card>
          <CardHeader>
            <CardTitle>{t('anPipeline')}</CardTitle>
            <CardDescription>{range.label}</CardDescription>
          </CardHeader>
          <CardContent className="pt-1">
            <div className="flex h-3 overflow-hidden rounded-full bg-surface" aria-hidden="true">
              {funnel.map((f) =>
                f.value > 0 ? (
                  <span
                    key={f.label}
                    style={{ width: `${(f.value / pipeTotal) * 100}%`, background: f.color === 'var(--color-surface)' ? '#9A958B' : f.color }}
                  />
                ) : null,
              )}
            </div>
            <ul className="mt-4 space-y-1">
              {funnel.map((f) => (
                <li key={f.label}>
                  <Link href={f.href} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 transition hover:bg-surface">
                    <StatusIcon status={f.status} className="h-4 w-4" />
                    <span className="flex-1 text-sm font-bold text-soft">{f.label}</span>
                    <span className="font-display text-base font-extrabold tabular-nums">{f.value}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        {/* Rhythm: weekly volume and best weekday side by side. */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>{t('anPerWeek')}</CardTitle>
                <CardDescription>best: {weekMax}/wk</CardDescription>
              </div>
              <ChartModeToggle value={rhythmMode} onChange={setRhythmMode} labels={chartLabels} />
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-6 pt-1 md:grid-cols-2">
            <ChartTrend mode={rhythmMode} data={weeks} dataKey="count" labelKey="label" height={176} formatter={(v) => `${v} sent`} />
            <div>
              <p className="mb-2 text-xs font-bold text-muted">{t('anPerWeekday')}</p>
              <ChartTrend mode={rhythmMode} data={weekdayData} dataKey="count" labelKey="label" height={156} formatter={(v) => `${v} sent`} />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Recently sent: the posts themselves, picture first, like a feed grid.
          Every one here is sent, so no status pill; numbers only when there are some. */}
      <Card className="mt-4">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>{t('anRecent')}</CardTitle>
            <Link href="/queue" className="text-xs font-medium text-muted hover:text-ink">
              {t('tabQueue')} →
            </Link>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {recentItems.length === 0 ? (
            <p className="text-sm text-muted">{t('anNoSends')}</p>
          ) : (
            // A grid of equal cards. The picture sits in a small fixed frame and is
            // shown whole (fitted, never cropped); the text, the networks it went to
            // and the date sit inside the card.
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {recentItems.map((it) => {
                if (it.kind === 'native') {
                  const r = it.row;
                  const net = providerMeta(r.provider).label;
                  const inner = (
                    <>
                      {r.thumbnail ? (
                        <span className="relative flex h-32 items-center justify-center overflow-hidden bg-paper-dim">
                          <SafeImg src={r.thumbnail} alt="" loading="lazy" className="block max-h-full max-w-full object-contain" />
                        </span>
                      ) : null}
                      <span className="flex flex-1 flex-col p-3">
                        <span className="mb-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-muted">
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          {fill(t('directOn'), { p: net })}
                        </span>
                        {r.body ? (
                          <span
                            className={`block break-words text-ink ${
                              r.thumbnail ? 'line-clamp-3 text-[13px] leading-snug' : 'line-clamp-[8] font-display text-[15px] leading-snug font-medium tracking-tight'
                            }`}
                          >
                            {r.body}
                          </span>
                        ) : null}
                        <span className="mt-auto flex items-center gap-2 pt-2.5 text-xs text-muted">
                          <span title={net} className="flex shrink-0 rounded-full ring-2 ring-surface dark:outline dark:outline-1 dark:-outline-offset-1 dark:outline-white/25">
                            <BrandIcon provider={r.provider as BrandProvider} className="block h-[18px] w-[18px]" />
                          </span>
                          <span className="tabular-nums">{fmtDate(r.posted_at, locale)}</span>
                          {r.likes + r.comments > 0 ? (
                            <span className="ml-auto flex items-center gap-2.5 tabular-nums">
                              {r.likes > 0 ? (
                                <span className="inline-flex items-center gap-1">
                                  <Heart className="h-3 w-3" aria-hidden="true" />
                                  {full(r.likes)}
                                </span>
                              ) : null}
                              {r.comments > 0 ? (
                                <span className="inline-flex items-center gap-1">
                                  <MessageCircle className="h-3 w-3" aria-hidden="true" />
                                  {full(r.comments)}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </>
                  );
                  const cls =
                    'group flex h-full w-full flex-col overflow-hidden rounded-2xl border border-line-soft bg-surface text-left transition hover:border-line';
                  return (
                    <li key={`native:${r.id}`}>
                      {r.url ? (
                        <a href={r.url} target="_blank" rel="noopener noreferrer" className={cls}>
                          {inner}
                        </a>
                      ) : (
                        <div className={cls}>{inner}</div>
                      )}
                    </li>
                  );
                }
                const p = it.post;
                const providers = [...new Set((p.post_targets ?? []).map((tg) => tg.provider))];
                const agg = cardStats(p);
                const text = p.title || p.body || (requiresTitle(providers) ? t('untitled') : '');
                const list = previewMedia[p.id] ?? [];
                const first = list[0];
                const src = first
                  ? first.kind === 'image' && first.signed_url
                    ? imageThumb(first.signed_url, THUMB_WIDTHS.md)
                    : (first.thumb_url ?? '')
                  : '';
                const loading = !(p.id in previewMedia);
                // Known size reserves the space (no jump as it loads); very tall or
                // very wide media is kept within 9:16 to 16:9.
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => openPreview(p, agg)}
                      className="group flex h-full w-full flex-col overflow-hidden rounded-2xl border border-line-soft bg-surface text-left transition hover:border-line"
                    >
                      {src ? (
                        <span className="relative flex h-32 items-center justify-center overflow-hidden bg-paper-dim">
                          <SafeImg
                            src={src}
                            alt=""
                            loading="lazy"
                            className="block max-h-full max-w-full object-contain"
                          />
                          {first?.kind === 'video' ? (
                            <span className="absolute right-2 bottom-2 flex h-6 w-6 items-center justify-center rounded-full bg-black/55" aria-hidden="true">
                              <span className="ml-0.5 h-0 w-0 border-y-[5px] border-l-[8px] border-y-transparent border-l-white" />
                            </span>
                          ) : null}
                          {list.length > 1 ? (
                            <span className="absolute top-2 right-2 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums">
                              1/{list.length}
                            </span>
                          ) : null}
                        </span>
                      ) : loading ? (
                        <span className="block h-32 animate-pulse bg-paper-dim" aria-hidden="true" />
                      ) : null}

                      <span className="flex flex-1 flex-col p-3">
                        {text ? (
                          <span
                            className={`block break-words text-ink ${
                              src ? 'line-clamp-3 text-[13px] leading-snug' : 'line-clamp-[8] font-display text-[15px] leading-snug font-medium tracking-tight'
                            }`}
                          >
                            {text}
                          </span>
                        ) : null}
                        <span className="mt-auto flex items-center gap-2 pt-2.5 text-xs text-muted">
                          <span className="flex shrink-0 items-center -space-x-1" aria-label={providers.map((pv) => providerMeta(pv).label).join(', ')}>
                            {providers.slice(0, 6).map((pv) => (
                              // The faint inner edge keeps black logos (X, TikTok, Threads) round on a dark card.
                              <span
                                key={pv}
                                title={providerMeta(pv).label}
                                className="flex shrink-0 rounded-full ring-2 ring-surface dark:outline dark:outline-1 dark:-outline-offset-1 dark:outline-white/25"
                              >
                                <BrandIcon provider={pv as BrandProvider} className="block h-[18px] w-[18px]" />
                              </span>
                            ))}
                            {providers.length > 6 ? (
                              <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-paper-dim px-1 text-[10px] font-medium text-soft ring-2 ring-surface">
                                +{providers.length - 6}
                              </span>
                            ) : null}
                          </span>
                          <span className="tabular-nums">{fmtDate(p.sent_at, locale)}</span>
                          {agg && agg.likes + agg.comments > 0 ? (
                            <span className="ml-auto flex items-center gap-2.5 tabular-nums">
                              {agg.likes > 0 ? (
                                <span className="inline-flex items-center gap-1">
                                  <Heart className="h-3 w-3" aria-hidden="true" />
                                  {full(agg.likes)}
                                </span>
                              ) : null}
                              {agg.comments > 0 ? (
                                <span className="inline-flex items-center gap-1">
                                  <MessageCircle className="h-3 w-3" aria-hidden="true" />
                                  {full(agg.comments)}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <p className="mt-4 mb-2 px-1 text-xs leading-relaxed text-faint">{t('anStatsNote')}</p>

      {/* Comment report and best times: paid (the same offer is already shown above). */}
      {locked ? null : (
      <>
      <div data-tour="analytics-comments">
        <CommentReportCard
          rows={reportRows}
          rangeLabel={range.label}
          channelLabel={(channelId, provider) => authorOf(channelId, provider).name}
          channelAvatar={avatarOf}
        />
      </div>

      {/* When to post (per channel) and the posting grade and streak. */}
      <PostingInsights
        part="heatmap"
        workspaceId={workspaceId}
        channels={channels.map((c) => ({
          handle: c.handle,
          id: c.id,
          provider: c.provider,
          display_name: c.display_name,
          status: c.status,
          avatar: channelAvatar(c.metadata),
        }))}
      />
      </>
      )}

      <PostPreviewDialog post={preview} onClose={() => setPreview(null)} />
      <ChannelBreakdownDialog
        open={breakdownOpen}
        onClose={() => setBreakdownOpen(false)}
        rows={breakdownRows}
        subtitle={`${t('anChanDesc')} · ${range.label.toLowerCase()}`}
      />
    </div>
  );
}

function ExportOption({
  icon,
  title,
  subtitle,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-paper-dim"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-paper-dim text-ink">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-extrabold text-ink">{title}</span>
        <span className="block truncate text-[11px] text-muted">{subtitle}</span>
      </span>
    </button>
  );
}
