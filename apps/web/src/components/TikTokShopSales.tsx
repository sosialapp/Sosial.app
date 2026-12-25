'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useLocale, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { tiktokShopMessages } from '@/lib/i18n/tiktokShop';
import { moneyLabel, salesUrl, type ShopSale, type ShopSales } from '@/lib/tiktokShopSales';
import { isPhotoPost } from '@/lib/tiktokShop';
import { isTikTokProvider } from '@/lib/ttChoice';
import type { ConnectedChannel, PostWithTargets } from '@/lib/types';

type Load = { url: string; sales: ShopSales | null; failed: boolean };

/** The answer for `url` only: numbers of an earlier range never stay up. */
function useSales(url: string | null): Load | null {
  const [got, setGot] = useState<Load | null>(null);
  useEffect(() => {
    if (!url) return;
    const stop = new AbortController();
    void (async () => {
      try {
        const r = await fetch(url, { cache: 'no-store', signal: stop.signal });
        if (!r.ok) throw new Error(String(r.status));
        const sales = (await r.json()) as ShopSales;
        if (!stop.signal.aborted) setGot({ url, sales, failed: false });
      } catch {
        if (!stop.signal.aborted) setGot({ url, sales: null, failed: true });
      }
    })();
    return () => stop.abort();
  }, [url]);
  return got;
}

function Figures({ sale, wide = false }: { sale: ShopSale; wide?: boolean }) {
  const t = useT(tiktokShopMessages);
  const locale = useLocale();
  const cells: [string, string, string | null][] = [
    [t('sOrders'), sale.orders.toLocaleString(locale), null],
    [t('sItems'), sale.items.toLocaleString(locale), sale.returned ? fill(t('sReturned'), { n: sale.returned }) : null],
    [t('sExpected'), moneyLabel(sale.expected, sale.currency, locale), null],
    [t('sEarned'), moneyLabel(sale.earned, sale.currency, locale), null],
  ];
  return <Cells cells={cells} wide={wide} />;
}

