'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { storageKey, tourFor } from '@/components/tour/steps';
import { pickPopup } from '@/lib/popupPick';

/**
 * Announcement popup on the dashboard (owner-authored, Owner console → Popups).
 *
 * Shown once per user, ever. Before it appears the browser claims it by
 * inserting the (popup, user) row into web_popup_seen; the primary key lets
 * exactly one insert win, so only the tab or device that wins shows it (two
 * tabs opened at once can't both show it). Closing it, clicking its button or
 * reloading all end it for good, on every device. localStorage, kept per
 * user, is a second guard. At most one popup per page load; if several are live, the newest
 * unseen one shows and the next waits for a later visit. If anything fails
 * (offline, a read error) it shows nothing rather than risk showing twice.
 * A page whose onboarding tour hasn't run yet goes first: the popup waits for
 * the next page.
 */

export interface PopupContent {
  id: string;
  title: string;
  body: string;
  media_url: string | null;
  media_kind: 'image' | 'video' | null;
  cta_label: string | null;
  cta_url: string | null;
}

/** Per user, so a second person on the same browser still gets their one view. */
const localKey = (userId: string) => `sosial-popups-seen:${userId}`;

function readLocal(userId: string): Set<string> {
  try {
    const v = JSON.parse(window.localStorage.getItem(localKey(userId)) ?? '[]');
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}

function markLocal(userId: string, id: string) {
  try {
    const s = readLocal(userId);
    s.add(id);
    // Keep the list short: only recent ids matter.
    window.localStorage.setItem(localKey(userId), JSON.stringify([...s].slice(-50)));
  } catch {
    /* private mode: the database record still holds */
  }
}

function tourPending(pathname: string): boolean {
  const id = tourFor(pathname);
  if (!id) return false;
  try {
    return window.localStorage.getItem(storageKey(id)) !== '1';
  } catch {
    return false;
  }
}

/** The card itself, also used as the live preview in the Owner console. */
export function PopupCard({ popup, onClose }: { popup: Omit<PopupContent, 'id'>; onClose: () => void }) {
  const [mediaOk, setMediaOk] = useState(true);
  const external = !!popup.cta_url && /^https:\/\//.test(popup.cta_url);
  return (
    <div className="relative w-full max-w-md overflow-hidden rounded-3xl bg-card text-ink shadow-[0_30px_80px_-30px_rgba(0,0,0,0.6)]">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute top-3 right-3 z-10 grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white transition hover:bg-black/70"
        data-popup-close
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
      {popup.media_url && mediaOk ? (
        popup.media_kind === 'video' ? (
          <video
            src={popup.media_url}
            className="block max-h-[45vh] w-full bg-black object-contain"
            autoPlay
            muted
            loop
            playsInline
            controls
            onError={() => setMediaOk(false)}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- owner-uploaded asset on the public media host
          <img
            src={popup.media_url}
            alt=""
            className="block max-h-[45vh] w-full bg-surface object-contain"
            onError={() => setMediaOk(false)}
          />
        )
      ) : null}
      <div className="p-6">
        <h2 className="pr-8 font-display text-xl font-extrabold tracking-tight">{popup.title}</h2>
        {popup.body ? <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-muted">{popup.body}</p> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {popup.cta_url && popup.cta_label ? (
            <a
              href={popup.cta_url}
              onClick={onClose}
              {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              className="btn btn-primary"
            >
              {popup.cta_label}
            </a>
          ) : null}
          <button type="button" onClick={onClose} className="btn btn-ghost">
            {popup.cta_url && popup.cta_label ? 'Not now' : 'Got it'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AnnouncementPopup() {
  const pathname = usePathname();
  const [popup, setPopup] = useState<PopupContent | null>(null);
  // One look per page load, however many navigations or re-renders follow.
  const checked = useRef(false);
  const inflight = useRef(false);

  useEffect(() => {
    if (checked.current || inflight.current || popup) return;
    if (tourPending(pathname)) return; // the tour has this page; try on the next one
    inflight.current = true;
    void (async () => {
      try {
        const sb = createClient();
        const {
          data: { user },
        } = await sb.auth.getUser();
        if (!user) return;
        const now = new Date().toISOString();
        const { data: rows, error } = await sb
          .from('web_popups')
          .select('id,title,body,media_url,media_kind,cta_label,cta_url')
          .lte('starts_at', now)
          .gt('ends_at', now)
          .order('created_at', { ascending: false })
          .limit(5);
        if (error || !rows?.length) return;
        const ids = rows.map((r) => r.id as string);
        const { data: seen, error: seenErr } = await sb.from('web_popup_seen').select('popup_id').in('popup_id', ids);
        if (seenErr) return; // can't tell: show nothing rather than risk a repeat
        const pick = pickPopup(
          rows as PopupContent[],
          (seen ?? []).map((s) => String(s.popup_id)),
          readLocal(user.id),
        );
        if (!pick) return;
        // Claim it first: shown once means once, even if the tab closes now.
        // A plain insert, not an upsert: if another tab or device already
        // claimed it, the primary key rejects this one and it stays hidden here.
        markLocal(user.id, pick.id);
        const { data: claimed, error: claimErr } = await sb
          .from('web_popup_seen')
          .insert({ popup_id: pick.id, user_id: user.id })
          .select('popup_id');
        if (claimErr || !claimed?.length) return; // already claimed, or couldn't record: don't show
        setPopup(pick);
      } catch {
        /* offline or blocked: nothing to show */
      } finally {
        checked.current = true;
        inflight.current = false;
      }
    })();
  }, [pathname, popup]);

  const close = useCallback(() => setPopup(null), []);

  // Esc closes; the page behind doesn't scroll while it's open.
  useEffect(() => {
    if (!popup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = window.setTimeout(() => (document.querySelector('[data-popup-close]') as HTMLElement | null)?.focus(), 50);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
      window.clearTimeout(t);
    };
  }, [popup, close]);

  if (!popup) return null;
  return (
    <div
      className="fixed inset-0 z-[90] grid place-items-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={popup.title}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <PopupCard popup={popup} onClose={close} />
    </div>
  );
}
