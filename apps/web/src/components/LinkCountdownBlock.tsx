'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { countdownParts, type CountdownStyle } from '@/lib/linkBlocks';

/**
 * A countdown block (p209): days, hours, minutes and seconds to data.ends,
 * ticking once a second in the browser. Six looks, all drawn with the page's
 * own variables (cards, buttons, accent, fonts) so it follows the theme:
 *
 *   cards    each number on a card        flip     split tiles, like a flip clock
 *   ring     numbers in rings that empty  minimal  big numbers, no boxes
 *   pill     one line in a button         bold     a block in the accent colour
 *
 * When it's over it shows the creator's message, or nothing (after: 'hide').
 * The server renders the time the page was made; the browser takes over.
 */

const UNITS = [
  { key: 'd', label: 'Days', short: 'd', of: 30 },
  { key: 'h', label: 'Hours', short: 'h', of: 24 },
  { key: 'm', label: 'Minutes', short: 'm', of: 60 },
  { key: 's', label: 'Seconds', short: 's', of: 60 },
] as const;

const two = (n: number) => String(n).padStart(2, '0');

/** One ring: a track and an arc for how much of the unit is left. */
function Ring({ value, of }: { value: number; of: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const left = Math.min(1, value / of);
  return (
    <svg viewBox="0 0 64 64" className="lp-cd-ring-svg" aria-hidden="true">
      <circle cx="32" cy="32" r={r} className="lp-cd-ring-track" />
      <circle cx="32" cy="32" r={r} className="lp-cd-ring-arc" strokeDasharray={c} strokeDashoffset={c * (1 - left)} transform="rotate(-90 32 32)" />
    </svg>
  );
}

export default function LinkCountdownBlock({
  ends,
  timer = 'cards',
  title,
  subtitle,
  done,
  hideAfter,
  href,
  cta,
  attrs,
}: {
  ends: string;
  timer?: CountdownStyle;
  title?: string;
  subtitle?: string;
  done?: string;
  hideAfter?: boolean;
  /** Where the button goes (the tracked click), when the block has a link. */
  href?: string;
  cta?: string;
  /** The block's own button look (pill style), from the page. */
  attrs?: { style?: CSSProperties; 'data-align'?: string };
}) {
  const end = Date.parse(ends);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(end)) return;
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [end]);
  if (!Number.isFinite(end)) return null;
  const left = end - now;
  const over = left <= 0;
  if (over && hideAfter) return null;
  const p = countdownParts(left);
  const label = `${p.d} days, ${p.h} hours, ${p.m} minutes and ${p.s} seconds left`;
  const button = href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="lp-cd-cta">{cta || 'Learn more'}</a>
  ) : null;

  const numbers = over ? (
    <p className="lp-cd-done">{done || 'It’s here!'}</p>
  ) : timer === 'pill' ? (
    <span className="lp-cd-line" suppressHydrationWarning>
      {UNITS.map((u, i) => (
        <span key={u.key}>
          {i ? <span className="lp-cd-sep" aria-hidden="true"> : </span> : null}
          <b className="tabular-nums">{two(p[u.key])}</b>
          <span className="lp-cd-short">{u.short}</span>
        </span>
      ))}
    </span>
  ) : (
    <div className="lp-cd-units" role="timer" aria-label={label}>
      {UNITS.map((u, i) => (
        <div key={u.key} className="lp-cd-unit" aria-hidden="true">
          {timer === 'minimal' && i ? <span className="lp-cd-colon">:</span> : null}
          <div className="lp-cd-box">
            {timer === 'ring' ? <Ring value={p[u.key]} of={u.of} /> : null}
            <span className="lp-cd-num tabular-nums" suppressHydrationWarning>{two(p[u.key])}</span>
          </div>
          <span className="lp-cd-label">{u.label}</span>
        </div>
      ))}
    </div>
  );

  if (timer === 'pill') {
    // One button-shaped line: the words, then the time. The whole thing is the link when there is one.
    const inner = (
      <>
        <span className="min-w-0 flex-1 text-left">
          <span className="block font-semibold">{title || (over ? '' : 'Starts in')}</span>
          {subtitle ? <span className="mt-0.5 block text-[0.75em]/[calc(1/0.75)] font-normal opacity-70">{subtitle}</span> : null}
        </span>
        <span className="shrink-0">{numbers}</span>
      </>
    );
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="lp-btn lp-lift lp-cd" data-cd="pill" aria-label={over ? undefined : `${title || 'Countdown'}: ${label}`} {...attrs}>{inner}</a>
    ) : (
      <div className="lp-btn lp-cd" data-cd="pill" role="timer" aria-label={over ? undefined : `${title || 'Countdown'}: ${label}`} {...attrs}>{inner}</div>
    );
  }

  return (
    <section className={`lp-cd ${timer === 'bold' ? '' : timer === 'minimal' ? '' : 'lp-card'}`} data-cd={timer} aria-label={title || 'Countdown'}>
      {title ? <h2 className="lp-cd-title">{title}</h2> : null}
      {subtitle ? <p className="lp-cd-sub">{subtitle}</p> : null}
      {numbers}
      {button}
    </section>
  );
}
