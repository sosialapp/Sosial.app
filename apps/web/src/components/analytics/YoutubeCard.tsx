'use client';

import ChannelAvatar from '@/components/ChannelAvatar';
import { BrandIcon } from '@/components/BrandIcon';
import { Eye, Heart, MessageCircle } from '@/components/icons';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { YoutubeChannelNumbers } from '@/lib/analyticsMath';
import { useLocale, useT } from '@/lib/i18n/client';
import { youtubeStatsMessages } from '@/lib/i18n/youtubeStats';

const full = (n: number | null): string => (n === null ? '-' : n.toLocaleString('en-US'));

/**
 * YouTube on its own: its API rules don't let us add its numbers to other
 * networks' or to another channel's, or make a rate from them
 * (lib/analyticsMath). One block per channel, only YouTube's own counts.
 */
export default function YoutubeCard({
  channels,
  rangeLabel,
  alone,
  basic = false,
}: {
  channels: (YoutubeChannelNumbers & { label: string; avatar?: string })[];
  rangeLabel: string;
  /** Nothing but YouTube is on the page, so there are no totals to mention. */
  alone: boolean;
  /** Free plan: the numbers without the list of videos. */
  basic?: boolean;
}) {
  const t = useT(youtubeStatsMessages);
  const locale = useLocale();
  if (!channels.length) return null;
  return (
    <Card className="mt-4" data-tour={alone ? 'analytics-metrics' : undefined}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BrandIcon provider="youtube" className="h-5 w-5 shrink-0" />
          YouTube
        </CardTitle>
        <CardDescription>
          {rangeLabel} · {t(alone ? 'alone' : 'apart')}
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-line-soft pt-0">
        {channels.map((c) => (
          <section key={c.channelId} aria-label={c.label} className="py-5 first:pt-3 last:pb-0">
            <div className="flex items-center gap-3">
              <ChannelAvatar provider="youtube" avatar={c.avatar} size={34} />
              <h3 className="min-w-0 truncate text-sm font-bold text-ink">{c.label}</h3>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {[
                { k: 'subs', v: full(c.subscribers), note: c.gained ? `${c.gained > 0 ? '+' : ''}${full(c.gained)}` : null },
                { k: 'videos', v: full(c.videos) },
                { k: 'views', v: full(c.views) },
                { k: 'likes', v: full(c.likes) },
                { k: 'comments', v: full(c.comments) },
              ].map((x) => (
                <div key={x.k} className="rounded-2xl border border-line-soft bg-paper-dim/60 px-3.5 py-3 first:col-span-2 sm:first:col-span-1">
                  <dt className="truncate text-xs font-bold text-muted">{t(x.k)}</dt>
                  <dd className="mt-1 flex items-baseline gap-1.5 font-display text-xl font-extrabold tabular-nums text-ink">
                    {x.v}
                    {x.note ? <span className="text-xs font-bold text-muted">{x.note}</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
            {basic ? null : c.top.length === 0 ? (
              <p className="mt-3 text-sm text-muted">{t('none')}</p>
            ) : (
              <>
                <p className="mt-4 text-xs font-bold text-muted">{t('top')}</p>
                <ol className="mt-1 divide-y divide-line-soft">
                  {c.top.slice(0, 3).map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
                      <span className="min-w-[12rem] flex-1">
                        {v.href ? (
                          <a href={v.href} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-bold text-ink hover:underline">
                            {v.title}
                          </a>
                        ) : (
                          <span className="line-clamp-2 font-bold text-ink">{v.title}</span>
                        )}
                        <span className="text-xs text-muted">
                          {new Date(v.at).toLocaleDateString(locale, { month: 'short', day: 'numeric' })}
                        </span>
                      </span>
                      <span className="flex items-center gap-3 text-xs tabular-nums text-muted">
                        {[
                          { k: 'views', Icon: Eye, n: v.views },
                          { k: 'likes', Icon: Heart, n: v.likes },
                          { k: 'comments', Icon: MessageCircle, n: v.comments },
                        ].map(({ k, Icon, n }) => (
                          <span key={k} title={t(k)} className="inline-flex items-center gap-1">
                            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                            <span className="sr-only">{t(k)}</span>
                            {full(n)}
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
        ))}
      </CardContent>
    </Card>
  );
}
