'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A sliding banner's frame (linkBlocks/views SlidesView draws the slides).
 * Swiping is the browser's own scroll snapping; this adds the dots, arrows
 * for a mouse, and moving on every `every` ms (0 = only when swiped). The
 * timer waits while it's pointed at, focused, off screen or in a hidden tab,
 * stops for good once the visitor moves it themselves, and never runs with
 * reduced motion.
 */
export default function LinkSlides({ count, every, children }: { count: number; every: number; children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLUListElement>(null);
  const [at, setAt] = useState(0);
  const [touched, setTouched] = useState(false);
  const many = count > 1;

  const current = () => {
    const el = track.current;
    return el && el.clientWidth ? Math.round(el.scrollLeft / el.clientWidth) : 0;
  };
  const go = useCallback((i: number) => {
    const el = track.current;
    if (!el) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Scrolls only the track, so the page never jumps to the banner.
    el.scrollTo({ left: i * el.clientWidth, behavior: calm ? 'auto' : 'smooth' });
  }, []);

  useEffect(() => {
    const box = root.current;
    if (!many || !every || touched || !box || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let onScreen = false;
    const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; }, { threshold: 0.5 });
    io.observe(box);
    const timer = setInterval(() => {
      if (!onScreen || document.hidden || box.matches(':hover, :focus-within')) return;
      go((current() + 1) % count);
    }, every);
    return () => {
      clearInterval(timer);
      io.disconnect();
    };
  }, [many, every, touched, count, go]);

  const stop = () => setTouched(true);
  const jump = (i: number) => {
    stop();
    go(i);
  };
  const shown = Math.min(at, count - 1);

  return (
    <section ref={root} className="lp-slides" aria-roledescription="carousel" aria-label="Banner" {...(many ? { 'data-many': '' } : {})}>
      <ul
        ref={track}
        className="lp-slides-track"
        {...(many ? { tabIndex: 0 } : {})}
        onScroll={() => setAt(current())}
        onPointerDown={stop}
        onWheel={(e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) stop(); }}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') stop(); }}
      >
        {children}
      </ul>
      {many ? (
        <>
          {([-1, 1] as const).map((dir) => (
            <button key={dir} type="button" className="lp-slides-arrow" data-dir={dir} disabled={dir < 0 ? shown === 0 : shown === count - 1} onClick={() => jump(shown + dir)} aria-label={dir < 0 ? 'Previous slide' : 'Next slide'}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={dir < 0 ? 'm15 6-6 6 6 6' : 'm9 6 6 6-6 6'} />
              </svg>
            </button>
          ))}
          <div className="lp-slides-dots">
            {Array.from({ length: count }, (_, i) => (
              <button key={i} type="button" className="lp-slides-dot" onClick={() => jump(i)} aria-label={`Slide ${i + 1}`} {...(i === shown ? { 'aria-current': true } : {})} />
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}
