'use client';

import { useRef, type CSSProperties, type PointerEvent } from 'react';
import { Maximize2 } from 'lucide-react';
import { STICKER_RANGE, type Sticker } from '@/lib/linkStickers';

/**
 * A page's stickers (lib/linkStickers). On the public page they're still
 * decorations; in the editor (`onMove`) each can be dragged where it looks
 * best, selected, then resized and rotated with the corner handle or the
 * panel's sliders. Positions are read off the page's own box, so dragging
 * works the same inside the scaled-down phone preview.
 */
export default function LinkStickers({
  stickers,
  onMove,
  selected = null,
  onSelect,
}: {
  stickers: Sticker[];
  onMove?: (index: number, s: Sticker) => void;
  selected?: number | null;
  onSelect?: (index: number | null) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ i: number; el: HTMLElement; next: Sticker } | null>(null);
  const stretch = useRef<{
    i: number; el: HTMLElement; startS: number; startR: number;
    cx: number; cy: number; a0: number; d0: number; next: Sticker;
  } | null>(null);
  if (!stickers.length) return null;

  const clamp = (v: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, v)));

  const at = (e: PointerEvent, s: Sticker): Sticker => {
    const box = layer.current!;
    const r = box.getBoundingClientRect();
    // getBoundingClientRect is in screen pixels (after the preview's scale); offsetHeight is the page's own.
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * box.offsetHeight;
    return {
      ...s,
      x: clamp(x, STICKER_RANGE.x.min, STICKER_RANGE.x.max),
      y: clamp(y, STICKER_RANGE.y.min, STICKER_RANGE.y.max),
    };
  };

  const startStretch = (e: PointerEvent<HTMLSpanElement>, i: number, s: Sticker) => {
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    const el = handle.closest('.lp-sticker') as HTMLElement | null;
    if (!el) return;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* a synthetic pointer: the gesture still follows it */
    }
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    stretch.current = {
      i, el, startS: s.s, startR: s.r, cx, cy,
      a0: Math.atan2(e.clientY - cy, e.clientX - cx),
      d0: Math.max(1, Math.hypot(e.clientX - cx, e.clientY - cy)),
      next: s,
    };
    onSelect?.(i);
  };

  const moveStretch = (e: PointerEvent<HTMLSpanElement>, i: number) => {
    const d = stretch.current;
    if (!d || d.i !== i) return;
    const dist = Math.hypot(e.clientX - d.cx, e.clientY - d.cy);
    const angle = Math.atan2(e.clientY - d.cy, e.clientX - d.cx);
    const size = clamp(d.startS * (dist / d.d0), STICKER_RANGE.s.min, STICKER_RANGE.s.max);
    const rot = clamp(d.startR + ((angle - d.a0) * 180) / Math.PI, STICKER_RANGE.r.min, STICKER_RANGE.r.max);
    d.next = { ...d.next, s: size, r: rot };
    const img = d.el.querySelector('img');
    if (img) {
      img.style.width = `${size}px`;
      img.style.height = `${size}px`;
    } else {
      d.el.style.fontSize = `${size}px`;
    }
    d.el.style.setProperty('--r', `${rot}deg`);
  };

  const endStretch = (i: number) => {
    const d = stretch.current;
    stretch.current = null;
    if (d && d.i === i && (d.next.s !== d.startS || d.next.r !== d.startR)) onMove?.(i, d.next);
  };

  return (
    <div ref={layer} className="lp-stickers" aria-hidden="true">
      {stickers.map((s, i) => (
        <span
          key={`${i}-${s.e ?? s.g}`}
          className="lp-sticker"
          {...(onMove ? { 'data-drag': '', title: 'Drag to move' } : {})}
          {...(selected === i ? { 'data-selected': '' } : {})}
          style={{ left: `${s.x}%`, top: s.y, ...(s.e ? { fontSize: s.s } : {}), '--r': `${s.r}deg` } as CSSProperties}
          onPointerDown={
            onMove
              ? (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onSelect?.(i);
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    /* a synthetic pointer: dragging still follows it */
                  }
                  drag.current = { i, el: e.currentTarget, next: s };
                }
              : undefined
          }
          onPointerMove={
            onMove
              ? (e) => {
                  const d = drag.current;
                  if (!d || d.i !== i) return;
                  d.next = at(e, s);
                  // Move it directly while dragging; the page re-renders once, on drop.
                  d.el.style.left = `${d.next.x}%`;
                  d.el.style.top = `${d.next.y}px`;
                }
              : undefined
          }
          onPointerUp={
            onMove
              ? () => {
                  const d = drag.current;
                  drag.current = null;
                  if (d && d.i === i && (d.next.x !== s.x || d.next.y !== s.y)) onMove(i, d.next);
                }
              : undefined
          }
          onClick={onMove ? (e) => e.stopPropagation() : undefined}
        >
          {s.g ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={s.g}
              alt=""
              width={s.s}
              height={s.s}
              draggable={false}
              style={{ width: s.s, height: s.s, objectFit: 'contain', display: 'block' }}
            />
          ) : (
            s.e
          )}
          {onMove && selected === i ? (
            <span
              role="button"
              aria-label="Resize and rotate"
              title="Drag to resize and rotate"
              className="lp-sticker-handle"
              style={{ transform: 'rotate(calc(-1 * var(--r, 0deg)))' }}
              onPointerDown={(e) => startStretch(e, i, s)}
              onPointerMove={(e) => moveStretch(e, i)}
              onPointerUp={() => endStretch(i)}
              onPointerCancel={() => endStretch(i)}
              onClick={(e) => e.stopPropagation()}
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
            </span>
          ) : null}
        </span>
      ))}
    </div>
  );
}
