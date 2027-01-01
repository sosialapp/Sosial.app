'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { MAX_STEPS, TOURS, midTask, storageKey, tourFor, type TourId, type TourStep } from './steps';
import Welcome, { markWelcomeBackSeen, markWelcomeSeen, noteReturning, welcomeBackPending, welcomePending } from './Welcome';

/**
 * Page walkthrough: dims the screen, rings one element and explains it in a
 * card. Four hops at most, once per page per device (localStorage), skipped
 * with Esc or the Skip button. Settings can replay it.
 *
 * Targets are plain `[data-tour="..."]` attributes, so the steps live in
 * steps.ts, the copy in lib/i18n/tour.ts, and the pages only carry a name. A step whose element is not on screen right now
 * is dropped instead of pointing at nothing.
 *
 * A new account (`newUser`, see Welcome) first gets the one-time "What Sosial
 * offers" card in place of its first walkthrough; the card's button starts it.
 * Someone back after 14+ days away (`returning`) gets its Welcome back version
 * once, on whatever page they land.
 */

type Rect = { top: number; left: number; width: number; height: number };

const RING_PAD = 8;
const CARD_W = 312;
const EDGE = 16;
/** Room to keep for the card when placing it (the longest text in the longest language). */
const CARD_H = 248;
/** Pages stream in: look every POLL ms, stop waiting for missing spots after PATIENCE. */
const POLL = 300;
const PATIENCE = 6000;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/** The target as shown: a page may carry one copy for phones and one for computers. */
function findTarget(name: string): Element | undefined {
  return [...document.querySelectorAll(`[data-tour="${name}"]`)].find((el) => el.getClientRects().length > 0);
}

