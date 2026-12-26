'use client';

import { cn } from '@/lib/utils';

/** The sizes phones already had (computers draw every switch alike): see `.sw` in globals.css. */
type PhoneLook = 'tiny' | 'small' | 'green' | 'large';

/** The one on/off switch. On computers: ink when on, a clearly visible grey when off. */
export function Switch({
  on,
  onChange,
  label,
  labelledBy,
  disabled,
  phone,
  className,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  label?: string;
  labelledBy?: string;
  disabled?: boolean;
  phone?: PhoneLook;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      data-phone={phone}
      className={cn('sw', className)}
    >
      <span className="sw-dot" />
    </button>
  );
}

/** The switch's picture only, for rows where the whole row is the control. */
export function SwitchMark({ on, danger, phone }: { on: boolean; danger?: boolean; phone?: PhoneLook }) {
  return (
    <span aria-hidden="true" data-on={on} data-danger={danger || undefined} data-phone={phone} className="sw">
      <span className="sw-dot" />
    </span>
  );
}
