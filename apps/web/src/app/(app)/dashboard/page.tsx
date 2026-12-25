import Link from 'next/link';
import { Suspense } from 'react';
import ProfileLinkStrip from '@/components/ProfileLinkStrip';
import { redirect } from 'next/navigation';
import { CalendarDays, ChartColumn, Clock, Link2, Plus } from '@/components/icons';
import SendIcon from '@/components/SendIcon';
import { channelAvatar } from '@/lib/channelAvatar';
import AnalyticsCard from '@/components/LazyAnalyticsCard';
import ConnectFirst from '@/components/ConnectFirst';
import { FreePostsMeter } from '@/components/FreePlanLimits';
import { getEntitlement } from '@/lib/billing/entitlement';
import { trialAvailable } from '@/lib/billing/trial';
import { FirstRunChecklist, TrialCountdown } from '@/components/DashboardStart';
import DashboardRecentActivity from '@/components/DashboardRecentActivity';
import PostingInsights from '@/components/PostingInsights';
import type { RecentActivityItem } from '@/components/RecentActivityCarousel';
import ScheduleXBoard from '@/components/LazyScheduleBoard';
import { Card } from '@/components/ui/card';
import { providerMeta } from '@/lib/providers';
import { chainPartsByChain, isChainHead } from '@/lib/chains';
import { primaryTarget } from '@/lib/postTargets';
import { fetchChannels, fetchMediaForPosts, fetchPostsLite } from '@/lib/posts';
import { addDays, dayKey } from '@/lib/format';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { getLocale } from '@/lib/i18n/server';
import { translator, fill, type Locale } from '@/lib/i18n/locales';
import { appMessages } from '@/lib/i18n/app';

export const metadata = { title: 'Dashboard' };


export const dynamic = 'force-dynamic';

const greeting = (locale: Locale): string => {
  const h = new Date().getHours();
  const t = translator(appMessages, locale);
  if (h < 5) return t('gLate');
  if (h < 12) return t('gMorning');
  if (h < 18) return t('gAfternoon');
  return t('gEvening');
};