/** `text`: lib/i18n/tour.ts for this visitor's language, resolved on the server. */
export default function Tour({ text, newUser = false, returning = false }: { text: Record<string, string>; newUser?: boolean; returning?: boolean }) {
  const pathname = usePathname();
  const t = (key: string) => text[key] ?? key;
  const [tour, setTour] = useState<TourId | null>(null);
  /** The walkthrough waiting behind the welcome card, while it is open. */
  const [welcome, setWelcome] = useState<TourId | null>(null);
  const [steps, setSteps] = useState<TourStep[]>([]);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [back, setBack] = useState(false);

  const step = tour ? steps[index] : undefined;

  const finish = useCallback(
    (markSeen: boolean) => {
      if (tour && markSeen) {
        try {
          window.localStorage.setItem(storageKey(tour), '1');
        } catch {
          /* private mode */
        }
      }
      setTour(null);
      setSteps([]);
      setIndex(0);
      setRect(null);
    },
    [tour],
  );

  const begin = useCallback((id: TourId) => {
    const present = TOURS[id].filter((s) => findTarget(s.target)).slice(0, MAX_STEPS);
    if (!present.length) return false;
    setSteps(present);
    setIndex(0);
    setRect(null);
    setTour(id);
    return true;
  }, []);

  const continueFromWelcome = useCallback(() => {
    markWelcomeSeen();
    const id = welcome;
    setWelcome(null);
    if (id) begin(id);
  }, [welcome, begin]);

  // Back after a long break: remember it, then show the card once the page settles.
  useEffect(() => {
    if (returning && !newUser) noteReturning();
  }, [returning, newUser]);
  useEffect(() => {
    if (back || tour || welcome || newUser || !welcomeBackPending()) return;
    const timer = window.setTimeout(() => setBack(true), 900);
    return () => window.clearTimeout(timer);
  }, [returning, back, tour, welcome, newUser]);
  const closeBack = useCallback(() => {
    markWelcomeBackSeen();
    setBack(false);
  }, []);

  // First visit to a page with a tour: wait for layout to settle, then walk it
  // (a brand-new account sees the welcome card first).
  useEffect(() => {
    const id = tourFor(pathname);
    if (!id || tour || welcome || back || welcomeBackPending() || midTask(window.location.search)) return;
    let seen = false;
    try {
      seen = window.localStorage.getItem(storageKey(id)) === '1';
    } catch {
      seen = true;
    }
    if (seen) return;
    let timer = 0;
    let waited = 0;
    const look = () => {
      if (welcomePending(newUser)) return setWelcome(id);
      const ready = TOURS[id].every((s) => s.maybe || findTarget(s.target));
      if (ready || waited >= PATIENCE) return void begin(id);
      waited += POLL;
      timer = window.setTimeout(look, POLL);
    };
    timer = window.setTimeout(look, 900);
    return () => window.clearTimeout(timer);
  }, [pathname, tour, welcome, back, begin, newUser]);

  // "Show me around again" from settings: drop every flag and restart.
  useEffect(() => {
    const onReplay = () => {
      const id = tourFor(pathname);
      if (id) begin(id);
    };
    window.addEventListener('sosial:tour-replay', onReplay);
    return () => window.removeEventListener('sosial:tour-replay', onReplay);
  }, [pathname, begin]);

  // Navigating somewhere else mid-tour ends it quietly, unseen.
  useEffect(() => {
    if (tour && tourFor(pathname) !== tour) finish(false);
    if (welcome && tourFor(pathname) !== welcome) setWelcome(null);
  }, [pathname, tour, welcome, finish]);

  // Follow the target: scroll it into view, then track it while open.
  useEffect(() => {
    if (!step) return;
    const el = findTarget(step.target);
    if (!el) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Taller than the screen: start at its top instead of its middle.
    const block = el.getBoundingClientRect().height > window.innerHeight - EDGE * 2 ? 'start' : 'center';
    el.scrollIntoView({ block, inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    let raf = 0;
    let last = '';
    const track = () => {
      const next = rectOf(el);
      const key = `${Math.round(next.top)}:${Math.round(next.left)}:${Math.round(next.width)}:${Math.round(next.height)}`;
      if (key !== last) {
        last = key;
        setRect(next);
      }
      raf = window.requestAnimationFrame(track);
    };
    track();
    return () => window.cancelAnimationFrame(raf);
  }, [step]);

  useEffect(() => {
    if (!tour) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(true);
      if (e.key === 'ArrowRight') setIndex((i) => (i + 1 < steps.length ? i + 1 : i));
      if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tour, steps.length, finish]);

  if (back) return <Welcome back onContinue={closeBack} />;
  if (welcome) return <Welcome onContinue={continueFromWelcome} />;
  if (!tour || !step) return null;

  const vw = typeof window === 'undefined' ? 1200 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  const last = index === steps.length - 1;

  // Card placement: right of the target when there is room, otherwise below or
  // above it, always kept inside the viewport.
  let cardTop = EDGE;
  let cardLeft = EDGE;
  if (rect) {
    const rightRoom = vw - (rect.left + rect.width) - EDGE * 2;
    const leftRoom = rect.left - EDGE * 2;
    if (rightRoom >= CARD_W) {
      cardTop = clamp(rect.top - 8, EDGE, vh - CARD_H);
      cardLeft = rect.left + rect.width + EDGE;
    } else if (leftRoom >= CARD_W) {
      cardTop = clamp(rect.top - 8, EDGE, vh - CARD_H);
      cardLeft = rect.left - CARD_W - EDGE;
    } else {
      const below = rect.top + rect.height + EDGE;
      const above = rect.top - CARD_H - EDGE;
      cardLeft = clamp(rect.left, EDGE, vw - CARD_W - EDGE);
      if (below + CARD_H < vh) cardTop = below;
      else if (above >= EDGE) cardTop = above;
      else {
        // Fills the screen (the calendar): sit inside its bottom right corner.
        cardTop = clamp(rect.top + rect.height - CARD_H - EDGE, EDGE, vh - CARD_H - EDGE);
        cardLeft = clamp(rect.left + rect.width - CARD_W - EDGE, EDGE, vw - CARD_W - EDGE);
      }
    }
  } else {
    cardTop = vh / 2 - 100;
    cardLeft = vw / 2 - CARD_W / 2;
  }

  return (
    <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label={t(`${step.target}.t`)}>
      {/* Blocks the page underneath: the walkthrough is the only thing to do. */}
      <div className="absolute inset-0" onClick={() => void 0} aria-hidden="true" />
      {rect ? (
        <div
          className="pointer-events-none absolute rounded-2xl ring-2 ring-accent transition-[top,left,width,height] duration-200 ease-out"
          style={{
            top: rect.top - RING_PAD,
            left: rect.left - RING_PAD,
            width: rect.width + RING_PAD * 2,
            height: rect.height + RING_PAD * 2,
            boxShadow: '0 0 0 9999px rgba(11,18,32,0.55)',
          }}
          aria-hidden="true"
        />
      ) : (
        <div className="absolute inset-0 bg-[#0b1220]/55" aria-hidden="true" />
      )}
      <div
        className="absolute w-[312px] rounded-2xl border border-line bg-card p-4 shadow-[0_24px_60px_-16px_rgba(25,21,18,0.55)]"
        style={{ top: cardTop, left: cardLeft }}
        aria-live="polite"
      >
        <p className="eyebrow mb-1.5">
          {t('of').replace('{n}', String(index + 1)).replace('{total}', String(steps.length))}
        </p>
        <p className="text-[15px] font-extrabold leading-snug">{t(`${step.target}.t`)}</p>
        <p className="mt-1.5 text-[13px] leading-relaxed text-soft">{t(`${step.target}.b`)}</p>
        <div className="mt-3.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => finish(true)}
            className="rounded-full px-2 py-1.5 text-[13px] font-semibold text-muted transition hover:text-ink"
          >
            {t('skip')}
          </button>
          <span className="flex-1" />
          {index > 0 ? (
            <button
              type="button"
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
              className="rounded-full border border-line px-2.5 py-1.5 text-[13px] font-semibold text-soft transition hover:bg-bone"
            >
              {t('back')}
            </button>
          ) : null}
          <button
            type="button"
            autoFocus
            onClick={() => (last ? finish(true) : setIndex((i) => i + 1))}
            className="rounded-full bg-accent px-3 py-1.5 text-[13px] font-bold text-[#0b1220] transition hover:bg-accent-bright"
          >
            {last ? t('done') : t('next')}
          </button>
        </div>
        <div className="mt-3 flex items-center gap-1" aria-hidden="true">
          {steps.map((s, i) => (
            <span
              key={s.target}
              className={`h-1 rounded-full transition-all ${i === index ? 'w-4 bg-accent' : 'w-1 bg-ink/25'}`}
            />
          ))}
        </div>
      </div>
    </div>
  );
}