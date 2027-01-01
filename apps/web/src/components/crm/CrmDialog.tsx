'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from '@/components/icons';

/** The CRM's one pop-up: a form in the middle, closed by Escape, the X or a click beside it. */
export default function CrmDialog({ title, busy = false, wide = false, onClose, onSubmit, children, foot }: {
  title: string;
  /** Saving: nothing closes it. */
  busy?: boolean;
  /** More room, for a table or a whole card. */
  wide?: boolean;
  onClose: () => void;
  /** Left out when what is inside has forms of its own. */
  onSubmit?: () => void;
  children: ReactNode;
  foot?: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = busy ? () => {} : onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('[data-first]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab') return;
      const all = [...(box.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)') ?? [])];
      if (!all.length) return;
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (document.activeElement === edge || !box.current?.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? all[all.length - 1] : all[0]).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);
  const Box = onSubmit ? 'form' : 'div';
  return createPortal(
    <div
      className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-black/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close.current();
      }}
    >
      <Box
        ref={box as never}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        onSubmit={onSubmit ? (e) => {
          e.preventDefault();
          e.stopPropagation();
          onSubmit();
        } : undefined}
        className={`w-full ${wide ? 'max-w-lg' : 'max-w-md'} rounded-3xl bg-card p-5 text-ink shadow-xl`}
      >
        <div className="flex items-center gap-2">
          <h2 id={id} className="min-w-0 flex-1 truncate font-display text-lg font-extrabold tracking-tight">{title}</h2>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-soft transition hover:bg-surface hover:text-ink">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {children}
        {foot ? <div className="mt-5 flex items-center gap-2">{foot}</div> : null}
      </Box>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}

export const fieldLabel = 'mb-1 block text-xs font-bold text-soft';
/** 16px on phones, or iOS zooms the page in on focus. */
export const fieldText = 'field w-full text-base lg:text-sm';
