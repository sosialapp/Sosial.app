'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Share, X } from 'lucide-react';
import { salePct } from '@/lib/linkBlocks';
import { holdBackground } from '@/components/linkTilt';

/**
 * A product's quick view: tapping a product on the page opens it in a sheet
 * over the page (big photo, price, sale, description, who sells it, and the
 * buy button) instead of leaving at once. The page stays plain links: this
 * listens for taps on [data-lp-product] (linkBlocks/views productAttr) and
 * a ctrl/cmd-click or a page without script still goes straight to the store.
 * Drag the sheet down, tap outside or press Escape to close it.
 */

interface Product {
  t: string;
  d?: string;
  p?: string;
  w?: string;
  i?: string;
  b?: string;
  s?: 1;
  /** Sold on the page: Buy opens Stripe Checkout here, so the buyer comes back to the page. */
  k?: 1;
  href?: string;
}

export default function LinkProductSheet({ name, handle, avatar }: { name: string; handle: string; avatar?: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [item, setItem] = useState<Product | null>(null);
  const [more, setMore] = useState(false);
  const [drag, setDrag] = useState(0);
  const [closing, setClosing] = useState(false);
  const start = useRef<number | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  // Listen on the page root for taps on products.
  useEffect(() => {
    const r = anchor.current?.closest('.lp-root') as HTMLElement | null;
    setRoot(r);
    if (!r) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const el = (e.target as Element | null)?.closest?.('[data-lp-product]') as HTMLElement | null;
      if (!el || !r.contains(el)) return;
      let data: Product;
      try {
        data = JSON.parse(el.dataset.lpProduct ?? '');
      } catch {
        return;
      }
      e.preventDefault();
      opener.current = el;
      setMore(false);
      setDrag(0);
      setClosing(false);
      setItem({ ...data, href: el instanceof HTMLAnchorElement ? el.href : undefined });
    };
    r.addEventListener('click', onClick);
    return () => r.removeEventListener('click', onClick);
  }, []);

  useEffect(() => {
    if (!item) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef2.current();
    };
    addEventListener('keydown', onKey);
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = 'hidden';
    const back = opener.current;
    const release = holdBackground();
    return () => {
      release();
      removeEventListener('keydown', onKey);
      html.style.overflow = prev;
      back?.focus();
    };
  }, [item]);

  // The sheet slides back down (from wherever a drag left it), then goes.
  const close = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(() => {
      setItem(null);
      setClosing(false);
      setDrag(0);
    }, 240);
  };
  const closeRef2 = useRef(close);
  closeRef2.current = close;
  const pct = item ? salePct(item.p, item.w) : null;
  const long = !!item?.d && item.d.length > 180;

  const share = async () => {
    if (!item) return;
    const url = item.href ?? location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: item.t, url });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      /* nothing to copy to */
    }
  };

  const sheet = item ? (
    <div className="lp-ps-scrim" data-closing={closing ? '' : undefined} onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.t}
        className="lp-ps"
        data-closing={closing ? '' : undefined}
        style={closing ? undefined : drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {/* The grip: drag down to close. */}
        <div
          className="lp-ps-grip"
          onPointerDown={(e) => {
            start.current = e.clientY;
            (e.target as Element).setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (start.current !== null) setDrag(Math.max(0, e.clientY - start.current));
          }}
          onPointerUp={() => {
            if (drag > 90) close();
            else setDrag(0);
            start.current = null;
          }}
          onPointerCancel={() => {
            setDrag(0);
            start.current = null;
          }}
        >
          <span aria-hidden="true" />
        </div>
        <div className="lp-ps-tools">
          <button type="button" onClick={() => void share()} aria-label="Share this product" className="lp-ps-icon">
            <Share className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
          </button>
          <button ref={closeRef} type="button" onClick={close} aria-label="Close" className="lp-ps-icon">
            <X className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" />
          </button>
        </div>

        <div className="lp-ps-pic">
          {item.i ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.i} alt="" />
          ) : (
            <span aria-hidden="true">{item.t.trim().charAt(0).toUpperCase()}</span>
          )}
          {item.s ? <em className="lp-ps-badge lp-ps-badge-sold">Sold out</em> : pct ? <em className="lp-ps-badge">−{pct}%</em> : null}
        </div>

        <h2 className="lp-ps-title">{item.t}</h2>
        <div className="lp-ps-by">
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatar} alt="" />
          ) : (
            <span aria-hidden="true">{name.replace(/^@/, '').charAt(0).toUpperCase()}</span>
          )}
          by @{handle}
        </div>
        {item.p ? (
          <p className="lp-ps-price">
            <strong>{item.p}</strong>
            {item.w ? (
              <s>
                <span className="sr-only">Was </span>
                {item.w}
              </s>
            ) : null}
          </p>
        ) : null}

        {item.s ? (
          <span className="lp-ps-buy" aria-disabled="true" data-off="">Sold out</span>
        ) : item.href ? (
          <a href={item.href} {...(item.k ? { rel: 'nofollow' } : { target: '_blank', rel: 'noopener noreferrer' })} className="lp-ps-buy" onClick={() => setTimeout(close, 300)}>
            {item.b || 'Buy now'}
            <ArrowUpRight className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" />
          </a>
        ) : null}

        {item.d ? (
          <div className="lp-ps-desc">
            <p data-open={more || !long ? '' : undefined}>{item.d}</p>
            {long ? (
              <button type="button" onClick={() => setMore((m) => !m)}>
                {more ? 'Show less' : 'Read more'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  ) : null;

  return (
    <>
      <span ref={anchor} hidden />
      {sheet && root ? createPortal(sheet, root) : null}
    </>
  );
}
