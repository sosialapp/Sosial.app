'use client';

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import SafeImg from '@/components/SafeImg';
import StatusIcon from '@/components/StatusIcon';
import { ChannelAvatarStack } from '@/components/ChannelAvatar';
import { Plus } from '@/components/icons';
import {
  HOURS,
  byHour,
  composeHref,
  createAtFor,
  hourLabel,
  hourProgress,
  isoAt,
  quarterAt,
  slotPast,
} from '@/lib/calendarSlots';
import { formatTime } from '@/lib/format';
import { fill } from '@/lib/i18n/locales';
import { useMessages } from '@/lib/i18n/client';
import type { PostWithTargets } from '@/lib/types';

/**
 * The calendar's week and day views: a sheet of hour rows, one column per
 * day. Posts sit in the hour they go out as small status-tinted tickets.
 *
 *  - An empty hour that is still ahead shows "+ 3 PM" on hover; it opens the
 *    composer with that time already picked.
 *  - Tickets drag to any hour still ahead. The drop lands on the quarter hour
 *    under the pointer, and a tag shows the exact time before you let go.
 *  - Resting on a ticket brings up a preview of the whole post.
 *  - A now line runs across the current hour, solid in today's column.
 *
 * Built here (no calendar library) so slots, drops and previews all follow
 * the app's own tokens and behave the same in every browser.
 */

type Account = { provider: string; avatar?: string; name?: string };

export type SlotBoardProps = {
  mode: 'day' | 'week';
  days: Date[];
  dayKeyOf: (d: Date) => string;
  todayKey: string;
  byDay: Map<string, PostWithTargets[]>;
  locale: string;
  media: Record<string, { kind: string; signed_url?: string | null; thumb_url?: string | null }[]>;
  accountsOf: (p: PostWithTargets) => Account[];
  partCount: (p: PostWithTargets) => number;
  snippet: (p: PostWithTargets) => string;
  thumbOf: (p: PostWithTargets, size: 'xs' | 'md') => string;
  selectedId: string | null;
  onOpen: (p: PostWithTargets) => void;
  onMove: (id: string, iso: string) => void;
  onPickDay?: (d: Date) => void;
};

const canMove = (p: PostWithTargets) => p.status !== 'sent' && p.status !== 'partial';
const stOf = (status: string) =>
  status === 'sent' ? 'sent' : status === 'failed' ? 'failed' : status === 'draft' || status === 'approval' ? status : 'queued';

