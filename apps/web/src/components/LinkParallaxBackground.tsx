'use client';

import { useEffect, useRef } from 'react';
import { lowPower, watchTilt } from '@/components/linkTilt';
import { PARALLAX_SCENES, type ParallaxScene } from '@/lib/linkParallax';

/**
 * A pixel parallax landscape from public/link-bg: five tiled layers, far to
 * near, sitting on the bottom 62% of the page with the sky extended above.
 * Each layer scrolls sideways forever (the artwork tiles horizontally), and
 * leans with the phone (the mouse in the editor). With motion off it is a
 * clean still picture. No canvas: tiny PNGs and five background positions,
 * so it stays cheap on a phone.
 */
export default function LinkParallaxBackground({
  scene,
  compact = false,
  speed = 1,
  motion = true,
  className = '',
}: {
  scene: ParallaxScene;
  /** Inside the editor's phone frame: fill the frame. */
  compact?: boolean;
  /** The page's animation speed (2 = twice as fast). */
  speed?: number;
  /** The page's "move with the phone" choice. */
  motion?: boolean;
  /** Extra classes (lp-bg-mobile: hidden where a desktop background takes over). */
  className?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const layers = useRef<(HTMLDivElement | null)[]>([]);
  const meta = PARALLAX_SCENES[scene];
  // Read by the running loop, so changing speed doesn't restart the scroll.
  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    if (!motion) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || lowPower()) return;
    const el = wrap.current;
    if (!el) return;
    let raf = 0;
    let last = 0;
    let t = 0;
    let x = 0;
    let target = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      if (now - last < 1000 / 60 - 2) return;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      t += dt * Math.max(0.2, speedRef.current);
      x += (target - x) * Math.min(1, dt * 5);
      for (let i = 0; i < meta.factors.length; i += 1) {
        const layer = layers.current[i];
        const f = meta.factors[i];
        if (!layer || !f) continue;
        // One image tile is 320x180 scaled to the layer's height. Moving the
        // background by exactly one tile is invisible, so this loops forever.
        const tile = layer.clientHeight * (320 / 180);
        if (!tile) continue;
        const base = meta.focus * (tile - layer.clientWidth);
        const offset = base - t * 14 * f - x * 30 * f;
        layer.style.backgroundPositionX = `${(((offset % tile) + tile) % tile).toFixed(2)}px`;
      }
    };
    raf = requestAnimationFrame(tick);
    const area: HTMLElement | Window = compact ? el.parentElement ?? el : window;
    const stopTilt = watchTilt((nx) => {
      target = nx;
    }, { compact, area });

    return () => {
      cancelAnimationFrame(raf);
      stopTilt();
      for (const layer of layers.current) if (layer) layer.style.backgroundPositionX = '';
    };
  }, [scene, compact, motion, meta.factors]);

  return (
    <div
      ref={wrap}
      aria-hidden="true"
      className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
      style={{ background: `linear-gradient(180deg, ${meta.top} 0%, ${meta.edge} 38%, ${meta.edge} 100%)` }}
    >
      {meta.factors.map((factor, i) => (
        <div
          key={i}
          ref={(node) => {
            layers.current[i] = node;
          }}
          className="absolute bottom-0"
          style={{
            left: '-30%',
            width: '160%',
            height: '62%',
            backgroundImage: `url("/link-bg/${meta.folder}/${i}.png")`,
            backgroundRepeat: 'repeat-x',
            backgroundSize: 'auto 100%',
            backgroundPosition: `${meta.focus * 100}% 100%`,
            imageRendering: 'pixelated',
          }}
        />
      ))}
    </div>
  );
}
