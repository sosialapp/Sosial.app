'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Eye, Heart, Loader2, MessageCircle, RefreshCw, Share2, Trash2, X } from '@/components/icons';
import ChannelAvatar from '@/components/ChannelAvatar';
import { BRAND_NAMES, type BrandProvider } from '@/components/BrandIcon';
import { channelAvatar } from '@/lib/channelAvatar';
import { createClient } from '@/lib/supabase/client';
import { useLocale, useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { channelPostMessages } from '@/lib/i18n/channelPosts';
import {
  CHANNEL_POST_COLUMNS,
  DELETE_KIND,
  DELETE_PROVIDERS,
  DELETE_STUCK_MS,
  deleteInApp,
  LIST_PROVIDERS,
  SENT_ONLY,
  deleteState,
  type ChannelPostRow,
} from '@/lib/channelPosts';
import type { ConnectedChannel } from '@/lib/types';

/**
 * Posts view (p248): the latest 50 posts of one channel, made in Sosial or
 * not, with "delete on the network". Reads channel_posts directly (members
 * can read it); refresh and delete go through RPCs that queue worker jobs,
 * and the view polls while a refresh or delete is in flight.
 */

interface SyncRow {
  channel_id: string;
  synced_at: string;
  error: string | null;
}

function network(provider: string): string {
  return BRAND_NAMES[provider as BrandProvider] ?? provider;
}

function accountName(c: ConnectedChannel): string {
  return c.display_name ?? (c.handle ? `@${c.handle}` : null) ?? c.external_id;
}

function ago(iso: string | null, locale: string): string {
  if (!iso) return '';
  const diff = Date.now() - Date.parse(iso);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const mins = Math.round(diff / 60_000);
  if (Math.abs(mins) < 60) return rtf.format(-mins, 'minute');
  const hours = Math.round(mins / 60);
  if (Math.abs(hours) < 24) return rtf.format(-hours, 'hour');
  return rtf.format(-Math.round(hours / 24), 'day');
}

export default function ChannelPostsView({
  channels,
  initialChannelId,
  canDelete,
}: {
  channels: ConnectedChannel[];
  initialChannelId: string | null;
  canDelete: boolean;
}) {
  const t = useT(channelPostMessages);
  const locale = useLocale();
  const sb = useMemo(() => createClient(), []);
  const live = channels.filter((c) => c.status === 'connected');
  const [channelId, setChannelId] = useState<string | null>(
    initialChannelId && live.some((c) => c.id === initialChannelId) ? initialChannelId : live[0]?.id ?? null,
  );
  const channel = live.find((c) => c.id === channelId) ?? null;
  const [posts, setPosts] = useState<ChannelPostRow[] | null>(null);
  const [sync, setSync] = useState<SyncRow | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshAsked, setRefreshAsked] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ChannelPostRow | null>(null);

  const load = useCallback(async () => {
    if (!channelId) return;
    const [p, s] = await Promise.all([
      sb
        .from('channel_posts')
        .select(CHANNEL_POST_COLUMNS)
        .eq('channel_id', channelId)
        .is('deleted_at', null)
        .order('posted_at', { ascending: false, nullsFirst: false })
        .limit(50),
      sb.from('channel_post_syncs').select('channel_id, synced_at, error').eq('channel_id', channelId).maybeSingle(),
    ]);
    if (p.error) {
      setErr(t('errServer'));
      return;
    }
    setPosts((p.data ?? []) as unknown as ChannelPostRow[]);
    setSync((s.data as SyncRow | null) ?? null);
  }, [channelId, sb, t]);

  const refresh = useCallback(async () => {
    if (!channelId) return;
    setRefreshing(true);
    setErr(null);
    const { error } = await sb.rpc('request_channel_posts_sync', { p_channel: channelId });
    if (error) {
      setRefreshing(false);
      setErr(t('errServer'));
      return;
    }
    setRefreshAsked(Date.now());
  }, [channelId, sb, t]);

  // New channel: load, and refresh once when it was never read or is stale.
  useEffect(() => {
    setPosts(null);
    setSync(null);
    setRefreshAsked(null);
    setRefreshing(false);
    void load();
  }, [load]);

  useEffect(() => {
    if (posts === null || !channel || !LIST_PROVIDERS.has(channel.provider)) return;
    const stale = !sync || Date.now() - Date.parse(sync.synced_at) > 10 * 60_000;
    if (stale && refreshAsked === null) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts === null, sync?.synced_at, channel?.id]);

  // A refresh is done once the sync row is newer than the ask.
  useEffect(() => {
    if (refreshAsked && sync && Date.parse(sync.synced_at) >= refreshAsked - 5_000) {
      setRefreshing(false);
      setRefreshAsked(null);
    }
  }, [sync, refreshAsked]);

  // Poll while something is in flight: a refresh, or a delete with no answer yet.
  const pendingDeletes = (posts ?? []).some((p) => deleteState(p) === 'pending');
  useEffect(() => {
    if (!refreshing && !pendingDeletes) return;
    const id = window.setInterval(() => void load(), 3_000);
    const stop = window.setTimeout(() => setRefreshing(false), 90_000);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(stop);
    };
  }, [refreshing, pendingDeletes, load]);

  async function requestDelete(p: ChannelPostRow) {
    setConfirm(null);
    setPosts((cur) =>
      (cur ?? []).map((x) => (x.id === p.id ? { ...x, delete_requested_at: new Date().toISOString(), delete_error: null } : x)),
    );
    const { error } = await sb.rpc('request_channel_post_delete', { p_post: p.id });
    if (error) {
      setPosts((cur) =>
        (cur ?? []).map((x) =>
          x.id === p.id ? { ...x, delete_error: /forbidden/.test(error.message) ? t('ownerOnly') : t('errServer') } : x,
        ),
      );
    }
  }

  if (!live.length) {
    return <p className="rounded-2xl border border-line bg-card px-5 py-8 text-center text-sm text-muted">{t('noChannels')}</p>;
  }

  const net = channel ? network(channel.provider) : '';
  const canList = !!channel && LIST_PROVIDERS.has(channel.provider);
  const inAppOnly = !!channel && deleteInApp(channel);
  const deletable = !!channel && DELETE_PROVIDERS.has(channel.provider) && !inAppOnly;
  const deleteLabel = channel ? (DELETE_KIND[channel.provider] === 'trash' ? t('trash') : DELETE_KIND[channel.provider] === 'unpublish' ? t('unpublish') : t('delete')) : t('delete');

  return (
    <div className="space-y-4">
      {/* Channel picker: one chip per live account. */}
      <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label={t('channel')}>
        {live.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={c.id === channelId}
            onClick={() => setChannelId(c.id)}
            className={`flex shrink-0 items-center gap-2 rounded-full border px-2.5 py-1.5 text-[13px] font-bold transition ${
              c.id === channelId ? 'border-ink bg-ink text-paper' : 'border-line bg-card text-ink hover:bg-paper-dim'
            }`}
          >
            <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={22} badge />
            <span className="max-w-[160px] truncate">{accountName(c)}</span>
          </button>
        ))}
      </div>

      {channel ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-bold text-ink">{accountName(channel)} · {net}</p>
            <p className="text-xs text-muted">
              {SENT_ONLY.has(channel.provider)
                ? fill(t('cantList'), { network: net })
                : sync
                  ? fill(t('lastRead'), { when: ago(sync.synced_at, locale) })
                  : canList
                    ? t('never')
                    : fill(t('cantList'), { network: net })}
            </p>
          </div>
          {canList ? (
            <button type="button" onClick={() => void refresh()} disabled={refreshing} className="btn btn-ghost !py-2 !text-xs">
              {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              {refreshing ? t('refreshing') : t('refresh')}
            </button>
          ) : null}
        </div>
      ) : null}

      {sync?.error ? (
        <p className="rounded-xl bg-[#FDF3D7] px-3.5 py-2.5 text-xs font-bold text-[#8a6100] dark:bg-[#2b2417] dark:text-[#e6a417]">
          {fill(t('readError'), { error: sync.error })}
        </p>
      ) : null}
      {err ? (
        <p className="rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">{err}</p>
      ) : null}
      {inAppOnly ? (
        <p className="rounded-xl bg-paper-dim px-3.5 py-2.5 text-xs text-muted">{fill(t('inAppOnly'), { network: net })}</p>
      ) : null}

      {posts === null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted" aria-hidden="true" />
        </div>
      ) : posts.length === 0 ? (
        <p className="rounded-2xl border border-line bg-card px-5 py-8 text-center text-sm text-muted">{refreshing ? t('refreshing') : t('empty')}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="channel-posts">
          {posts.map((p) => {
            const state = deleteState(p);
            const stuck = state === 'pending' && p.delete_requested_at && Date.now() - Date.parse(p.delete_requested_at) > DELETE_STUCK_MS;
            return (
              <li key={p.id} className="flex flex-col overflow-hidden rounded-2xl border border-line bg-card">
                {p.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.thumbnail} alt="" loading="lazy" className="aspect-[4/3] w-full bg-paper-dim object-cover" />
                ) : null}
                <div className="flex flex-1 flex-col gap-2 p-3.5">
                  <p className="line-clamp-4 text-[13px] leading-relaxed text-ink">{p.body ?? <span className="text-faint">{t('untitled')}</span>}</p>
                  <p className="text-[11px] text-faint">
                    {p.posted_at ? new Date(p.posted_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : ''}
                    {p.post_target_id ? ` · ${t('viaSosial')}` : ''}
                  </p>
                  <div className="flex flex-wrap gap-3 text-[11px] font-bold tabular-nums text-muted">
                    <span className="flex items-center gap-1" title={t('likes')}><Heart className="h-3 w-3" aria-hidden="true" />{p.likes}</span>
                    <span className="flex items-center gap-1" title={t('comments')}><MessageCircle className="h-3 w-3" aria-hidden="true" />{p.comments}</span>
                    <span className="flex items-center gap-1" title={t('shares')}><Share2 className="h-3 w-3" aria-hidden="true" />{p.shares}</span>
                    {p.views != null ? (
                      <span className="flex items-center gap-1" title={t('views')}><Eye className="h-3 w-3" aria-hidden="true" />{p.views}</span>
                    ) : null}
                  </div>
                  {state === 'failed' ? (
                    <p className="rounded-lg bg-[#FDEBEC] px-2.5 py-1.5 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                      {fill(t('deleteFailed'), { error: p.delete_error ?? '' })}
                    </p>
                  ) : stuck ? (
                    <p className="text-[11px] font-bold text-[#8a6100] dark:text-[#e6a417]">{fill(t('stuck'), { network: net })}</p>
                  ) : null}
                  <div className="mt-auto flex items-center justify-end gap-2 pt-1">
                    {p.url ? (
                      <a href={p.url} target="_blank" rel="noopener noreferrer" className="btn btn-ghost !px-2.5 !py-1.5 !text-[11px]">
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        {t('open')}
                      </a>
                    ) : null}
                    {deletable ? (
                      <button
                        type="button"
                        disabled={!canDelete || (state === 'pending' && !stuck)}
                        title={canDelete ? undefined : t('ownerOnly')}
                        onClick={() => setConfirm(p)}
                        className="btn !px-2.5 !py-1.5 !text-[11px] bg-[#FDEBEC] text-[#9F2F2D] hover:bg-[#f9d9db] disabled:opacity-60 dark:bg-[#2c1b1b] dark:text-[#f2a8a8]"
                      >
                        {state === 'pending' && !stuck ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3 w-3" aria-hidden="true" />}
                        {state === 'pending' && !stuck ? t('deleting') : state === 'failed' || stuck ? t('retry') : deleteLabel}
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {confirm && channel ? (
        <ConfirmDelete
          title={fill(t('confirmTitle'), { network: net })}
          body={
            DELETE_KIND[channel.provider] === 'trash'
              ? t('confirmTrash')
              : DELETE_KIND[channel.provider] === 'unpublish'
                ? t('confirmUnpublish')
                : fill(t('confirmBody'), { network: net })
          }
          preview={confirm.body ?? t('untitled')}
          confirmLabel={DELETE_KIND[channel.provider] ? deleteLabel : fill(t('confirmDelete'), { network: net })}
          cancelLabel={t('cancel')}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void requestDelete(confirm)}
        />
      ) : null}
    </div>
  );
}

function ConfirmDelete({
  title,
  body,
  preview,
  confirmLabel,
  cancelLabel,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  preview: string;
  confirmLabel: string;
  cancelLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  if (!mounted) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="flex w-full max-w-md flex-col overflow-hidden rounded-t-2xl border border-line bg-card shadow-[0_24px_70px_-24px_rgba(0,0,0,0.5)] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line-soft px-4 py-3">
          <h2 className="font-display text-base font-extrabold text-ink">{title}</h2>
          <button type="button" onClick={onCancel} aria-label={cancelLabel} className="shrink-0 rounded-full p-1.5 text-muted transition hover:bg-paper-dim hover:text-ink">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="space-y-3 px-4 py-4">
          <p className="line-clamp-3 rounded-xl bg-paper-dim px-3.5 py-2.5 text-[13px] text-ink">{preview}</p>
          <p className="text-sm leading-relaxed text-ink">{body}</p>
        </div>
        <div className="flex justify-end gap-2 border-t border-line-soft px-4 py-3">
          <button type="button" onClick={onCancel} className="btn btn-ghost !py-2 !text-xs">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} className="btn !py-2 !text-xs bg-[#9F2F2D] text-white hover:bg-[#8a2020]">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}
