'use client';

import { useEffect, useMemo, useState } from 'react';
import { Flame, Info, Star } from '@/components/icons';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import ChannelAvatar from '@/components/ChannelAvatar';
import { Card } from '@/components/ui/card';
import { createClient } from '@/lib/supabase/client';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { providerMeta } from '@/lib/providers';
import {
  DAY_LABELS,
  GRADE_RULES,
  GRADE_TONE,
  HEAT_HOURS,
  MIN_POPULATION,
  buildHeatGrid,
  gradeFor,
  hourLabel,
  type PostingInsights,
} from '@/lib/postingInsights';

interface ChannelLite {
  id: string;
  provider: string;
  display_name: string | null;
  status: string;
  avatar?: string;
  handle?: string | null;
}

const compact = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n));

/**
 * Dashboard: when to post (average audience by weekday and hour, for the
 * whole workspace or one channel) beside the posting grade and streak.
 * One call to the posting_insights function, in the viewer's own timezone.
 */
export default function PostingInsights({
  workspaceId,
  channels,
  initial,
  part,
}: {
  workspaceId: string;
  channels: ChannelLite[];
  /** 'grade': the posting grade and streak card (Dashboard). 'heatmap': the
   *  best-time-to-post heatmap with its channel picker (Analytics). */
  part: 'grade' | 'heatmap';
  /** Preloaded numbers (previews and tests); skips the database call. */
  initial?: PostingInsights;
}) {
  const t = useMessages();
  const [data, setData] = useState<PostingInsights | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [channelId, setChannelId] = useState<string | null>(null);

  useEffect(() => {
    if (initial) return;
    let alive = true;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    void createClient()
      .rpc('posting_insights', { p_workspace: workspaceId, p_tz: tz })
      .then(({ data: d, error }) => {
        if (!alive) return;
        if (error || !d) setFailed(true);
        else setData(d as PostingInsights);
      });
    return () => {
      alive = false;
    };
  }, [workspaceId, initial]);

  const live = useMemo(() => channels.filter((c) => c.status === 'connected'), [channels]);
  const grid = useMemo(() => (data ? buildHeatGrid(data.cells, channelId) : null), [data, channelId]);
  if (failed) return null;

  const grade = data ? gradeFor(data) : 'C';
  const [gradeBg, gradeInk] = GRADE_TONE[grade];
  const crowd = data !== null && data.percentile !== null && data.population >= MIN_POPULATION;

  const heatCard = (
      <Card className="min-w-0 p-5" aria-label={t('hmTitle')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="font-display text-base font-extrabold tracking-tight">{t('hmTitle')}</p>
          {grid?.best ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--heat-chip-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--heat-chip-ink)]">
              <Star className="h-3 w-3 fill-current" aria-hidden="true" />
              {fill(t('hmBestTime'), { day: DAY_LABELS[grid.best.d], hour: hourLabel(grid.best.h) })}
            </span>
          ) : null}
        </div>

        {live.length > 1 ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={t('hmChannels')}>
            <button
              type="button"
              aria-pressed={channelId === null}
              onClick={() => setChannelId(null)}
              className={`flex items-center gap-2 rounded-full border px-3.5 py-2 text-xs font-bold transition ${
                channelId === null ? 'border-ink bg-paper text-ink' : 'border-line bg-paper text-faint opacity-60 hover:opacity-100'
              }`}
            >
              {t('hmAll')}
            </button>
            {live.map((c) => {
              const label = providerMeta(c.provider).label;
              const rawHandle = typeof c.handle === 'string' && c.handle.trim() ? c.handle.trim().replace(/^@/, '') : null;
              const sub = rawHandle ? `@${rawHandle}` : c.display_name && c.display_name !== label ? c.display_name : null;
              const on = channelId === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setChannelId(c.id)}
                  title={c.display_name ?? label}
                  className={`flex items-center gap-2 rounded-full border py-1 pl-1 pr-2.5 text-xs font-bold transition ${
                    on ? 'border-ink bg-paper text-ink' : 'border-line bg-paper text-faint opacity-60 hover:opacity-100'
                  }`}
                >
                  <ChannelAvatar provider={c.provider} avatar={c.avatar} size={30} />
                  <span className="min-w-0 leading-tight">
                    <span className="block">{label}</span>
                    {sub ? <span className="block max-w-[120px] truncate text-[10px] font-semibold text-muted">{sub}</span> : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="mt-4 overflow-x-auto">
          {!grid ? (
            <div className="h-[200px] min-w-[640px] animate-pulse rounded-2xl bg-surface" aria-hidden="true" />
          ) : (
            <div className="min-w-[640px]">
              <div className="grid items-center gap-1" style={{ gridTemplateColumns: `2rem repeat(${HEAT_HOURS.length}, minmax(0, 1fr))` }}>
                <span />
                {HEAT_HOURS.map((h) => (
                  <span key={h} className="text-center text-[10px] font-bold text-faint">
                    {hourLabel(h)}
                  </span>
                ))}
                {grid.rows.map((row) => (
                  <Row key={row.day} row={row} t={t} />
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[11px] font-bold text-muted">
                <span>{t('hmLess')}</span>
                {[1, 2, 3, 4, 5].map((n) => (
                  <span key={n} className="h-3 w-3 rounded-[4px]" style={{ background: `var(--heat-${n})` }} aria-hidden="true" />
                ))}
                <span>{t('hmMore')}</span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-3 w-3 rounded-[4px]" style={{ background: 'var(--heat-0)' }} aria-hidden="true" />
                  {t('hmUntested')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                  {t('hmRing')}
                </span>
              </div>
            </div>
          )}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted">
          {grid && !grid.hasData ? t('hmEmpty') : t('hmNote')}
        </p>
      </Card>
  );

  /** Compact grade strip for the top of the dashboard: grade, standing,
   *  streak. No heading, nothing else. */
  const gradeCard = (
      <Card className="flex min-w-0 items-center gap-3 px-4 py-3 sm:gap-4" aria-label={t('gdTitle')}>
        {!data ? (
          <div className="h-11 w-full animate-pulse rounded-xl bg-surface" aria-hidden="true" />
        ) : (
          <>
            <span
              className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] font-display text-xl leading-none font-extrabold"
              style={{ background: gradeBg, color: gradeInk }}
              aria-label={fill(t('gdGrade'), { g: grade })}
            >
              {grade}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold leading-snug">
                {crowd ? fill(t('gdSurpassed'), { n: data.percentile ?? 0 }) : t('gdKeep')}
              </p>
              <p className="truncate text-xs text-muted">{fill(t('gdActive'), { n: data.activeDays30 })}</p>
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-extrabold ${
                data.streak > 0 ? 'bg-[#FFE9D2] text-[#C2410C] dark:bg-[#3A2418] dark:text-[#FF9A5C]' : 'bg-surface text-faint'
              }`}
              title={fill(t('gdBestStreak'), { n: data.bestStreak })}
            >
              <Flame className="h-4 w-4" aria-hidden="true" />
              {data.streak > 0 ? fill(t('gdStreakShort'), { n: data.streak }) : '0'}
            </span>
            <GradeInfo grade={grade} bestStreak={data.bestStreak} t={t} />
          </>
        )}
      </Card>
  );

  return part === 'grade' ? gradeCard : <div className="mt-4">{heatCard}</div>;
}

function Row({ row, t }: { row: ReturnType<typeof buildHeatGrid>['rows'][number]; t: (k: string) => string }) {
  return (
    <>
      <span className="pr-1 text-right text-[11px] font-bold text-muted">{row.label}</span>
      {row.cells.map((c) => (
        <span
          key={c.h}
          title={
            c.n
              ? `${row.label} ${hourLabel(c.h)} · ${fill(t('hmAvg'), { n: compact(c.avg) })} · ${fill(t('hmPosts'), { n: c.n })}`
              : `${row.label} ${hourLabel(c.h)} · ${t('hmUntested')}`
          }
          className={`relative grid h-7 place-items-center rounded-lg transition-transform hover:scale-110 ${c.best ? 'ring-2 ring-ink' : ''}`}
          style={{ background: `var(--heat-${c.level})` }}
        >
          {c.best ? <Star className="h-3.5 w-3.5 fill-current text-ink" aria-hidden="true" /> : null}
        </span>
      ))}
    </>
  );
}

const RULE_KEY: Record<string, string> = { C: 'gdRuleC', B: 'gdRuleB', A: 'gdRuleA', S: 'gdRuleS', 'S+': 'gdRuleSP' };

/** The ⓘ on the grade strip: what the streak and active days mean, and how
 *  to reach every grade, with yours marked. */
function GradeInfo({ grade, bestStreak, t }: { grade: string; bestStreak: number; t: (k: string) => string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('gdInfo')}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-faint transition hover:bg-surface hover:text-ink"
        >
          <Info className="h-4 w-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="!w-[340px] !p-4">
        <p className="font-display text-sm font-extrabold tracking-tight">{t('gdInfo')}</p>

        <p className="mt-3 flex items-center gap-1.5 text-xs font-extrabold">
          <Flame className="h-3.5 w-3.5 text-[#C2410C]" aria-hidden="true" />
          {t('gdInfoStreakT')}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          {t('gdInfoStreak')} {fill(t('gdBestStreak'), { n: bestStreak })}.
        </p>

        <p className="mt-3 text-xs font-extrabold">{t('gdInfoActiveT')}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted">{t('gdInfoActive')}</p>

        <p className="mt-3 text-xs font-extrabold">{t('gdInfoGradeT')}</p>
        <ul className="mt-2 space-y-1.5">
          {[...GRADE_RULES].reverse().map((r) => {
            const [bg, ink] = GRADE_TONE[r.grade];
            const on = r.grade === grade;
            return (
              <li key={r.grade} className={`flex items-center gap-2.5 rounded-xl px-1.5 py-1 ${on ? 'bg-surface' : ''}`}>
                <span className="grid h-7 w-9 shrink-0 place-items-center rounded-lg text-[11px] font-extrabold" style={{ background: bg, color: ink }}>
                  {r.grade}
                </span>
                <span className="min-w-0 flex-1 text-xs text-soft">{fill(t(RULE_KEY[r.grade]), { n: r.days })}</span>
                {on ? <span className="rounded-full bg-ink px-2 py-0.5 text-[10px] font-extrabold text-bone">{t('gdYouAreHere')}</span> : null}
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-[11px] leading-relaxed text-faint">{t('gdInfoGrade')}</p>
      </PopoverContent>
    </Popover>
  );
}
