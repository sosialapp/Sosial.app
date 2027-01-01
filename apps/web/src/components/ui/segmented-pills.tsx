'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type SegmentedPillOption<T extends string | number> = {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
  /** Overrides the default onChange for this option (e.g. seed a default time). */
  onSelect?: () => void;
};

type ThumbRect = { left: number; top: number; width: number; height: number; ready: boolean };

/**
 * One look for every pill switch in the app (light and dark): a soft
 * surface track with a raised card-coloured thumb that slides under the
 * active pill. Colours live on `.seg-track` / `.seg-thumb` in globals.css so
 * the dark theme can lift the thumb above the track. The old ink / accent /
 * paper variants all resolve to it; the prop stays so callers need no edits.
 */
const LOOK = { thumb: 'seg-thumb', active: 'text-ink', idle: 'text-muted hover:text-ink' } as const;
const VARIANTS = { ink: LOOK, accent: LOOK, paper: LOOK } as const;

const SIZES = {
  sm: 'px-3 py-1 text-[11px]',
  md: 'px-3.5 py-1.5 text-xs',
  lg: 'px-5 py-2 text-sm',
} as const;

export type SegmentedPillsProps<T extends string | number> = {
  options: SegmentedPillOption<T>[];
  value: T;
  onChange?: (value: T) => void;
  ariaLabel: string;
  /** tablist = real tabs, group = toggle buttons. Defaults to group. */
  role?: 'tablist' | 'group';
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
  className?: string;
  trackClassName?: string;
  buttonClassName?: string;
  /** Spot a page walkthrough can point at (components/tour). */
  tour?: string;
};

/**
 * Segmented pill switch with a sliding active thumb. One component backs
 * every mutually-exclusive pill group (Post now/Schedule, billing interval,
 * calendar views, Community tabs, filters, AI card options, …) so switching
 * looks and animates the same everywhere: the thumb glides to the pressed
 * pill on a transform (compositor), resizing only when the pills differ in
 * width.
 */
export default function SegmentedPills<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  role = 'group',
  variant = 'ink',
  size = 'md',
  className,
  trackClassName,
  buttonClassName,
  tour,
}: SegmentedPillsProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const [thumb, setThumb] = useState<ThumbRect>({ left: 0, top: 0, width: 0, height: 0, ready: false });
  // The thumb's first placement must not animate: it would slide in from the
  // left edge on every mount (e.g. landing on /community/automations made it
  // glide over from Comments). Transitions switch on a frame after it is placed.
  const [animate, setAnimate] = useState(false);
  const v = VARIANTS[variant];

  useEffect(() => {
    if (!thumb.ready || animate) return;
    const id = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(id);
  }, [thumb.ready, animate]);

  useEffect(() => {
    const measure = () => {
      const track = trackRef.current;
      const btn = btnRefs.current.get(String(value));
      if (!track || !btn) {
        setThumb((t) => (t.ready ? { ...t, ready: false } : t));
        return;
      }
      setThumb({
        left: btn.offsetLeft,
        top: btn.offsetTop,
        width: btn.offsetWidth,
        height: btn.offsetHeight,
        ready: true,
      });
    };
    measure();
    const track = trackRef.current;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (track && ro) ro.observe(track);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [value, options]);

  return (
    <div
      ref={trackRef}
      data-tour={tour}
      role={role}
      aria-label={ariaLabel}
      className={cn(
        'seg-track relative flex max-w-full items-stretch gap-0.5 overflow-x-auto no-scrollbar rounded-full p-0.5',
        trackClassName,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute top-0 left-0 rounded-full',
          animate &&
            'transition-[transform,width,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          v.thumb,
          thumb.ready ? 'opacity-100' : 'opacity-0',
        )}
        style={{ transform: `translate3d(${thumb.left}px, ${thumb.top}px, 0)`, width: thumb.width, height: thumb.height }}
      />
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              btnRefs.current.set(String(o.value), el);
            }}
            type="button"
            title={o.title}
            disabled={o.disabled}
            onClick={() => (o.onSelect ? o.onSelect() : onChange?.(o.value))}
            {...(role === 'tablist'
              ? { role: 'tab', 'aria-selected': active }
              : { 'aria-pressed': active })}
            className={cn(
              'relative z-10 flex shrink-0 items-center justify-center gap-1.5 rounded-full font-bold whitespace-nowrap transition-colors duration-200 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50',
              SIZES[size],
              active ? v.active : v.idle,
              buttonClassName,
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