const timeAgo = (iso: string | null, t: (k: string) => string): string => {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1) return t('justNow');
  if (m < 60) return fill(t('agoMin'), { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return fill(t('agoHour'), { n: h });
  const d = Math.floor(h / 24);
  return d === 1 ? t('yesterday') : fill(t('agoDay'), { n: d });
};

const fmtTime = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

const fmtDay = (iso: string | null, t: (k: string) => string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = dayKey(new Date());
  const tomorrow = dayKey(addDays(new Date(), 1));
  const k = dayKey(d);
  if (k === today) return t('today');
  if (k === tomorrow) return t('tomorrow');
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** Home: date + greeting, a KPI strip, recent posts and this week on the left;
 *  the analytics snapshot on the right. */
export default async function DashboardPage() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const locale = await getLocale();
  const t = translator(appMessages, locale);
  const sb = await createClient();
  const [posts, channels, entitlement] = await Promise.all([
    fetchPostsLite(sb, ctx.workspace.id),
    fetchChannels(sb, ctx.workspace.id),
    getEntitlement(ctx.workspace.id),
  ]);

  const now = Date.now();
  const dayMs = 24 * 3600_000;
  // Chains read as one post everywhere: group by chain_id, keep the head.
  const parts = chainPartsByChain(posts);
  const avatarByChannel = new Map(channels.map((c) => [c.id, channelAvatar(c.metadata)]));
  const avatarOf = (channelId: string): string | undefined => avatarByChannel.get(channelId);
  const queued = posts.filter((p) => p.status === 'queued' || p.status === 'publishing');
  const queuedHeads = queued.filter((p) => isChainHead(p, parts));
  const sentWeek = posts.filter(
    (p) =>
      (p.status === 'sent' || p.status === 'partial') &&
      p.sent_at &&
      now - new Date(p.sent_at).getTime() < 7 * dayMs,
  );
  const sentPrevWeek = posts.filter((p) => {
    if (p.status !== 'sent' && p.status !== 'partial') return false;
    if (!p.sent_at) return false;
    const age = now - new Date(p.sent_at).getTime();
    return age >= 7 * dayMs && age < 14 * dayMs;
  });
  const live = channels.filter((c) => c.status === 'connected');
  const noLive = live.length === 0;
  const canManage = ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin';
  // First run: a post that left draft counts as scheduled (queued, sent, even failed).
  const scheduledAny = posts.some((p) => p.status !== 'draft' && p.status !== 'approval');
  const firstRunOpen = noLive || !scheduledAny;
  // Only asked while the checklist shows and the workspace is on Free: the
  // trial step appears for owners who never had one.
  const trialEligible =
    firstRunOpen && !entitlement.active && ctx.workspace.role === 'owner' ? await trialAvailable(ctx.workspace.id) : false;
  const cfKeys = ['cfEyebrow', 'cfTitle', 'cfReTitle', 'cfSub', 'cfAll', 'cfPaid', 'cfMemberTitle', 'cfMemberSub', 'cfSteps'] as const;
  const cfCopy = Object.fromEntries(cfKeys.map((k) => [k, t(k)])) as Record<(typeof cfKeys)[number], string>;
  // Dead rows (expired / error; revoked means disconnected on purpose) only matter when that network has
  // no working connection left; an old row next to a reconnected account is
  // history, not something to fix.
  const liveProviders = new Set(live.map((c) => c.provider));
  const needReconnect = new Set(
    channels
      .filter(
        (c) =>
          c.status !== 'connected' && c.status !== 'inactive' && c.status !== 'revoked' && !liveProviders.has(c.provider),
      )
      .map((c) => c.provider),
  ).size;
  /** Recent activity: latest publishes, failures and queue additions, newest first. */
  const recentFeed = [
    ...posts
      .filter((p) => p.sent_at || p.status === 'failed')
      .map((p) => ({ p, t: p.sent_at ?? p.created_at ?? '' })),
    ...queuedHeads
      .filter((p) => !p.sent_at && p.status !== 'failed')
      .map((p) => ({ p, t: p.created_at ?? '' })),
  ]
    .sort((a, b) => b.t.localeCompare(a.t))
    .slice(0, 10);

  // Carousel slides: social-style author (real handles only, never numeric
  // ids or site URLs) + signed media for just these posts.
  const channelById = new Map(channels.map((c) => [c.id, c]));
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
  const mediaMap = await fetchMediaForPosts(
    sb,
    ctx.workspace.id,
    recentFeed.map(({ p }) => p.id),
  );
  const sosialItems: (RecentActivityItem & { sortAt: string })[] = recentFeed.map(({ p, t: sortAt }) => {
    const t0 = primaryTarget(p);
    const provider = t0?.provider ?? 'instagram';
    const author = t0 ? authorOf(t0.channel_id, provider) : { name: providerMeta(provider).label, handle: null };
    const isQueued = p.status === 'queued' || p.status === 'publishing';
    const when = p.sent_at ?? p.scheduled_at ?? p.created_at ?? '';
    return {
      id: p.id,
      text: p.body || p.title || '',
      status: p.status,
      timeLabel: isQueued
        ? p.scheduled_at
          ? `${fmtDay(p.scheduled_at, t)}, ${fmtTime(p.scheduled_at)}`
          : timeAgo(p.created_at, t)
        : timeAgo(p.sent_at ?? p.created_at, t),
      timeTitle: when ? `${fmtDay(when, t)}, ${fmtTime(when)}` : '',
      provider,
      authorName: author.name,
      authorHandle: author.handle,
      avatar: t0 ? avatarOf(t0.channel_id) : undefined,
      media: mediaMap[p.id] ?? [],
      channels: [...new Map((p.post_targets ?? []).map((pt) => [pt.channel_id, pt])).values()].map((pt) => ({
        provider: pt.provider,
        avatar: avatarOf(pt.channel_id),
        name: authorOf(pt.channel_id, pt.provider).name,
        status: pt.status,
      })),
      sortAt,
    };
  });
  // Posts made straight on the networks (not through Sosial), like the
  // phone's Home: mixed in by time, labelled, and opened on the network.
  const { data: directRows } = await sb
    .from('channel_posts')
    .select('id, channel_id, provider, url, body, thumbnail, media_kind, posted_at')
    .eq('workspace_id', ctx.workspace.id)
    .is('post_target_id', null)
    .is('deleted_at', null)
    .not('posted_at', 'is', null)
    .or('thumbnail.not.is.null,body.neq.')
    .order('posted_at', { ascending: false })
    .limit(10);
  const directItems: (RecentActivityItem & { sortAt: string })[] = (
    (directRows ?? []) as {
      id: string;
      channel_id: string;
      provider: string;
      url: string | null;
      body: string | null;
      thumbnail: string | null;
      media_kind: string | null;
      posted_at: string;
    }[]
  ).map((d) => {
    const author = authorOf(d.channel_id, d.provider);
    return {
      id: `direct:${d.id}`,
      text: d.body ?? '',
      status: 'direct',
      timeLabel: timeAgo(d.posted_at, t),
      timeTitle: `${fmtDay(d.posted_at, t)}, ${fmtTime(d.posted_at)}`,
      provider: d.provider,
      authorName: author.name,
      authorHandle: author.handle,
      avatar: avatarOf(d.channel_id),
      media: d.thumbnail
        ? [{ id: d.id, kind: 'image', thumb_url: d.thumbnail, signed_url: null } as unknown as RecentActivityItem['media'][number]]
        : [],
      href: d.url ?? undefined,
      directLabel: fill(t('directOn'), { p: providerMeta(d.provider).label }),
      sortAt: d.posted_at,
    };
  });
  const recentItems: RecentActivityItem[] = [...sosialItems, ...directItems]
    .sort((a, b) => b.sortAt.localeCompare(a.sortAt))
    .slice(0, 10)
    .map(({ sortAt: _s, ...it }) => it);

  const delta =
    sentPrevWeek.length > 0
      ? Math.round(((sentWeek.length - sentPrevWeek.length) / sentPrevWeek.length) * 100)
      : null;

  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const nextUp = [...queuedHeads]
    .filter((p) => p.scheduled_at)
    .sort((a, b) => (a.scheduled_at ?? '').localeCompare(b.scheduled_at ?? ''))[0];

  const kpis: { label: string; value: string; sub: string; tone?: 'up' | 'down' | null; icon: React.ReactNode }[] = [
    {
      label: t('stWeek'),
      value: String(sentWeek.length),
      sub: delta !== null ? `${delta >= 0 ? '+' : ''}${delta}% ${t('vsLast7')}` : t('vsLast7'),
      tone: delta === null ? null : delta >= 0 ? 'up' : 'down',
      icon: <SendIcon className="h-4 w-4" aria-hidden="true" />,
    },
    {
      label: t('stScheduled'),
      value: String(queuedHeads.length),
      sub: nextUp?.scheduled_at ? `Next ${fmtDay(nextUp.scheduled_at, t)}, ${fmtTime(nextUp.scheduled_at)}` : t('inQueue'),
      icon: <Clock className="h-4 w-4" aria-hidden="true" />,
    },
    {
      label: t('stTotal'),
      value: String(posts.length),
      sub: t('dashSub'),
      icon: <ChartColumn className="h-4 w-4" aria-hidden="true" />,
    },
    {
      label: t('stLive'),
      value: String(live.length),
      sub: needReconnect ? fill(t('stNeedReconnect'), { n: needReconnect }) : t('connectedAccts'),
      icon: <Link2 className="h-4 w-4" aria-hidden="true" />,
    },
  ];

  return (
    <div className="w-full pt-3 sm:px-2 sm:pt-4">
      {/* Greeting with today's date; the two most-used doors on the right. */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-muted">{today}</p>
          <h1 className="mt-0.5 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">
            {greeting(locale)}, {ctx.workspace.name}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/calendar"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-card px-4 text-xs font-bold text-soft transition hover:bg-surface"
          >
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            {t('openCalendar')}
          </Link>
          <Link href="/post" className="btn btn-bolt btn-sm !h-9" data-tour="dashboard-create">
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('cNewPost')}
          </Link>
        </div>
      </div>

      {/* Trial countdown while a trial runs; the first-run checklist until the first post is scheduled. */}
      {entitlement.active && entitlement.status === 'trialing' ? (
        <TrialCountdown
          t={t}
          plan={entitlement.plan}
          periodEnd={entitlement.currentPeriodEnd}
          provider={entitlement.provider}
          locale={locale}
          canManage={canManage}
        />
      ) : null}
      <FirstRunChecklist t={t} connected={!noLive} scheduled={scheduledAny} trialEligible={trialEligible} canManage={canManage} />
      {noLive ? null : <FreePostsMeter className="mt-4" />}

      {/* No working account yet: the page has one job, connecting one. Zeros,
          the grade and recent posts only make sense once something can post. */}
      {noLive ? (
        <ConnectFirst
          plan={entitlement.plan}
          canManage={canManage}
          hadChannels={channels.some((c) => c.status !== 'revoked')}
          copy={cfCopy}
        />
      ) : (
        <>
        {/* Posting grade (C to S+) and streak, first thing on the page; the heatmap lives in Analytics. */}
        <div className="mt-5">
          <PostingInsights part="grade" workspaceId={ctx.workspace.id} channels={[]} />
        </div>

        {/* KPIs: one strip with hairline dividers instead of four loose tiles. */}
        <Card className="mt-3 grid grid-cols-2 overflow-hidden lg:grid-cols-4">
          {kpis.map((k, i) => (
            <div
              key={k.label}
              className={`p-4 sm:p-5 ${i % 2 === 1 ? 'border-l border-line' : ''} ${i > 1 ? 'border-t border-line lg:border-t-0' : ''} ${
                i > 0 ? 'lg:border-l lg:border-line' : ''
              }`}
            >
              <p className="flex items-center gap-1.5 text-xs font-bold text-muted">
                {k.icon}
                {k.label}
              </p>
              <p className="mt-2 font-display text-[1.75rem] font-extrabold leading-none tracking-tight tabular-nums sm:text-[2rem]">
                {k.value}
              </p>
              <p
                className={`mt-1.5 truncate text-[11px] font-bold ${
                  k.tone === 'up' ? 'text-[#12914A]' : k.tone === 'down' ? 'text-[#E5484D]' : 'text-faint'
                }`}
              >
                {k.sub}
              </p>
            </div>
          ))}
        </Card>
        </>
      )}

      {/* The bridge to Profile link mode: the page and its week, one click away. */}
      <Suspense fallback={null}>
        <ProfileLinkStrip workspaceId={ctx.workspace.id} />
      </Suspense>

      {/* Bento row: recent posts and analytics side by side, same height. */}
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Recent posts: a swipeable row of feed cards, newest first. */}
          {noLive ? null : (
            <Card className="min-w-0 p-5 lg:col-span-2" aria-label={t('recentActivity')}>
              <div className="flex h-8 items-center gap-3">
                <p className="font-display text-base font-extrabold tracking-tight">{t('recentActivity')}</p>
                <Link href="/queue" className="text-xs font-bold text-muted hover:text-ink hover:underline">
                  {t('viewAll')}
                </Link>
              </div>
              <div className="mt-3">
                {recentItems.length === 0 ? (
                  <p className="text-sm text-muted">{t('nothingYet')}</p>
                ) : (
                  <DashboardRecentActivity items={recentItems} />
                )}
              </div>
            </Card>
          )}

          <div data-tour="dashboard-stats" className={`flex min-w-0 flex-col ${noLive ? 'lg:col-span-3' : ''}`}>
            <AnalyticsCard
              sentAt={posts.filter((p) => (p.status === 'sent' || p.status === 'partial') && p.sent_at).map((p) => p.sent_at as string)}
            />
          </div>
      </div>

      {/* This week by channel, full width: one column per channel, same board as /calendar-channels. */}
      <Card className="mt-4 overflow-hidden" data-tour="dashboard-week" aria-label={t('contentCalendar')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-4">
          <p className="font-display text-base font-extrabold tracking-tight">{t('contentCalendar')}</p>
          <span className="flex-1" />
        </div>
        <div className="px-5 py-4">
          <ScheduleXBoard variant="mini" posts={posts} channels={channels} media={mediaMap} />
        </div>
      </Card>
    </div>
  );
}
