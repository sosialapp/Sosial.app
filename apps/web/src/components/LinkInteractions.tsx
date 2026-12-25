'use client';

import { useEffect, useRef } from 'react';
import type { Interaction } from '@/lib/linkMotion';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The element a framed (editor) page scrolls in, or null for the window. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * Scroll and pointer effects for a link page (Sosial Pages phase 3, slice 2):
 * reveal on scroll, a parallax background, magnetic buttons and a cursor
 * light. Rendered only on pages that turn one on, so other pages load none
 * of this. Everything else about the look is CSS (components/linkPage.css);
 * this only flips attributes and sets variables.
 *
 * Without JavaScript nothing is hidden: reveal-on-scroll only hides blocks
 * below the fold once this has run. Reduced motion: nothing runs. Magnetic
 * and the light follow a mouse, so they only run where there is one.
 */
export default function LinkInteractions({ effects, compact = false, intensity = 1 }: { effects: Interaction[]; compact?: boolean; intensity?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const key = effects.join();

  useEffect(() => {
    const root = ref.current?.closest<HTMLElement>('[data-link-page]');
    if (!root || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const on = new Set(effects);
    const mouse = matchMedia('(hover: hover) and (pointer: fine)').matches;
    const frame = compact ? scrollParent(root) : null;
    const scrollTop = () => (frame ? frame.scrollTop : scrollY);
    const viewHeight = () => (frame ? frame.clientHeight : innerHeight);
    const maxScroll = () => Math.max(1, frame ? frame.scrollHeight - frame.clientHeight : document.documentElement.scrollHeight - innerHeight);
    const scroller: HTMLElement | Window = frame ?? window;
    const undo: (() => void)[] = [];

    // Reveal on scroll: blocks on screen keep playing; the rest wait, then play as they arrive.
    if (on.has('reveal')) {
      const items = [...root.querySelectorAll<HTMLElement>('[data-enter]')];
      let first = true;
      const io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const el = e.target as HTMLElement;
            // Arriving later than the first screen: no stagger wait.
            if (!first) el.classList.add('lp-late');
            el.classList.add('lp-in');
            io.unobserve(el);
          }
          if (first) {
            first = false;
            root.setAttribute('data-lp-reveal-ready', '');
          }
        },
        { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
      );
      items.forEach((el) => io.observe(el));
      // Blocks drawn later (the app's live preview adds, saves and re-shows
      // blocks while editing) are watched too: unwatched, they sat hidden
      // forever, even on screen.
      const seen = new Set(items);
      const mo = new MutationObserver((muts) => {
        for (const m of muts) {
          m.addedNodes.forEach((node) => {
            if (!(node instanceof HTMLElement)) return;
            const found = node.matches('[data-enter]') ? [node] : [];
            found.push(...node.querySelectorAll<HTMLElement>('[data-enter]'));
            for (const el of found) {
              if (seen.has(el)) continue;
              seen.add(el);
              io.observe(el);
            }
          });
        }
      });
      mo.observe(root, { childList: true, subtree: true });
      undo.push(() => {
        mo.disconnect();
        io.disconnect();
        root.removeAttribute('data-lp-reveal-ready');
        seen.forEach((el) => el.classList.remove('lp-in', 'lp-late'));
      });
    }

    // Parallax: the background layer drifts up to 30% of a screen over the whole page.
    const layer = on.has('parallax') ? root.querySelector<HTMLElement>(':scope > [data-lp-parallax]') : null;
    if (layer) {
      let raf = 0;
      const update = () => {
        raf = 0;
        const top = scrollTop();
        const view = viewHeight();
        if (frame) layer.style.height = `${view * 1.3}px`;
        const shift = -Math.min(1, top / maxScroll()) * 0.3 * view;
        // Inside the editor's frame the layer scrolls with the page, so it's held in place.
        layer.style.transform = `translate3d(0, ${(frame ? top : 0) + shift}px, 0)`;
      };
      const onScroll = () => {
        if (!raf) raf = requestAnimationFrame(update);
      };
      update();
      scroller.addEventListener('scroll', onScroll, { passive: true });
      addEventListener('resize', onScroll);
      undo.push(() => {
        cancelAnimationFrame(raf);
        scroller.removeEventListener('scroll', onScroll);
        removeEventListener('resize', onScroll);
        layer.style.transform = '';
        layer.style.height = '';
      });
    }

    // Magnetic: buttons within reach lean toward the pointer (the CSS `translate`, so hover effects still apply).
    if (on.has('magnetic') && mouse) {
      const targets = [...root.querySelectorAll<HTMLElement>('.lp-btn, .lp-card')];
      const reach = 70;
      const pull = 6 * intensity;
      let raf = 0;
      let last: PointerEvent | null = null;
      const apply = () => {
        raf = 0;
        const e = last;
        if (!e) return;
        for (const el of targets) {
          const r = el.getBoundingClientRect();
          const d = Math.hypot(e.clientX - clamp(e.clientX, r.left, r.right), e.clientY - clamp(e.clientY, r.top, r.bottom));
          if (d < reach) {
            const k = 1 - d / reach;
            const dx = clamp((e.clientX - (r.left + r.width / 2)) / (r.width / 2), -1, 1);
            const dy = clamp((e.clientY - (r.top + r.height / 2)) / (r.height / 2), -1, 1);
            el.style.setProperty('--lp-mag-x', `${(dx * pull * k).toFixed(2)}px`);
            el.style.setProperty('--lp-mag-y', `${(dy * pull * k).toFixed(2)}px`);
          } else {
            el.style.removeProperty('--lp-mag-x');
            el.style.removeProperty('--lp-mag-y');
          }
        }
      };
      const move = (e: PointerEvent) => {
        last = e;
        if (!raf) raf = requestAnimationFrame(apply);
      };
      const leave = () => {
        last = null;
        targets.forEach((el) => {
          el.style.removeProperty('--lp-mag-x');
          el.style.removeProperty('--lp-mag-y');
        });
      };
      root.setAttribute('data-lp-magnetic', '');
      root.addEventListener('pointermove', move);
      root.addEventListener('pointerleave', leave);
      undo.push(() => {
        cancelAnimationFrame(raf);
        root.removeEventListener('pointermove', move);
        root.removeEventListener('pointerleave', leave);
        root.removeAttribute('data-lp-magnetic');
        leave();
      });
    }

    // Cursor light: a soft glow in the accent colour under the pointer, over the background.
    if (on.has('spotlight') && mouse) {
      const move = (e: PointerEvent) => {
        const r = root.getBoundingClientRect();
        root.style.setProperty('--lp-mx', `${frame ? e.clientX - r.left : e.clientX}px`);
        root.style.setProperty('--lp-my', `${frame ? e.clientY - r.top : e.clientY}px`);
        root.style.setProperty('--lp-spot-o', '1');
      };
      const leave = () => root.style.setProperty('--lp-spot-o', '0');
      root.setAttribute('data-lp-spot', '');
      root.addEventListener('pointermove', move);
      root.addEventListener('pointerleave', leave);
      undo.push(() => {
        root.removeEventListener('pointermove', move);
        root.removeEventListener('pointerleave', leave);
        root.removeAttribute('data-lp-spot');
        ['--lp-mx', '--lp-my', '--lp-spot-o'].forEach((v) => root.style.removeProperty(v));
      });
    }

    return () => undo.forEach((f) => f());
    // `effects` is keyed by its contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, compact, intensity]);

  return <span ref={ref} hidden data-lp-fx="" />;
}
