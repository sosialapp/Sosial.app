'use client';

import { useEffect, useRef, useState } from 'react';

const HOLD_MS = 1800;

/**
 * A button you press and hold for the things that cannot be undone. It fills
 * while held and runs `onDone` when full; letting go early does nothing.
 * Space and Enter work the same way. A screen reader can only click, so a
 * click with no press behind it asks once with `ask`.
 */
export default function HoldButton({
  label,
  holding,
  busyLabel,
  ask,
  busy = false,
  disabled = false,
  onDone,
  className = '',
}: {
  label: string;
  /** Shown while held. */
  holding: string;
  busyLabel: string;
  ask: string;
  busy?: boolean;
  disabled?: boolean;
  onDone: () => void;
  className?: string;
}) {
  const [held, setHeld] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When a real press last ended, to tell its click from a screen reader's. */
  const pressed = useRef(0);
  const off = disabled || busy;

  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHeld(false);
  };
  const start = () => {
    if (off || timer.current) return;
    setHeld(true);
    timer.current = setTimeout(() => {
      stop();
      pressed.current = Date.now();
      onDone();
    }, HOLD_MS);
  };
  const release = () => {
    if (timer.current) pressed.current = Date.now();
    stop();
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <button
      type="button"
      disabled={off}
      onPointerDown={(e) => { if (e.button === 0) start(); }}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
      onBlur={release}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        if (!e.repeat) start();
      }}
      onKeyUp={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        release();
      }}
      onClick={(e) => {
        if (e.detail === 0 && Date.now() - pressed.current > 1000 && window.confirm(ask)) onDone();
      }}
      className={`btn relative touch-none overflow-hidden bg-[#9F2F2D] text-white select-none [-webkit-touch-callout:none] ${className}`}
    >
      <span
        aria-hidden="true"
        className="absolute inset-0 origin-left bg-[#5f1312]"
        style={{ transform: `scaleX(${held ? 1 : 0})`, transition: `transform ${held ? HOLD_MS : 180}ms linear` }}
      />
      <span className="relative">{busy ? busyLabel : held ? holding : label}</span>
    </button>
  );
}