export default function SlotBoard(props: SlotBoardProps) {
  const { mode, days, dayKeyOf, todayKey, byDay, locale, onMove, onOpen, onPickDay } = props;
  const t = useMessages();
  const wide = mode === 'day';
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const keys = useMemo(() => days.map(dayKeyOf), [days, dayKeyOf]);
  const hourMaps = useMemo(
    () => keys.map((k) => byHour(byDay.get(k) ?? [], (p) => p.scheduled_at)),
    [keys, byDay],
  );
  const showsToday = keys.includes(todayKey);
  const nowHour = now.getHours();
  const progress = hourProgress(now);

  /* ------------------------------ scroll to now ----------------------------- */
  // On open and on every period change: today → just above the current hour,
  // otherwise just above the first post, else the start of the working day.
  const scrollKey = keys.join(',');
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let target = 8;
    if (showsToday) target = Math.max(0, nowHour - 1);
    else {
      const first = hourMaps.flatMap((m) => [...m.keys()]).sort((a, b) => a - b)[0];
      if (first !== undefined) target = Math.max(0, first - 1);
    }
    const row = el.querySelector<HTMLElement>(`[data-hour="${target}"]`);
    const head = el.querySelector<HTMLElement>('[data-slot-head]');
    if (row) el.scrollTop = row.offsetTop - (head?.offsetHeight ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);

  /* --------------------------------- dragging -------------------------------- */
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ cell: string; minute: number } | null>(null);
  const endDrag = () => {
    setDragId(null);
    setOver(null);
  };

  const cellDragOver = (e: DragEvent<HTMLDivElement>, cell: string, past: boolean) => {
    if (past || !e.dataTransfer.types.includes('text/sosial-post')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = e.currentTarget.getBoundingClientRect();
    const minute = quarterAt(e.clientY - r.top, r.height);
    if (over?.cell !== cell || over.minute !== minute) setOver({ cell, minute });
  };

  /* ------------------------------- hover preview ----------------------------- */
  const [peek, setPeek] = useState<{ p: PostWithTargets; rect: DOMRect } | null>(null);
  const peekTimer = useRef<number | null>(null);
  const clearPeek = () => {
    if (peekTimer.current) window.clearTimeout(peekTimer.current);
    peekTimer.current = null;
    setPeek(null);
  };
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.addEventListener('scroll', clearPeek, { passive: true });
    return () => el.removeEventListener('scroll', clearPeek);
  }, []);
  const finePointer = useRef(false);
  useEffect(() => {
    finePointer.current = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  }, []);

  /* --------------------------------- columns -------------------------------- */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const limit = wide ? 8 : 3;
  // Columns always share the available width: a fixed minimum used to push
  // the week grid wider than the sheet on tablets, cutting off the last days.
  const cols = `3.75rem repeat(${days.length}, minmax(0, 1fr))`;
  const gridMin = undefined;
  const zone = useMemo(() => {
    try {
      return (
        new Intl.DateTimeFormat(locale, { timeZoneName: 'short' })
          .formatToParts(now)
          .find((p) => p.type === 'timeZoneName')?.value ?? ''
      );
    } catch {
      return '';
    }
  }, [locale, now]);

  const ticket = (p: PostWithTargets) => {
    const movable = canMove(p);
    const accounts = props.accountsOf(p);
    const thumb = wide ? props.thumbOf(p, 'xs') : '';
    const n = props.partCount(p);
    return (
      <div
        key={p.id}
        role="button"
        tabIndex={0}
        draggable={movable}
        data-st={stOf(p.status)}
        aria-label={`${formatTime(p.scheduled_at)} · ${props.snippet(p)}`}
        onDragStart={(e) => {
          clearPeek();
          e.dataTransfer.setData('text/sosial-post', p.id);
          e.dataTransfer.effectAllowed = 'move';
          // Let the browser take its drag image before the source dims.
          window.requestAnimationFrame(() => setDragId(p.id));
        }}
        onDragEnd={endDrag}
        onClick={() => {
          clearPeek();
          onOpen(p);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(p);
          }
        }}
        onMouseEnter={(e) => {
          if (!finePointer.current || dragId) return;
          const target = e.currentTarget;
          if (peekTimer.current) window.clearTimeout(peekTimer.current);
          peekTimer.current = window.setTimeout(() => setPeek({ p, rect: target.getBoundingClientRect() }), 380);
        }}
        onMouseLeave={clearPeek}
        className={`sx-pill cal-ticket group/ticket relative flex w-full min-w-0 gap-2 rounded-[10px] border text-left outline-none focus-visible:ring-2 focus-visible:ring-ink ${
          wide ? 'items-center px-2.5 py-2' : 'flex-col px-1.5 pt-1 pb-1.5'
        } ${movable ? 'cursor-grab active:cursor-grabbing' : ''} ${dragId === p.id ? 'opacity-35' : ''} ${
          props.selectedId === p.id ? 'ring-2 ring-ink/70' : ''
        }`}
      >
        {wide ? (
          <>
            <span className="sx-pill-sub w-16 shrink-0 text-xs font-bold tabular-nums">{formatTime(p.scheduled_at)}</span>
            <ChannelAvatarStack accounts={accounts} size={22} max={4} ring="card" />
            <span className="min-w-0 flex-1">
              <span className="sx-pill-text line-clamp-2 text-[13px] leading-snug font-semibold">{props.snippet(p)}</span>
              {n > 1 ? (
                <span className="sx-pill-sub mt-0.5 block text-[11px]">{fill(t('sxThreadN'), { n })}</span>
              ) : null}
            </span>
            {thumb ? (
              <SafeImg src={thumb} alt="" loading="lazy" draggable={false} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
            ) : null}
            <StatusIcon status={p.status} className="h-4 w-4 shrink-0" />
          </>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1">
              <ChannelAvatarStack accounts={accounts} size={15} max={3} ring="card" />
              <span className="sx-pill-sub truncate text-[10px] font-bold tabular-nums lg:text-[10.5px]">{formatTime(p.scheduled_at)}</span>
              <StatusIcon status={p.status} className={`ml-auto h-3 w-3 shrink-0 ${p.status === 'queued' || p.status === 'sent' ? 'lg:hidden' : 'lg:h-3.5 lg:w-3.5'}`} />
            </span>
            <span className="sx-pill-text line-clamp-2 text-[11.5px] leading-snug font-semibold break-words">
              {n > 1 ? `${fill(t('sxThreadN'), { n })} · ` : ''}
              {props.snippet(p)}
            </span>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="cal-sheet cal-lines overflow-hidden rounded-[22px] border border-line bg-card lg:rounded-[var(--radius-card)]">
      <div
        ref={scroller}
        className="relative max-h-[calc(100dvh-14.5rem)] lg:max-h-[calc(100dvh-8.5rem)] min-h-[460px] overflow-auto overscroll-contain [scrollbar-width:thin]"
      >
        <div className="grid" style={{ gridTemplateColumns: cols, minWidth: gridMin }}>
          {/* Day heads, pinned while the hours scroll under them. */}
          <div
            data-slot-head
            className="sticky top-0 left-0 z-30 flex items-end justify-end border-b border-line bg-card px-2 pb-2 text-[10px] font-medium text-faint tabular-nums"
          >
            {zone}
          </div>
          {days.map((d, i) => {
            const k = keys[i];
            const isT = k === todayKey;
            const count = (byDay.get(k) ?? []).length;
            const gone = k < todayKey;
            const inner = (
              <>
                <span className={`text-[10px] font-bold tracking-[0.14em] uppercase lg:text-xs lg:font-normal lg:tracking-normal lg:normal-case ${isT ? 'text-ink' : 'text-faint lg:text-muted'}`}>
                  {d.toLocaleDateString(locale, { weekday: wide ? 'long' : 'short' })}
                </span>
                <span className="flex items-center gap-1.5">
                  <span
                    className={`grid h-8 min-w-8 place-items-center rounded-[10px] px-1.5 font-display text-lg leading-none font-extrabold tabular-nums ${
                      isT ? 'bg-bolt text-on-accent' : gone ? 'text-faint' : 'text-ink'
                    }`}
                  >
                    {d.getDate()}
                  </span>
                  {count ? (
                    <span className="rounded-full bg-surface px-1.5 py-0.5 text-[10px] font-bold text-soft tabular-nums lg:hidden">{count}</span>
                  ) : null}
                </span>
              </>
            );
            return onPickDay && !wide ? (
              <button
                key={k}
                type="button"
                onClick={() => onPickDay(d)}
                className="sticky top-0 z-20 flex flex-col items-start gap-1 border-b border-l border-line border-l-line-soft bg-card px-2.5 pt-2.5 pb-2 text-left transition hover:bg-surface"
              >
                {inner}
              </button>
            ) : (
              <div key={k} className="sticky top-0 z-20 flex flex-col items-start gap-1 border-b border-l border-line border-l-line-soft bg-card px-3 pt-2.5 pb-2">
                {inner}
              </div>
            );
          })}
          {HOURS.map((h) => {
            const nowRow = showsToday && h === nowHour;
            return (
              <Fragment key={h}>
                <div data-hour={h} className="sticky left-0 z-10 border-b border-line-soft bg-card pr-2 text-right">
                  <span
                    className={`relative -top-[0.55em] inline-block bg-card pl-1 text-[10.5px] font-semibold tabular-nums ${
                      h === 0 || (nowRow && progress < 0.22) || (showsToday && h === nowHour + 1 && progress > 0.82)
                        ? 'invisible'
                        : nowRow
                          ? 'text-ink'
                          : 'text-faint'
                    }`}
                  >
                    {hourLabel(h, locale)}
                  </span>
                  {nowRow ? (
                    <span
                      className="absolute right-0 z-10 -translate-y-1/2 rounded-l-full bg-ink px-1.5 py-px text-[9.5px] font-bold text-bone tabular-nums"
                      style={{ top: `${hourProgress(now) * 100}%` }}
                    >
                      {now.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}
                    </span>
                  ) : null}
                </div>
                {keys.map((k, ci) => {
                  const cell = `${k}:${h}`;
                  const past = slotPast(k, h, now.getTime());
                  const items = hourMaps[ci].get(h) ?? [];
                  const open = expanded.has(cell);
                  const shown = open ? items : items.slice(0, limit);
                  const hidden = items.length - shown.length;
                  const createAt = past ? null : createAtFor(k, h, now.getTime());
                  const dropping = over?.cell === cell;
                  const isTodayCol = k === todayKey;
                  return (
                    <div
                      key={cell}
                      onDragOver={(e) => cellDragOver(e, cell, past)}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && over?.cell === cell) setOver(null);
                      }}
                      onDrop={(e) => {
                        if (past) return;
                        e.preventDefault();
                        const id = e.dataTransfer.getData('text/sosial-post');
                        const minute = over?.cell === cell ? over.minute : 0;
                        endDrag();
                        if (id) onMove(id, isoAt(k, h, minute));
                      }}
                      title={past && !items.length ? t('calPastSlot') : undefined}
                      className={`group/slot relative flex min-w-0 flex-col gap-1 border-b border-l border-line-soft p-1 ${
                        wide ? 'min-h-[68px] p-1.5' : 'min-h-[60px]'
                      } ${past ? 'cal-slot-past lg:!bg-transparent' : isTodayCol ? 'bg-accent-soft/25 lg:bg-transparent' : ''} ${
                        dropping ? 'cal-slot-drop' : ''
                      }`}
                    >
                      {nowRow ? (
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute inset-x-0 z-[5] ${isTodayCol ? 'h-[2px] bg-ink' : 'h-px bg-ink/25'}`}
                          style={{ top: `${hourProgress(now) * 100}%` }}
                        >
                          {isTodayCol ? <span className="absolute -top-[3px] -left-[4px] h-2 w-2 rounded-full bg-ink" /> : null}
                        </span>
                      ) : null}
                      {shown.map((p) => ticket(p))}
                      {hidden > 0 || (open && items.length > limit) ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(cell)) next.delete(cell);
                              else next.add(cell);
                              return next;
                            })
                          }
                          className="self-start rounded-full px-1.5 py-0.5 text-[10.5px] font-bold text-muted transition hover:bg-surface hover:text-ink"
                        >
                          {open ? t('calShowLess') : fill(t('calMoreN'), { n: hidden })}
                        </button>
                      ) : null}
                      {createAt && !dragId ? (
                        items.length === 0 ? (
                          <Link
                            href={composeHref(createAt)}
                            aria-label={fill(t('calAddAt'), { time: hourLabel(h, locale) })}
                            className="cal-slot-add absolute inset-1 flex items-center justify-center gap-1 rounded-[10px] text-[11px] font-bold text-ink opacity-0 transition focus-visible:opacity-100 group-hover/slot:opacity-100"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            {formatTime(createAt)}
                          </Link>
                        ) : (
                          <Link
                            href={composeHref(createAt)}
                            aria-label={fill(t('calAddAt'), { time: hourLabel(h, locale) })}
                            className="mt-auto flex h-6 items-center justify-center gap-1 rounded-full border border-dashed border-line text-[10.5px] font-bold text-muted opacity-0 transition hover:border-ink/40 hover:text-ink focus-visible:opacity-100 group-hover/slot:opacity-100"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                          </Link>
                        )
                      ) : null}
                      {dropping ? (
                        <span
                          className="pointer-events-none absolute right-1 left-1 z-10 flex -translate-y-1/2 items-center gap-1"
                          style={{ top: `${(over.minute / 60) * 100 + 12.5}%` }}
                        >
                          <span className="h-[2px] flex-1 rounded-full bg-bolt-deep" />
                          <span className="rounded-full bg-ink px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap text-bone shadow-md tabular-nums">
                            {formatTime(isoAt(k, h, over.minute))}
                          </span>
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </Fragment>
            );
          })}
        </div>
      </div>
      {peek ? <Peek {...props} {...peek} /> : null}
    </div>
  );
}

/** Floating preview of a post, beside the ticket the pointer rests on. */
function Peek({
  p,
  rect,
  accountsOf,
  partCount,
  thumbOf,
  locale,
}: { p: PostWithTargets; rect: DOMRect } & SlotBoardProps) {
  const t = useMessages();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 10;
    const right = rect.right + gap + w <= window.innerWidth - 8;
    const left = right ? rect.right + gap : Math.max(8, rect.left - gap - w);
    const top = Math.min(Math.max(8, rect.top - 6), window.innerHeight - h - 8);
    setPos({ left, top });
  }, [rect]);
  const accounts = accountsOf(p);
  const img = thumbOf(p, 'md');
  const text = (p.body || p.title || '').trim();
  const n = partCount(p);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="cal-peek pointer-events-none fixed z-[90] w-[280px] rounded-2xl border border-line bg-card p-3 shadow-[0_18px_40px_-18px_rgba(28,26,20,0.45)]"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      <div className="flex items-center gap-2">
        <ChannelAvatarStack accounts={accounts} size={24} max={5} ring="card" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-bold text-ink">
            {accounts[0]?.name ?? ''}
            {accounts.length > 1 ? ` +${accounts.length - 1}` : ''}
          </span>
          <span className="block text-[11px] text-muted tabular-nums">
            {p.scheduled_at
              ? new Date(p.scheduled_at).toLocaleString(locale, {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  hour: 'numeric',
                  minute: '2-digit',
                })
              : ''}
          </span>
        </span>
        <StatusIcon status={p.status} className="h-4 w-4" />
      </div>
      {p.title && p.body && p.title.trim() !== p.body.trim() ? (
        <p className="mt-2 text-[13px] leading-snug font-extrabold text-ink">{p.title}</p>
      ) : null}
      <p className="mt-1.5 line-clamp-6 text-[12.5px] leading-relaxed whitespace-pre-wrap text-soft">
        {text || t('noTextMedia')}
      </p>
      {img ? <SafeImg src={img} alt="" className="mt-2 max-h-36 w-full rounded-xl bg-surface object-cover" /> : null}
      <p className="mt-2 border-t border-line-soft pt-2 text-[10.5px] font-medium text-faint">
        {n > 1 ? `${fill(t('sxThreadN'), { n })} · ` : ''}
        {canMove(p) ? t('calPeekHint') : t('calPeekHintSent')}
      </p>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}
