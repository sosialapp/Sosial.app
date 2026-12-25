'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useLocale, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { tiktokShopMessages } from '@/lib/i18n/tiktokShop';
import { dayKey } from '@/lib/format';
import { moneyLabel } from '@/lib/tiktokShopSales';
import type { SellerStats, SellerStatus, ShopVideoTotals } from '@/lib/tiktokShopSeller';
import { isPhotoPost } from '@/lib/tiktokShop';
import { isTikTokProvider } from '@/lib/ttChoice';
import type { ConnectedChannel, PostWithTargets } from '@/lib/types';
import { Cells, Note } from './TikTokShopSales';

const sellerUrl = (workspaceId: string) => `/api/tiktok-shop/seller?workspace_id=${encodeURIComponent(workspaceId)}`;
const startUrl = (workspaceId: string) => `/api/oauth/tiktok-shop/start?workspace_id=${encodeURIComponent(workspaceId)}`;

/** The team's connected shops, read again when the approval tab says it is done. */
function useSeller(workspaceId: string | null): { status: SellerStatus | null; reload: () => void } {
  const [got, setGot] = useState<{ workspaceId: string; status: SellerStatus } | null>(null);
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    void (async () => {
      try {
        const r = await fetch(sellerUrl(workspaceId), { cache: 'no-store' });
        if (!r.ok) return;
        const status = (await r.json()) as SellerStatus;
        if (alive) setGot({ workspaceId, status });
      } catch {
        /* offline: it stays as it was */
      }
    })();
    return () => {
      alive = false;
    };
  }, [workspaceId, turn]);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel('sosial-tiktok-shop');
    bc.onmessage = reload;
    return () => bc.close();
  }, [reload]);
  return { status: got?.workspaceId === workspaceId ? got.status : null, reload };
}

type Stats = { url: string; stats: SellerStats | null; error: string | null };

/** The answer for `url` only: numbers of an earlier range never stay up. */
function useStats(url: string | null): Stats | null {
  const [got, setGot] = useState<Stats | null>(null);
  useEffect(() => {
    if (!url) return;
    const stop = new AbortController();
    void (async () => {
      let next: Stats;
      try {
        const r = await fetch(url, { cache: 'no-store', signal: stop.signal });
        const body = (await r.json()) as SellerStats & { error?: string };
        next = r.ok ? { url, stats: body, error: null } : { url, stats: null, error: body.error ?? 'failed' };
      } catch {
        next = { url, stats: null, error: 'failed' };
      }
      if (!stop.signal.aborted) setGot(next);
    })();
    return () => stop.abort();
  }, [url]);
  return got?.url === url ? got : null;
}

/** Channels page: connect or disconnect the team's own shop. */
export function ShopSellerRow({ workspaceId }: { workspaceId: string }) {
  const t = useT(tiktokShopMessages);
  const { status, reload } = useSeller(workspaceId);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  if (!status?.enabled) return null;
  const { shops, canManage } = status;
  if (!shops.length && !canManage) return null;

  const disconnect = async (sellerId: string) => {
    // One seller login can hold several shops, and they go together.
    const names = shops.filter((s) => s.sellerId === sellerId).map((s) => s.name);
    if (!confirm(names.length > 1 ? fill(t('vDisconnectAllQ'), { names: names.join(', ') }) : t('vDisconnectQ'))) return;
    setBusy(true);
    setErr(false);
    try {
      const r = await fetch(`${sellerUrl(workspaceId)}&seller=${encodeURIComponent(sellerId)}`, { method: 'DELETE' });
      if (!r.ok) throw new Error();
      reload();
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  };
  const box = 'mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-paper px-3 py-2 text-[11px] text-muted';
  const connect = (label: string) => (
    <a href={startUrl(workspaceId)} target="_blank" rel="noopener" className="font-bold text-accent-ink">
      {t(label)}
    </a>
  );

  if (!shops.length) {
    return (
      <div className={box}>
        <span className="min-w-0 flex-1">{t('vWhy')}</span>
        {connect('vConnect')}
      </div>
    );
  }
  return (
    <>
      {shops.map((s) => (
        <div key={`${s.sellerId}:${s.id}`} className={box}>
          <span className="min-w-0 flex-1">
            <span className="font-bold text-ink">{fill(t('vConnected'), { name: s.name })}</span>
            {s.region ? ` · ${s.region}` : ''}
            {s.expired ? ` · ${t('vExpired')}` : ''}
          </span>
          {canManage && s.expired ? connect('vReconnect') : null}
          {canManage ? (
            <button type="button" onClick={() => disconnect(s.sellerId)} disabled={busy} className="font-bold hover:text-ink disabled:opacity-50">
              {t('vDisconnect')}
            </button>
          ) : null}
        </div>
      ))}
      {err ? <p role="alert" className="mb-1 px-3 text-[11px] font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">{t('disconnectFailed')}</p> : null}
    </>
  );
}

/** A dash where TikTok sent no number: that is not zero. */
const useNumbers = () => {
  const locale = useLocale();
  return {
    n: (v: number | null) => (v === null ? '-' : v.toLocaleString(locale)),
    cash: (s: ShopVideoTotals) => (s.sales === null ? '-' : moneyLabel(s.sales, s.currency, locale)),
    date: (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }),
  };
};

function Problem({ error }: { error: string }) {
  const t = useT(tiktokShopMessages);
  if (error !== 'reconnect' && error !== 'no_permission') return <Note>{t(error === 'busy' ? 'err_busy' : 'vFailed')}</Note>;
  return (
    <Note>
      {t(error === 'reconnect' ? 'vExpired' : 'vRefused')}{' '}
      <Link href="/channels" className="font-bold text-ink underline">{t('vReconnect')}</Link>
    </Note>
  );
}

