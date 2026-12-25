'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { tiktokShopMessages } from '@/lib/i18n/tiktokShop';
import {
  LINK_TITLE_MAX,
  linkTitleProblem,
  priceLabel,
  suggestLinkTitle,
  type ShopPick,
  type ShopProduct,
  type ShopProductPage,
  type ShopSource,
  type ShopStatus,
} from '@/lib/tiktokShop';
import { OptRow } from './TikTokOptions';

const startUrl = (channelId: string) => `/api/oauth/tiktok-shop/start?channel_id=${encodeURIComponent(channelId)}`;
const statusUrl = (channelId: string) => `/api/tiktok-shop?channel_id=${encodeURIComponent(channelId)}`;

/** The channel's Shop login, read again when the approval tab says it is done. */
function useShopStatus(channelId: string | null): { status: ShopStatus | null; reload: () => void } {
  const [status, setStatus] = useState<ShopStatus | null>(null);
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => setStatus(null), [channelId]);
  useEffect(() => {
    if (!channelId) return;
    let alive = true;
    void (async () => {
      try {
        const r = await fetch(statusUrl(channelId), { cache: 'no-store' });
        if (r.ok && alive) setStatus((await r.json()) as ShopStatus);
      } catch {
        /* offline: the row stays as it was */
      }
    })();
    return () => {
      alive = false;
    };
  }, [channelId, turn]);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel('sosial-tiktok-shop');
    bc.onmessage = reload;
    return () => bc.close();
  }, [reload]);
  return { status, reload };
}

