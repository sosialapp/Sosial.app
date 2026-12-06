'use client';

import type { ComponentType } from 'react';
import { ArrowUp, ArrowUpDown, Ban, Cloud, Layers, Maximize2, MousePointer2, Sparkles, Sun, Waves } from 'lucide-react';
import { Check } from '@/components/icons';
import { HOVERS } from '@/lib/linkMotion';

type HoverIcon = ComponentType<{ className?: string; 'aria-hidden'?: 'true' | 'false' | boolean }>;

const ICONS: Record<string, HoverIcon> = {
  none: Ban,
  lift: ArrowUp,
  scale: Maximize2,
  glow: Sun,
  shine: Sparkles,
  tilt: MousePointer2,
  bounce: ArrowUpDown,
  wiggle: Waves,
  float: Cloud,
};

/**
 * Hover effects as a grid of tiles instead of a wrapping pill. Blocks also get
 * "Follow the page", so they can inherit the page's hover or opt out.
 */
export default function HoverPicker({
  value,
  onChange,
  page = false,
}: {
  value: string;
  onChange: (v: string) => void;
  page?: boolean;
}) {
  const effects = [{ value: 'none', label: 'Nothing' }, ...HOVERS];
  return (
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={page ? 'Block hover' : 'On hover'}>
      {page ? (
        <button
          type="button"
          role="radio"
          aria-checked={value === 'page'}
          onClick={() => onChange('page')}
          className={`col-span-2 flex items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition ${value === 'page' ? 'bg-accent-soft text-ink ring-1 ring-accent' : 'bg-surface text-soft hover:bg-line-soft hover:text-ink'}`}
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-card text-ink">
            <Layers className="h-[18px] w-[18px]" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-bold">Follow the page</span>
            <span className="block text-[11px] text-muted">Use the page's hover effect</span>
          </span>
          {value === 'page' ? <Check className="h-4 w-4 shrink-0" aria-hidden="true" strokeWidth={3} /> : null}
        </button>
      ) : null}
      {effects.map((o) => {
        const Icon = ICONS[o.value] ?? Ban;
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`flex items-center gap-2 rounded-2xl px-3 py-2.5 text-left text-[13px] font-semibold transition ${on ? 'bg-ink text-card shadow-[0_8px_18px_-10px_rgba(0,0,0,0.5)]' : 'bg-surface text-soft hover:bg-line-soft hover:text-ink'}`}
          >
            <Icon className={`h-4 w-4 shrink-0 ${on ? '' : 'text-faint'}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{o.label}</span>
            {on ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" strokeWidth={3} /> : null}
          </button>
        );
      })}
    </div>
  );
}