/** Analytics: clicks and sales of the videos that link the team's own products. */
export function ShopVideosCard({
  workspaceId,
  channels,
  from,
  to,
  rangeLabel,
}: {
  workspaceId: string;
  /** The accounts the page is showing. */
  channels: Pick<ConnectedChannel, 'provider'>[];
  from: number;
  to: number;
  rangeLabel: string;
}) {
  const t = useT(tiktokShopMessages);
  const { n, cash, date } = useNumbers();
  const tiktok = channels.some((c) => isTikTokProvider(c.provider));
  const { status } = useSeller(tiktok ? workspaceId : null);
  const [picked, setPicked] = useState('');
  const shops = status?.shops ?? [];
  const shop = shops.find((s) => s.id === picked) ?? shops[0];
  const url =
    tiktok && shop && !shop.expired
      ? `/api/tiktok-shop/seller/stats?${new URLSearchParams({ workspace_id: workspaceId, shop: shop.id, from: dayKey(new Date(from)), to: dayKey(new Date(to)) })}`
      : null;
  const got = useStats(url);
  if (!tiktok || !shop) return null;
  const stats = got?.stats;
  return (
    <Card className="mt-4">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle>{t('vTitle')}</CardTitle>
            <CardDescription>{fill(t('vDesc'), { range: rangeLabel })}</CardDescription>
          </div>
          {shops.length > 1 ? (
            <select aria-label={t('vPick')} value={shop.id} onChange={(e) => setPicked(e.target.value)} className="input h-9 w-auto max-w-full text-sm">
              {shops.map((s) => (
                <option key={`${s.sellerId}:${s.id}`} value={s.id}>{s.region ? `${s.name} (${s.region})` : s.name}</option>
              ))}
            </select>
          ) : (
            <span className="text-xs text-muted">{shop.name}</span>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {shop.expired ? <Problem error="reconnect" /> : null}
        {url && !got ? <Note>{t('sLoading')}</Note> : null}
        {got?.error ? <Problem error={got.error} /> : null}
        {stats ? (
          <>
            {stats.totals ? (
              <Cells
                wide
                cells={[
                  [t('vViews'), n(stats.totals.views), null],
                  [t('vClicks'), n(stats.totals.clicks), null],
                  [t('sOrders'), n(stats.totals.orders), null],
                  [t('vSales'), cash(stats.totals), null],
                ]}
              />
            ) : null}
            {stats.videos.length ? (
              <ul className="divide-y divide-line-soft">
                {stats.videos.slice(0, 10).map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      <a
                        href={`https://www.tiktok.com/@${encodeURIComponent(v.username || '_')}/video/${encodeURIComponent(v.id)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block truncate text-sm font-bold hover:underline"
                      >
                        {v.title || t('sVideo')}
                      </a>
                      <span className="block text-xs text-muted">
                        {v.username ? `@${v.username} · ` : ''}
                        {fill(t('vLine'), { clicks: n(v.clicks), items: n(v.items), views: n(v.views) })}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted">
                      <span className="block text-sm font-bold tabular-nums text-ink">{cash(v)}</span>
                      {t('vSales')}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {!stats.totals && !stats.videos.length ? <Note>{t('vNone')}</Note> : null}
            {stats.countedTo || stats.cut ? (
              <p className="text-[11px] text-faint">
                {[stats.countedTo ? fill(t('vCounted'), { x: date(stats.countedTo) }) : '', stats.cut ? t('vCut') : ''].filter(Boolean).join(' ')}
              </p>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** A sent post's details: clicks and sales of its shop videos, for the shop's own team. */
export function ShopPostStats({ workspaceId, targets }: { workspaceId: string; targets: PostWithTargets['post_targets'] }) {
  const t = useT(tiktokShopMessages);
  const { n, cash, date } = useNumbers();
  // TikTok's shop numbers cover videos only.
  const videos = targets.filter((tg) => isTikTokProvider(tg.provider) && tg.remote_id && tg.options?.ttShop && !isPhotoPost(tg.remote_url)).map((tg) => tg.remote_id!);
  const { status } = useSeller(videos.length ? workspaceId : null);
  const got = useStats(
    videos.length && status?.shops.length
      ? `/api/tiktok-shop/seller/stats?${new URLSearchParams({ workspace_id: workspaceId, videos: videos.join(',') })}`
      : null,
  );
  if (!videos.length || !status?.shops.length || !got) return null;
  const { stats, error } = got;
  return (
    <section className="space-y-2.5 border-t border-line-soft px-5 py-4" aria-label={t('vPost')}>
      <p className="text-[11px] font-extrabold uppercase tracking-wide text-faint">{t('vPost')}</p>
      {error ? <Problem error={error} /> : null}
      {stats && !stats.totals ? <Note>{t('vNonePost')}</Note> : null}
      {stats?.totals ? (
        <>
          <Cells
            cells={[
              [t('vViews'), n(stats.totals.views), null],
              [t('vClicks'), n(stats.totals.clicks), null],
              [t('sItems'), n(stats.totals.items), null],
              [t('vSales'), cash(stats.totals), null],
            ]}
          />
          <p className="text-[11px] text-faint">
            {t('vPostRange')} {stats.countedTo ? fill(t('vCounted'), { x: date(stats.countedTo) }) : ''}
          </p>
        </>
      ) : null}
    </section>
  );
}
