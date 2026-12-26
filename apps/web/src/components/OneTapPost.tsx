'use client';

/**
 * One-tap posting (Substack). The network has no posting API, so its composer
 * opens with the text filled in, the person presses Post there, and says so
 * here. Photos and videos cannot travel in a link: they are saved first.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createClient } from '@/lib/supabase/client';
import ChannelAvatar from '@/components/ChannelAvatar';
import SafeImg from '@/components/SafeImg';
import { ArrowUpRight, Check, Download, X } from '@/components/icons';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { signPostMedia } from '@/lib/mediaUpload';
import { providerMeta } from '@/lib/providers';
import { readyTarget, substackComposeUrl } from '@/lib/substack';

export interface OneTap {
  targetId: string;
  postId: string;
  provider: string;
  text: string;
  avatar?: string;
  hasMedia: boolean;
  /** The composer is already open in its own tab. */
  opened?: boolean;
}

interface OneTapSource {
  id: string;
  body?: string | null;
  post_media?: unknown[] | null;
  post_targets?: { id: string; provider: string; channel_id: string; status: string; caption: string | null }[] | null;
}

/** What waits for the person on this post, or null. */
export function oneTapOf(post: OneTapSource, avatarOf?: (channelId: string) => string | undefined): OneTap | null {
  const t = readyTarget(post.post_targets);
  if (!t) return null;
  return {
    targetId: t.id,
    postId: post.id,
    provider: t.provider,
    text: t.caption?.trim() || post.body || '',
    avatar: avatarOf?.(t.channel_id),
    hasMedia: (post.post_media ?? []).length > 0,
  };
}

function copyText(text: string): void {
  if (text) void navigator.clipboard?.writeText(text).catch(() => {});
}

/** From a click: straight to the network when nothing has to be saved first. */
export function startOneTap(o: OneTap): OneTap {
  if (o.hasMedia) return o;
  copyText(o.text);
  const w = window.open(substackComposeUrl(o.text).url, '_blank');
  if (!w) return o;
  w.opener = null;
  return { ...o, opened: true };
}

interface Item {
  id: string;
  kind: string;
  url: string;
}

async function saveFile(item: Item, n: number): Promise<void> {
  try {
    const blob = await fetch(item.url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))));
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = `sosial-${n}.${(blob.type.split('/')[1] || (item.kind === 'video' ? 'mp4' : 'jpg')).replace('jpeg', 'jpg').replace('quicktime', 'mov')}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  } catch {
    // The file server refused a direct read: show it, so it can be saved there.
    window.open(item.url, '_blank', 'noopener,noreferrer');
  }
}

export default function OneTapDialog({
  post,
  onClose,
  onSettled,
}: {
  post: OneTap;
  onClose: () => void;
  /** Posted or skipped: reload whatever lists it. */
  onSettled: () => void;
}) {
  const t = useMessages();
  const n = providerMeta(post.provider).label;
  const [opened, setOpened] = useState(!!post.opened);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const { url, filled } = substackComposeUrl(post.text);

  useEffect(() => {
    if (!post.hasMedia) return;
    let live = true;
    const sb = createClient();
    void (async () => {
      const { data } = await sb
        .from('post_media')
        .select('position, media_assets(id, kind, storage_path)')
        .eq('post_id', post.postId)
        .order('position');
      const rows = ((data ?? []) as unknown as { media_assets: { id: string; kind: string; storage_path: string } | null }[])
        .flatMap((r) => (r.media_assets ? [r.media_assets] : []));
      const signed = await Promise.all(
        rows.map((m) => signPostMedia(sb, m.storage_path).then((u) => ({ id: m.id, kind: m.kind, url: u })).catch(() => null)),
      );
      if (live) setItems(signed.filter((x): x is Item => !!x));
    })();
    return () => {
      live = false;
    };
  }, [post.hasMedia, post.postId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function settle(fn: 'target_posted' | 'target_skipped') {
    setBusy(true);
    setErr(null);
    const { error } = await createClient().rpc(fn, { p_target: post.targetId });
    setBusy(false);
    if (error) setErr(error.message);
    else onSettled();
  }

  const openLink = (cls: string) => (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => {
        copyText(post.text);
        setOpened(true);
      }}
      className={cls}
    >
      {fill(t('otPostOn'), { n })}
      <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
    </a>
  );
  const big = 'inline-flex w-full items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-bold transition disabled:opacity-50';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={fill(t('otPostOn'), { n })}
      className="fixed inset-0 z-[130] flex items-end justify-center bg-black/45 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl border border-line bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-ink shadow-2xl sm:max-w-[420px] sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <ChannelAvatar provider={post.provider} avatar={post.avatar} size={40} />
          <p className="min-w-0 flex-1 font-display text-lg font-extrabold leading-tight tracking-tight">
            {fill(t(opened ? 'otAsk' : 'otTitle'), { n })}
          </p>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="-mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-soft">
          {opened ? (post.text ? t('otCopied') : null) : fill(t(filled ? 'otHow' : 'otHowPaste'), { n })}
        </p>

        {!opened && post.text ? (
          <p className="mt-3 line-clamp-4 whitespace-pre-line rounded-2xl bg-surface px-3.5 py-3 text-sm leading-relaxed">{post.text}</p>
        ) : null}

        {items.length ? (
          <div className="mt-4">
            <p className="text-xs text-muted">{fill(t('otMedia'), { n })}</p>
            <ul className="mt-2 grid grid-cols-3 gap-2">
              {items.map((m, i) => (
                <li key={m.id} className="relative aspect-square overflow-hidden rounded-2xl bg-surface">
                  {m.kind === 'video' ? (
                    <video src={m.url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                  ) : (
                    <SafeImg src={m.url} alt="" className="h-full w-full object-cover" />
                  )}
                  <button
                    type="button"
                    onClick={() => void saveFile(m, i + 1)}
                    className="absolute inset-x-1.5 bottom-1.5 inline-flex items-center justify-center gap-1 rounded-full bg-black/65 px-2 py-1.5 text-[11px] font-bold text-white transition hover:bg-black/80"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('otSave')}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {err ? (
          <p role="alert" className="mt-3 rounded-xl bg-[#FDEBEC] px-3 py-2 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
            {err}
          </p>
        ) : null}

        <div className="mt-5 space-y-2">
          {opened ? (
            <>
              <button type="button" disabled={busy} onClick={() => void settle('target_posted')} className={`${big} bg-accent text-on-accent hover:opacity-90`}>
                <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                {t('otDone')}
              </button>
              {openLink(`${big} border border-line hover:bg-surface`)}
            </>
          ) : (
            openLink(`${big} bg-accent text-on-accent hover:opacity-90`)
          )}
          <button type="button" disabled={busy} onClick={() => void settle('target_skipped')} className={`${big} !py-2 text-muted hover:text-ink`}>
            {t('otSkip')}
          </button>
        </div>
      </div>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}
