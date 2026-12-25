'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Download, Link2, MapPin, QrCode, Share, X } from 'lucide-react';
import { BrandIcon, brandColor } from '@/components/BrandIcon';
import SosialBolt from '@/components/SosialBolt';
import { holdBackground } from '@/components/linkTilt';
import { qrBrand, qrLogoBox, qrLogoMarkup, qrSvg } from '@/components/qrLogo';
import { polar, qrPaint, qrShape, qrSoftLayers, sliceLabel, type QrItem, type QrLook } from '@/lib/linkQr';

/**
 * The QR wheel (lib/linkQr), opened from the page's top-right corner: the
 * chosen link's QR code in a white disc, the ring around it one slice per
 * link. Tap a slice, or drag a finger round the ring like a click wheel, and
 * the code in the middle changes. Under it: share or copy the link, or save
 * the code as a picture.
 *
 * Motion: the accent highlight slides round the ring to the chosen slice
 * (the short way), the old code fades out as the new one ripples in from
 * the middle, and the sheet pops in and sinks away.
 *
 * The owner's QrLook picks the highlight colour (accent, brand or a hex),
 * dots in that colour, where the caption sits (or a line of their own) and
 * a logo in the middle of the code. Slices show their icon only. Its shape
 * picks the outline: the ring, or a polygon with a corner per link (qrShape).
 */

const SIZE = 300;
const C = SIZE / 2;
const R_OUT = 148;
const R_IN = 98;
const DISC = 92;
const QR_SIDE = 118;

