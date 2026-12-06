'use client';

import type { CSSProperties, ReactNode } from 'react';
import { Check } from '@/components/icons';

/**
 * The link editor's controls: a slider and a checkbox that look like Sosial
 * rather than the browser. Kept here (not in parts.tsx) because both the editor
 * shell and the block forms use them, and parts.tsx already imports the block
 * forms' icons.
 */

/** A labelled range: name and value on one line, track underneath. */
export function Slider({
  id,
  label,
  value,
  min,
  max,
  step,
  onChange,
  text,
  onReset,
  ariaValueText,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  /** What the current value reads as ("14px", "0.8×"). */
  text?: ReactNode;
  /** Shows a small × that clears the override. */
  onReset?: () => void;
  ariaValueText?: string;
}) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="group/range">
      <div className="mb-1 flex items-center gap-2">
        <label htmlFor={id} className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{label}</label>
        {text !== undefined ? (
          <span className="rounded-md bg-surface px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-soft">{text}</span>
        ) : null}
        {onReset ? (
          <button
            type="button"
            onClick={onReset}
            aria-label={`Reset ${label.toLowerCase()}`}
            title={`Reset ${label.toLowerCase()}`}
            className="grid h-5 w-5 place-items-center rounded-full text-faint opacity-0 transition hover:bg-surface hover:text-ink group-hover/range:opacity-100 focus-visible:opacity-100"
          >
            ×
          </button>
        ) : null}
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={ariaValueText}
        className="lp-range"
        style={{ '--p': `${pct}%` } as CSSProperties}
      />
    </div>
  );
}

/** A checkbox with a real tick, a hover ring and a focus ring. */
export function Checkbox({
  checked,
  onChange,
  label,
  hint,
  disabled,
  className = '',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  /** Secondary line under the label. */
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={`group/check flex cursor-pointer items-start gap-2.5 ${disabled ? 'cursor-default opacity-45' : ''} ${className}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="mt-[1px] grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[6px] border border-ink/25 bg-paper transition-[background-color,border-color,box-shadow] duration-150 group-hover/check:border-ink/45 peer-checked:border-transparent peer-checked:bg-bolt peer-focus-visible:ring-2 peer-focus-visible:ring-bolt/50 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-card"
      >
        <Check
          className={`h-3 w-3 text-[#1C1A14] transition ${checked ? 'scale-100 opacity-100' : 'scale-50 opacity-0'}`}
          strokeWidth={3.5}
          aria-hidden="true"
        />
      </span>
      <span className="min-w-0 text-[13px] leading-[1.35] text-ink">
        {label}
        {hint ? <span className="mt-0.5 block text-xs text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}