/** Label, value and a small note under it. */
export function Cells({ cells, wide = false }: { cells: [string, string, string | null][]; wide?: boolean }) {
  return (
    <dl className={`grid grid-cols-2 gap-2 ${wide ? 'sm:grid-cols-4' : ''}`}>
      {cells.map(([label, value, note]) => (
        <div key={label} className="flex min-w-0 flex-col-reverse justify-end rounded-2xl bg-surface px-3 py-2.5">
          {note ? <dd className="mt-0.5 text-[11px] text-muted">{note}</dd> : null}
          <dt className="mt-1 text-[11px] text-muted">{label}</dt>
          <dd className="font-display text-lg leading-tight font-extrabold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const Note = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted">{children}</p>;

/** Problems and freshness, shared by both places. */
function Status({ sales }: { sales: ShopSales }) {
  const t = useT(tiktokShopMessages);
  const locale = useLocale();
  const synced = sales.logins.map((l) => l.syncedAt).filter((x): x is string => !!x).sort();
  return (
    <>
      {sales.logins.some((l) => l.problem === 'reconnect') ? (
        <p className="text-sm text-muted">
          {t('expired')}{' '}
          <Link href="/channels" className="font-bold text-ink underline">{t('reconnect')}</Link>
        </p>
      ) : null}
      {sales.logins.some((l) => l.problem === 'refused') ? <Note>{t('sRefused')}</Note> : null}
      {sales.logins.some((l) => l.partial) ? <Note>{t('sPartial')}</Note> : null}
      {synced.length ? <p className="text-[11px] text-faint">{fill(t('sUpdated'), { x: new Date(synced[0]).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</p> : null}
    </>
  );
}

/** Every login has a problem, which Status explains: promise no new orders. */
const stuck = (s: ShopSales) => s.logins.every((l) => l.problem);
const waiting = (s: ShopSales) => s.logins.some((l) => !l.syncedAt && !l.problem);

/** Analytics: what TikTok content sold in the chosen dates. Shows only with a connected Shop. */
export function ShopSalesCard({
  channels,
  posts,
  from,
  to,
  rangeLabel,
}: {
  channels: Pick<ConnectedChannel, 'id' | 'provider'>[];
  posts: PostWithTargets[];
  from: number;
  /** Last moment of the range, included. */
  to: number;
  rangeLabel: string;
}) {
  const t = useT(tiktokShopMessages);
  const locale = useLocale();
  const ids = channels.filter((c) => isTikTokProvider(c.provider)).map((c) => c.id).sort();
  const url = ids.length ? salesUrl({ channels: ids, from, to: to + 1 }) : null;
  const got = useSales(url);
  const [shown, setShown] = useState(false);
  const sales = got?.url === url ? got?.sales : null;
  useEffect(() => {
    if (sales) setShown(sales.logins.length > 0);
  }, [sales]);
  const byVideo = useMemo(() => {
    const m = new Map<string, { title: string; url: string | null }>();
    for (const p of posts)
      for (const tg of p.post_targets ?? [])
        if (tg.remote_id && isTikTokProvider(tg.provider))
          m.set(tg.remote_id, { title: (tg.caption || p.body || p.title || '').trim(), url: tg.remote_url });
    return m;
  }, [posts]);

  if (!url || !shown) return null;
  const name = (channelId: string) => sales?.logins.find((l) => l.channelId === channelId)?.username;
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>{t('sTitle')}</CardTitle>
        <CardDescription>{fill(t('sDesc'), { range: rangeLabel })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {got?.url === url && got.failed ? <Note>{t('sFailed')}</Note> : null}
        {!sales ? (
          got?.url === url ? null : <Note>{t('sLoading')}</Note>
        ) : (
          <>
            {sales.totals.map((s) => <Figures key={s.currency} sale={s} wide />)}
            {sales.totals.length ? (
              <ul className="divide-y divide-line-soft">
                {sales.content.slice(0, 10).map((c) => {
                  const post = c.videoId ? byVideo.get(c.videoId) : undefined;
                  const href = c.videoId
                    ? post?.url || (name(c.channelId) ? `https://www.tiktok.com/@${name(c.channelId)}/video/${c.videoId}` : null)
                    : null;
                  const title = c.videoId ? post?.title || t('sVideo') : c.type === 'LIVE' ? t('sLive') : t('sOther');
                  return (
                    <li key={`${c.channelId}:${c.type}:${c.videoId}:${c.currency}`} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="min-w-0">
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" className="block truncate text-sm font-bold hover:underline">{title}</a>
                        ) : (
                          <span className="block truncate text-sm font-bold">{title}</span>
                        )}
                        <span className="block text-xs text-muted">
                          {fill(t('sLine'), { orders: c.orders, items: c.items })}
                          {c.returned ? ` · ${fill(t('sReturned'), { n: c.returned })}` : ''}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-xs text-muted">
                        <span className="block text-sm font-bold tabular-nums text-ink">{moneyLabel(c.earned, c.currency, locale)}</span>
                        {c.expected ? fill(t('sPlus'), { x: moneyLabel(c.expected, c.currency, locale) }) : t('sEarned')}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : stuck(sales) ? null : (
              <Note>{waiting(sales) ? t('sFirst') : t('sNone')}</Note>
            )}
            <Status sales={sales} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** A sent post's details: what its own shop videos sold, all time. */
export function ShopPostSales({ targets }: { targets: PostWithTargets['post_targets'] }) {
  const t = useT(tiktokShopMessages);
  const shop = targets.filter((tg) => isTikTokProvider(tg.provider) && tg.remote_id && tg.options?.ttShop);
  const url = shop.length
    ? salesUrl({ channels: [...new Set(shop.map((tg) => tg.channel_id))], videos: shop.map((tg) => tg.remote_id!) })
    : null;
  const got = useSales(url);
  const sales = got?.url === url ? got?.sales : null;
  if (!sales?.logins.length) return null;
  // TikTok's order list names videos, not photo posts: no numbers means not told, not zero.
  if (!sales.totals.length && shop.every((tg) => isPhotoPost(tg.remote_url))) return null;
  return (
    <section className="space-y-2.5 border-t border-line-soft px-5 py-4" aria-label={t('sTitle')}>
      <p className="text-[11px] font-extrabold uppercase tracking-wide text-faint">{t('sTitle')}</p>
      {sales.totals.map((s) => <Figures key={s.currency} sale={s} />)}
      {sales.totals.length || stuck(sales) ? null : <Note>{waiting(sales) ? t('sFirst') : t('sNonePost')}</Note>}
      <Status sales={sales} />
    </section>
  );
}