export default function LinkQrWheel({
  items,
  handle,
  title,
  look,
  accent,
  accentFg,
  branded = true,
  compact = false,
  autoOpen = false,
}: {
  items: QrItem[];
  handle: string;
  title: string;
  look?: QrLook;
  /** The page's accent and the text that reads on it (the default highlight). */
  accent: string;
  accentFg: string;
  /** The page shows Sosial branding: the page slice wears the bolt. */
  branded?: boolean;
  compact?: boolean;
  /** Open at once: the corner button (LinkQrCorner) loads this on its first tap. */
  autoOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [copied, setCopied] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [closing, setClosing] = useState(false);
  const [gone, setGone] = useState<{ key: string; d: string; n: number; ink: string } | null>(null);
  const [rot, setRot] = useState(0);
  const lastCode = useRef<{ key: string; d: string; n: number; ink: string } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const wheelRef = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);
  const n = items.length;
  const item = items[Math.min(sel, n - 1)];
  const logoOn = !!look?.logo;
  const layers = useMemo(() => (open && item ? qrSoftLayers(item.url, 7, logoOn) : null), [open, item, logoOn]);
  const qr = useMemo(() => (layers ? { d: layers.eyes + layers.rings.join(''), n: layers.n } : null), [layers]);
  const paintOf = useCallback(
    (it: QrItem) => {
      const b = qrBrand(it);
      return qrPaint(look, b ? brandColor(b) : null, accent, accentFg, it.id);
    },
    [look, accent, accentFg],
  );
  const paint = item ? paintOf(item) : null;
  const logo = useMemo(() => (open && item && paint && logoOn ? qrLogoMarkup(item, paint.code, branded) : null), [open, item, paint?.code, logoOn, branded]); // eslint-disable-line react-hooks/exhaustive-deps
  const caption = look?.caption ?? 'bottom';
  const shape = useMemo(() => qrShape(n, look, C, R_IN, R_OUT, 1.8, QR_SIDE), [n, look?.shape]); // eslint-disable-line react-hooks/exhaustive-deps
  const [vx, vy, vw, vh] = shape.vb;

  const show = useCallback(() => {
    setHost(triggerRef.current?.closest('.lp-root') as HTMLElement | null);
    setSel(0);
    setOpen(true);
  }, []);
  useEffect(() => {
    if (autoOpen) show();
  }, [autoOpen, show]);

  const close = useCallback(() => {
    setClosing(true);
    setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, 190);
  }, []);

  // The old code fades out under the new one.
  useEffect(() => {
    if (!open || !item || !qr || !paint) return;
    const was = lastCode.current;
    lastCode.current = { key: item.url, d: qr.d, n: qr.n, ink: paint.code };
    if (!was || was.key === item.url) return;
    setGone(was);
    const t = setTimeout(() => setGone(null), 260);
    return () => clearTimeout(t);
  }, [open, item, qr, paint?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  // The highlight turns to the chosen slice the short way round.
  useEffect(() => {
    if (n < 2) return;
    const target = shape.angles(Math.min(sel, n - 1)).mid;
    setRot((cur) => cur + ((((target - cur) % 360) + 540) % 360) - 180);
  }, [sel, n, shape]);

  // The sheet lives inside the page root (it needs the page's colours), at its end.
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    const html = document.documentElement;
    const prev = html.style.overflow;
    if (!compact) html.style.overflow = 'hidden';
    const trigger = triggerRef.current;
    const release = compact ? null : holdBackground();
    return () => {
      release?.();
      window.removeEventListener('keydown', onKey);
      html.style.overflow = prev;
      trigger?.focus();
    };
  }, [open, compact, close]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const pick = useCallback((i: number) => {
    setSel((cur) => {
      if (cur !== i && typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.(6);
      return i;
    });
  }, []);

  /** The slice under a pointer, or null in the middle (the disc). */
  const sliceFrom = (e: React.PointerEvent) => {
    const r = wheelRef.current?.getBoundingClientRect();
    if (!r) return null;
    const scale = vw / r.width;
    const dx = (e.clientX - r.left) * scale + vx - C;
    const dy = (e.clientY - r.top) * scale + vy - C;
    if (shape.inside(dx, dy)) return null;
    return shape.at(dx, dy);
  };

  const share = async () => {
    if (!item) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: item.label || title, url: item.url });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(item.url);
      setCopied(true);
    } catch {
      window.prompt('Copy this link', item.url);
    }
  };

  // The code as a 1024px PNG, drawn from the same SVG as the screen (colour and logo included).
  const save = () => {
    if (!qr || !item || !paint || !layers) return;
    const px = 1024;
    const url = URL.createObjectURL(new Blob([qrSvg(qr.d, qr.n, paint.code, logo, layers.hole)], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = px;
      cv.height = px;
      const g = cv.getContext('2d');
      if (g) {
        g.drawImage(img, 0, 0, px, px);
        const a = document.createElement('a');
        a.href = cv.toDataURL('image/png');
        a.download = `${handle}-${item.id === 'page' ? 'page' : sliceLabel(item.label, 20).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-qr.png`;
        a.click();
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  };

  const now =
    item && caption !== 'off' ? (
      <p key={item.url} className="lp-qr-now" data-top={caption === 'top' ? '' : undefined} aria-live="polite">
        <strong>{look?.text || item.label}</strong>
        <span>{item.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</span>
      </p>
    ) : null;

  const onWheelKey = (e: React.KeyboardEvent) => {
    if (n < 2) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      pick((sel + 1) % n);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      pick((sel - 1 + n) % n);
    }
  };

  const sheet =
    open && item && qr && paint ? (
      <div className="lp-qr-scrim" data-compact={compact ? '' : undefined} data-closing={closing ? '' : undefined} onClick={close}>
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`QR codes for ${title}`}
          className="lp-qr-sheet"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="lp-qr-head">
            <span className="lp-qr-title">{title}</span>
            <button ref={closeRef} type="button" className="lp-qr-x" onClick={close} aria-label="Close">
              <X className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" />
            </button>
          </div>

          {caption === 'top' ? now : null}
          <div
            className="lp-qr-wheel"
            data-shape={shape.polygon ? 'polygon' : undefined}
            style={shape.polygon ? { aspectRatio: `${vw} / ${vh}`, width: 'min(100%, 320px)' } : undefined}
            role="radiogroup"
            aria-label="Choose a link"
            tabIndex={0}
            onKeyDown={onWheelKey}
          >
            <svg
              ref={wheelRef}
              viewBox={`${vx} ${vy} ${vw} ${vh}`}
              className="lp-qr-svg"
              onPointerDown={(e) => {
                const i = sliceFrom(e);
                if (i === null) return;
                dragging.current = true;
                (e.target as Element).setPointerCapture?.(e.pointerId);
                pick(i);
              }}
              onPointerMove={(e) => {
                if (!dragging.current) return;
                const i = sliceFrom(e);
                if (i !== null) pick(i);
              }}
              onPointerUp={() => (dragging.current = false)}
              onPointerCancel={() => (dragging.current = false)}
            >
              {items.map((it, i) => (
                <path key={it.id} d={shape.path(i)} className="lp-qr-slice" fillRule="evenodd" />
              ))}
              {/* The highlight: one slice's shape, turned to the chosen one. */}
              <path
                d={shape.cursor}
                className="lp-qr-cursor"
                fillRule="evenodd"
                style={{ transform: `rotate(${rot}deg)`, fill: paint.fill }}
              />
              {shape.disc ? <path d={shape.disc} className="lp-qr-disc" /> : <circle cx={C} cy={C} r={DISC} className="lp-qr-disc" />}
              {gone ? (
                <g transform={`translate(${C + shape.qr[0] - QR_SIDE / 2} ${C + shape.qr[1] - QR_SIDE / 2}) scale(${QR_SIDE / gone.n})`}>
                  <path key={gone.key} d={gone.d} fill={gone.ink} fillRule="evenodd" className="lp-qr-out" />
                </g>
              ) : null}
              <g key={item.url} transform={`translate(${C + shape.qr[0] - QR_SIDE / 2} ${C + shape.qr[1] - QR_SIDE / 2}) scale(${QR_SIDE / qr.n})`}>
                {/* The whole code as one piece, for the app preview's lighter motion (a CSS transform would replace the placement above). */}
                <g className="lp-qr-code">
                  <path d={layers!.eyes} fill={paint.code} fillRule="evenodd" className="lp-qr-eyes" />
                  {layers!.rings.map((d, i) => (
                    <path key={i} d={d} fill={paint.code} className="lp-qr-ring" style={{ animationDelay: `${60 + i * 34}ms` }} />
                  ))}
                  {logo && layers!.hole ? (
                    // Placed by the outer group; the inner one pops in (a CSS transform would replace the placement).
                    <g transform={`translate(${qrLogoBox(qr.n, layers!.hole).x} ${qrLogoBox(qr.n, layers!.hole).x}) scale(${qrLogoBox(qr.n, layers!.hole).s / 24})`}>
                      <g className="lp-qr-logo" dangerouslySetInnerHTML={{ __html: logo }} />
                    </g>
                  ) : null}
                </g>
              </g>
            </svg>
            {/* The slice icons, laid over the ring (names are in aria-label and the caption). */}
            {items.map((it, i) => {
              const [x, y] = polar(C, C, shape.iconR, n === 1 ? 0 : shape.angles(i).mid);
              const brand = qrBrand(it);
              const on = i === sel;
              return (
                <button
                  key={it.id}
                  type="button"
                  role="radio"
                  aria-checked={i === sel}
                  aria-label={it.label}
                  tabIndex={-1}
                  className="lp-qr-label"
                  data-on={on ? '' : undefined}
                  style={{ left: `${((x - vx) / vw) * 100}%`, top: `${((y - vy) / vh) * 100}%`, ...(on ? { color: paintOf(it).ink } : {}) }}
                  onClick={() => pick(i)}
                >
                  {brand ? (
                    <BrandIcon provider={brand} mono className="h-6 w-6" />
                  ) : it.id === 'page' && branded ? (
                    <SosialBolt className="lp-qr-bolt h-5 w-auto" />
                  ) : it.map ? (
                    <MapPin className="h-5 w-5" strokeWidth={2.2} aria-hidden="true" />
                  ) : (
                    <Link2 className="h-5 w-5" strokeWidth={2.2} aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          {caption === 'bottom' ? now : null}
          <div className="lp-qr-actions" data-gap={caption === 'bottom' ? undefined : ''}>
            <button type="button" className="lp-qr-act lp-qr-act-main" onClick={() => void share()}>
              {copied ? <Check className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" /> : <Share className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />}
              {copied ? 'Link copied' : 'Share link'}
            </button>
            <button type="button" className="lp-qr-act" onClick={save}>
              <Download className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
              Save QR
            </button>
          </div>
          {n > 1 ? <p className="lp-qr-hint">{shape.polygon ? 'Tap a corner, or slide your finger round the shape.' : 'Tap a slice, or slide your finger round the ring.'}</p> : null}
        </div>
      </div>
    ) : null;

  if (!n) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={show}
        aria-label="Show QR code"
        aria-haspopup="dialog"
        title="QR code"
        className={`lp-btn lp-corner grid place-items-center ${compact ? 'h-8 w-8' : 'h-10 w-10'}`}
      >
        <QrCode className={compact ? 'h-3.5 w-3.5' : 'h-[18px] w-[18px]'} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {sheet ? (host ? createPortal(sheet, host) : sheet) : null}
    </>
  );
}