/** Channels page: connect or disconnect the Shop side of one TikTok account. */
export function TikTokShopRow({ channelId }: { channelId: string }) {
  const t = useT(tiktokShopMessages);
  const { status, reload } = useShopStatus(channelId);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  if (!status?.enabled) return null;
  const { login, canManage } = status;

  const disconnect = async () => {
    if (!confirm(t('disconnectQ'))) return;
    setBusy(true);
    setErr(false);
    try {
      const r = await fetch(statusUrl(channelId), { method: 'DELETE' });
      if (!r.ok) throw new Error();
      reload();
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-paper px-3 py-2 text-[11px] text-muted">
      <span className="min-w-0 flex-1">
        {login ? (
          <>
            <span className="font-bold text-ink">{fill(t('connectedAs'), { name: login.username || '?' })}</span>
            {login.region ? ` · ${login.region}` : ''}
            {login.expired ? ` · ${t('expired')}` : ''}
          </>
        ) : (
          t(canManage ? 'connectWhy' : 'askManager')
        )}
        {err ? <span role="alert" className="ml-2 font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">{t('disconnectFailed')}</span> : null}
      </span>
      {canManage && (!login || login.expired) ? (
        <a href={startUrl(channelId)} target="_blank" rel="noopener" className="font-bold text-accent-ink">
          {t(login ? 'reconnect' : 'connect')}
        </a>
      ) : null}
      {canManage && login ? (
        <button type="button" onClick={disconnect} disabled={busy} className="font-bold hover:text-ink disabled:opacity-50">
          {t('disconnect')}
        </button>
      ) : null}
    </div>
  );
}

/** Create page: the product behind the post's yellow link. */
export default function TikTokShopPicker({
  channelId,
  value,
  onChange,
  onPhotos,
}: {
  /** Null while several TikTok accounts are picked. */
  channelId: string | null;
  value: ShopPick | null;
  onChange: (next: ShopPick | null) => void;
  /** Whether TikTok lets this account link a product on photos (null = not known yet). */
  onPhotos?: (allowed: boolean | null) => void;
}) {
  const t = useT(tiktokShopMessages);
  const locale = useLocale();
  const { status } = useShopStatus(channelId);
  const [open, setOpen] = useState(false);

  // A product belongs to one creator: another account means picking again.
  useEffect(() => {
    if (value && value.channelId !== channelId) onChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId, value]);
  useEffect(() => setOpen(false), [channelId]);
  const photos = status?.login?.photos ?? null;
  useEffect(() => onPhotos?.(photos), [onPhotos, photos]);

  if (!channelId || !status?.enabled) return null;
  const { login, canManage } = status;
  const problem = value ? linkTitleProblem(value.linkTitle) : null;

  return (
    <OptRow label={t('label')} group>
      {!login || login.expired ? (
        <p className="flex min-h-8 flex-wrap items-center gap-x-3 text-xs text-muted">
          <span>{login ? t('expired') : t(canManage ? 'connectWhy' : 'askManager')}</span>
          {canManage ? (
            <a href={startUrl(channelId)} target="_blank" rel="noopener" className="font-bold text-ink underline underline-offset-2">
              {t(login ? 'reconnect' : 'connect')}
            </a>
          ) : null}
        </p>
      ) : (
        <div className="grid min-w-0 gap-2">
          {value ? (
            <div className="flex min-w-0 items-start gap-3">
              <Thumb src={value.product.image} />
              <div className="grid min-w-0 flex-1 gap-1.5">
                <p className="truncate text-xs font-semibold text-ink">{value.product.title}</p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <input
                    value={value.linkTitle}
                    onChange={(e) => onChange({ ...value, linkTitle: e.target.value.slice(0, 60) })}
                    aria-label={t('linkTitle')}
                    aria-invalid={problem !== null}
                    placeholder={t('linkTitle')}
                    autoComplete="off"
                    className="field !h-9 w-full max-w-[17rem] !py-0 !text-sm"
                  />
                  <span className="text-[11px] tabular-nums text-faint">
                    {value.linkTitle.trim().length}/{LINK_TITLE_MAX}
                  </span>
                  <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-muted hover:text-ink">
                    {t('change')}
                  </button>
                  <button type="button" onClick={() => onChange(null)} className="text-xs font-medium text-muted hover:text-ink">
                    {t('remove')}
                  </button>
                </div>
                {problem ? (
                  <p role="alert" className="text-[11px] font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]">
                    {t(problem === 'empty' ? 'linkEmpty' : problem === 'long' ? 'linkLong' : 'linkChars')}
                  </p>
                ) : null}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="btn btn-ghost btn-sm justify-self-start"
            >
              {t(open ? 'close' : 'add')}
            </button>
          )}
          {open ? (
            <ProductList
              key={channelId}
              channelId={channelId}
              ownShop={login.ownShop}
              canManage={canManage}
              locale={locale}
              onClose={value ? () => setOpen(false) : undefined}
              onPick={(product) => {
                onChange({ channelId, product, linkTitle: suggestLinkTitle(product.title) });
                setOpen(false);
              }}
            />
          ) : null}
        </div>
      )}
    </OptRow>
  );
}

function Thumb({ src }: { src: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-11 w-11 shrink-0 rounded-lg object-cover" />
  ) : (
    <span aria-hidden="true" className="h-11 w-11 shrink-0 rounded-lg bg-line" />
  );
}

function ProductList({
  channelId,
  ownShop,
  canManage,
  locale,
  onPick,
  onClose,
}: {
  channelId: string;
  ownShop: boolean;
  canManage: boolean;
  locale: string;
  onPick: (p: ShopProduct) => void;
  onClose?: () => void;
}) {
  const t = useT(tiktokShopMessages);
  const [source, setSource] = useState<ShopSource>('showcase');
  const [words, setWords] = useState('');
  /** The search the list shows; typing alone doesn't change it. */
  const [asked, setAsked] = useState('');
  const [items, setItems] = useState<ShopProduct[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  /** Answers to an older tab or search are dropped. */
  const latest = useRef(0);

  const load = useCallback(
    async (from: ShopSource, q: string, page: string | null) => {
      const mine = ++latest.current;
      setAsked(q);
      setLoading(true);
      setErr(null);
      if (!page) {
        setItems([]);
        setNext(null);
      }
      try {
        const qs = new URLSearchParams({ channel_id: channelId, source: from });
        if (q) qs.set('q', q);
        if (page) qs.set('page', page);
        const r = await fetch(`/api/tiktok-shop/products?${qs}`, { cache: 'no-store' });
        const j = (await r.json().catch(() => ({}))) as Partial<ShopProductPage> & { error?: string };
        if (mine !== latest.current) return;
        if (!r.ok || !j.products) {
          setErr(j.error ?? 'failed');
          return;
        }
        const got = j.products;
        // TikTok can repeat a product across pages when the showcase changes.
        setItems((old) => (page ? [...old, ...got.filter((p) => !old.some((o) => o.id === p.id))] : got));
        setNext(j.next ?? null);
      } catch {
        if (mine === latest.current) setErr('failed');
      } finally {
        if (mine === latest.current) setLoading(false);
      }
    },
    [channelId],
  );
  useEffect(() => {
    void load(source, '', null);
    return () => {
      latest.current++;
    };
  }, [load, source]);

  const needle = words.trim().toLowerCase();
  const shown = source === 'showcase' && needle ? items.filter((p) => p.title.toLowerCase().includes(needle)) : items;
  const known = ['reconnect', 'no_shop', 'no_permission', 'busy'].includes(err ?? '') ? err : 'failed';

  return (
    <div className="grid min-w-0 gap-2 rounded-xl border border-line p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {ownShop
          ? (['showcase', 'shop'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={source === s}
                onClick={() => {
                  if (s === source) return;
                  setWords('');
                  setSource(s);
                }}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${source === s ? 'bg-ink text-paper' : 'text-muted hover:text-ink'}`}
              >
                {t(s)}
              </button>
            ))
          : null}
        <input
          type="search"
          value={words}
          onChange={(e) => setWords(e.target.value.slice(0, 100))}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (source === 'shop') void load('shop', words.trim(), null);
          }}
          placeholder={t(source === 'shop' ? 'searchShop' : 'filterShowcase')}
          aria-label={t(source === 'shop' ? 'searchShop' : 'filterShowcase')}
          className="field !h-9 min-w-40 flex-1 !py-0 !text-sm"
        />
        {source === 'shop' ? (
          <button type="button" onClick={() => void load('shop', words.trim(), null)} className="btn btn-ghost btn-sm">
            {t('search')}
          </button>
        ) : null}
        {onClose ? (
          <button type="button" onClick={onClose} className="text-xs font-medium text-muted hover:text-ink">
            {t('close')}
          </button>
        ) : null}
      </div>

      {shown.length ? (
        <ul className="max-h-72 overflow-y-auto">
          {shown.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                disabled={p.problem !== null}
                onClick={() => onPick(p)}
                className="flex w-full min-w-0 items-center gap-3 rounded-lg p-1.5 text-left transition hover:bg-paper disabled:cursor-not-allowed disabled:opacity-55"
              >
                <Thumb src={p.image} />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate text-xs font-semibold text-ink">{p.title}</span>
                  <span className="truncate text-[11px] text-muted">
                    {[priceLabel(p, locale), p.shop, p.problem ? t(p.problem) : ''].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div aria-live="polite" className="text-xs text-muted">
        {loading ? (
          t('loading')
        ) : err ? (
          <span className="flex flex-wrap items-center gap-x-3">
            <span>{t(`err_${known}`)}</span>
            {(err === 'reconnect' || err === 'no_permission') && canManage ? (
              <a href={startUrl(channelId)} target="_blank" rel="noopener" className="font-bold text-ink underline underline-offset-2">
                {t('reconnect')}
              </a>
            ) : (
              <button
                type="button"
                onClick={() => void load(source, asked, items.length ? next : null)}
                className="font-bold text-ink underline underline-offset-2"
              >
                {t('retry')}
              </button>
            )}
          </span>
        ) : !shown.length ? (
          t(source === 'shop' ? 'emptyShop' : items.length ? 'emptyFilter' : 'emptyShowcase')
        ) : null}
      </div>
      {next && !loading && !err ? (
        <button
          type="button"
          onClick={() => void load(source, asked, next)}
          className="btn btn-ghost btn-sm justify-self-center"
        >
          {t('more')}
        </button>
      ) : null}
    </div>
  );
}
