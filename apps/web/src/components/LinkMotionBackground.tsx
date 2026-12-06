'use client';

import { useEffect, useRef } from 'react';
import { bgCss, waveTile, type BgKind } from '@/lib/linkPage';
import { lowPower, watchTilt } from '@/components/linkTilt';

/**
 * A pattern, gradient or picture background with a little depth: the layer
 * shifts with the phone's tilt (the mouse on desktop), so the page feels
 * less flat. The living wallpapers (liquid, sand and the metals) have their
 * own engines; this is the cheap tilt layer for everything else.
 *
 * Deliberately plain: a transform on two layers and one looping wave, moved
 * by a single requestAnimationFrame. No animation library on the critical
 * path, which keeps the public page's JS small. Reduced motion and low-power
 * phones keep the still frame.
 */
export default function LinkMotionBackground({
  kind,
  color,
  color2,
  image,
  compact = false,
  speed = 1,
  blur = 0,
  className = '',
}: {
  kind: BgKind;
  color: string;
  color2: string;
  /** Signed URL of the picture when kind is 'image'. */
  image?: string;
  /** Inside the editor's phone frame: fill the frame, follow the mouse over it. */
  compact?: boolean;
  /** The page's animation speed (2 = twice as fast). */
  speed?: number;
  /** Blur of a picture background, px (lib/linkBackground). */
  blur?: number;
  /** Extra classes (lp-bg-mobile: hidden where a desktop background takes over). */
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (!matchMedia('(prefers-reduced-motion: no-preference)').matches || lowPower()) return;

    const layers = [...el.querySelectorAll<HTMLElement>('[data-depth]')].map((layer) => ({
      el: layer,
      depth: Number(layer.dataset.depth) || 0,
      x: 0,
      y: 0,
      tx: 0,
      ty: 0,
    }));
    const waves = [...el.querySelectorAll<HTMLElement>('[data-wave]')];
    const rate = Math.max(0.25, speed);

    let raf = 0;
    let last = performance.now();
    let wave = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const ease = 1 - Math.exp(-dt * 5.5 * rate);
      for (const l of layers) {
        l.x += (l.tx - l.x) * ease;
        l.y += (l.ty - l.y) * ease;
        l.el.style.transform = `translate3d(${l.x.toFixed(2)}px, ${l.y.toFixed(2)}px, 0)`;
      }
      if (waves.length) {
        wave = (wave + dt * 22 * rate) % 400;
        for (const w of waves) w.style.transform = `translate3d(${-wave.toFixed(2)}px, 0, 0)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const area: HTMLElement | Window = compact ? el.parentElement ?? el : window;
    const stopTilt = watchTilt((nx, ny) => {
      for (const l of layers) {
        l.tx = nx * l.depth;
        l.ty = ny * l.depth;
      }
    }, { compact, area });

    return () => {
      cancelAnimationFrame(raf);
      stopTilt();
    };
  }, [kind, compact, speed, image, blur, color, color2]);

  return (
    <div
      ref={root}
      aria-hidden="true"
      className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
      style={{ background: color }}
    >
      {kind === 'waves' ? (
        <div data-depth="26" className="absolute -inset-10 will-change-transform" style={{ background: color }}>
          <div
            data-wave=""
            aria-hidden="true"
            className="absolute bottom-0 h-[45%] will-change-transform"
            style={{
              left: -500,
              right: -500,
              backgroundImage: waveTile(color2),
              backgroundRepeat: 'repeat-x',
              backgroundSize: '400px 100%',
            }}
          />
        </div>
      ) : (
        // A little larger than the page so a tilt never shows its edge.
        <div
          data-depth="26"
          className="absolute -inset-10 will-change-transform"
          style={{ background: image ? `url("${image.replace(/"/g, '%22')}") center / cover no-repeat, ${color}` : bgCss(kind, color, color2), ...(blur ? { filter: `blur(${blur}px)` } : {}) }}
        />
      )}
    </div>
  );
}
