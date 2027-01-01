'use client';

import { BANDS, readHeat, toHeat, type Band } from '@/lib/leads';

/** Blue, amber, red, readable on light and dark. The word is always there for screen readers. */
const COLOR: Record<Band, string> = { cold: '#38AEEA', warm: '#F0B322', hot: '#E5405E' };
const FIVE = [0, 1, 2, 3, 4];

/** The bars that are not filled keep a light touch of the same colour. No band: all five are grey. */
function Bars({ band, bars }: { band: Band | null; bars: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
      {FIVE.map((i) => <span key={i} className="h-3.5 w-1 rounded-full" style={{ background: !band ? 'color-mix(in srgb, var(--color-ink) 14%, transparent)' : i < bars ? COLOR[band] : `color-mix(in srgb, ${COLOR[band]} 26%, transparent)` }} />)}
    </span>
  );
}

/** Five small bars next to a name (p374). Nothing when nobody set it. */
export function HeatBars({ heat }: { heat: number | null | undefined }) {
  const h = readHeat(heat);
  if (!h) return null;
  return (
    <span title={`${h.label}, ${h.bars} of 5`} className="inline-flex shrink-0">
      <Bars band={h.band} bars={h.bars} />
      <span className="sr-only">{h.label}, {h.bars} of 5</span>
    </span>
  );
}

/** The bars as a button: grey until someone set them. */
export function HeatButton({ heat, name, onClick }: { heat: number | null; name: string; onClick: () => void }) {
  const h = readHeat(heat);
  const say = h ? `${h.label}, ${h.bars} of 5` : 'Not set';
  return (
    <button type="button" onClick={onClick} title={`How close to buying: ${say}`} aria-label={`How close ${name} is to buying: ${say}. Change it`} className="grid h-8 shrink-0 place-items-center rounded-full px-2 transition hover:bg-surface">
      <Bars band={h?.band ?? null} bars={h?.bars ?? 0} />
    </button>
  );
}

/** Cold, warm or hot, then how much of it. */
export function HeatPicker({ heat, busy, onChange }: { heat: number | null; busy: boolean; onChange: (heat: number | null) => void }) {
  const now = readHeat(heat);
  return (
    <section>
      <div className="flex min-h-6 items-center gap-2">
        <p className="text-[11px] font-bold uppercase tracking-wide text-faint" id="cc-heat">How close to buying</p>
        {now ? <button type="button" disabled={busy} onClick={() => onChange(null)} className="ml-auto rounded-full px-2 py-0.5 text-xs text-muted transition hover:bg-surface hover:text-ink">Clear</button> : null}
      </div>
      <div className="mt-2 grid grid-cols-3 gap-1.5" role="group" aria-labelledby="cc-heat">
        {BANDS.map((b) => {
          const on = now?.band === b.value;
          return (
            <button
              key={b.value}
              type="button"
              aria-pressed={on}
              disabled={busy}
              onClick={() => {
                if (!on) onChange(toHeat(b.value, 3));
              }}
              className={`flex items-center justify-center gap-1.5 rounded-full border px-2 py-2 text-xs font-bold transition disabled:opacity-60 ${on ? 'border-accent bg-accent-soft text-ink' : 'border-line text-soft hover:border-ink hover:text-ink'}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: COLOR[b.value] }} aria-hidden="true" />
              {b.label}
            </button>
          );
        })}
      </div>
      {now ? (
        <div className="mt-2 flex items-center gap-1" role="group" aria-label={`How ${now.label.toLowerCase()}, 1 to 5`}>
          {FIVE.map((i) => (
            <button
              key={i}
              type="button"
              disabled={busy}
              aria-pressed={now.bars === i + 1}
              aria-label={`${i + 1} of 5`}
              onClick={() => {
                if (now.bars !== i + 1) onChange(toHeat(now.band, i + 1));
              }}
              className="group flex h-8 flex-1 items-center disabled:opacity-60"
            >
              <span className={`h-2 w-full rounded-full transition group-hover:opacity-70 ${i < now.bars ? '' : 'bg-line'}`} style={{ background: i < now.bars ? COLOR[now.band] : undefined }} aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
