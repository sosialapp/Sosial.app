'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { cancelPostMessages } from '@/lib/i18n/cancelPost';
import { useT } from '@/lib/i18n/client';
import { cancelScheduled, GoingOutError, goingOut } from '@/lib/cancelPost';
import { deletePost } from '@/lib/posts';
import { createClient } from '@/lib/supabase/client';
import type { PostWithTargets } from '@/lib/types';

/** Scheduled or waiting for approval: it can be cancelled before it goes out. */
export const canCancel = (p: PostWithTargets) => p.status === 'queued' || p.status === 'approval';

/**
 * Asks what to do with a post that has not gone out: back to drafts, or
 * delete it. `parts` is the post, or every part of a thread. A draft or a
 * failed post can only be deleted.
 */
export default function CancelPostDialog({
  parts,
  onClose,
  onDone,
}: {
  parts: PostWithTargets[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT(cancelPostMessages);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const scheduled = parts.some(canCancel);
  // Each channel can have its own time, so some may be live already. Deleting
  // is then a different question (the Posts page asks it).
  const partly = parts.some((p) => p.post_targets.some((tg) => tg.status === 'sent'));
  const title = t(scheduled ? 'title' : 'delTitle');

  async function run(what: 'draft' | 'delete') {
    setBusy(true);
    setErr(null);
    try {
      const sb = createClient();
      if (what === 'draft') await cancelScheduled(sb, parts.map((p) => p.id));
      else {
        if (goingOut(parts.flatMap((p) => p.post_targets))) throw new GoingOutError('going out');
        for (const p of parts) await deletePost(sb, p.id);
      }
      onDone();
    } catch (e) {
      setErr(e instanceof GoingOutError ? t('busy') : e instanceof Error && e.message ? e.message : t('failed'));
      setBusy(false);
    }
  }

  const choice = (what: 'draft' | 'delete', label: string, sub: string) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => void run(what)}
      className="w-full rounded-2xl border border-line bg-paper px-4 py-3 text-left transition hover:bg-bone disabled:opacity-50"
    >
      <span className={`block text-sm font-bold ${what === 'delete' ? 'text-[#9F2F2D] dark:text-[#f2a8a8]' : 'text-ink'}`}>{label}</span>
      <span className="mt-0.5 block text-xs text-muted">{sub}</span>
    </button>
  );

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[110] flex items-end justify-center bg-black/40 p-4 sm:items-center"
      onClick={() => (busy ? undefined : onClose())}
    >
      <div className="w-full max-w-sm rounded-3xl border border-line bg-card p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <p className="font-display text-lg font-extrabold tracking-tight">{title}</p>
        <div className="mt-4 space-y-2">
          {scheduled ? choice('draft', t(partly ? 'rest' : 'draft'), t(partly ? 'restB' : 'draftB')) : null}
          {partly ? null : choice('delete', t('del'), t('delB'))}
        </div>
        {err ? <p role="alert" className="mt-3 rounded-xl bg-[#FDEBEC] px-3 py-2 text-xs font-bold text-[#9F2F2D]">{err}</p> : null}
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className="mt-4 w-full rounded-full px-4 py-2 text-sm font-bold text-soft transition hover:bg-bone disabled:opacity-50"
        >
          {t('keep')}
        </button>
      </div>
    </div>,
    // Inside the theme scope, like the calendar's own dialogs.
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}
