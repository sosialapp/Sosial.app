'use client';

import { useState, type ReactNode } from 'react';
import Image from 'next/image';

/**
 * A link page card that turns over on tap. Each side is a picture or text
 * (image→text, text→image, image→image, text→text). A real button, so it
 * flips with the keyboard too; reduced motion swaps sides without the turn.
 * Text sides are the page's card material (lp-card); the turn follows the
 * page's animation speed.
 */
export default function LinkFlipCard({
  front,
  back,
  label,
}: {
  front: { image?: string; text?: string };
  back: { image?: string; text?: string };
  /** The card's front text, if any, to name it for screen readers. */
  label?: string;
}) {
  const [flipped, setFlipped] = useState(false);
  const face = (side: { image?: string; text?: string }, isBack: boolean): ReactNode => (
    <span
      aria-hidden={flipped !== isBack}
      // Reduced motion: no turn; the hidden side fades out instead.
      className={`absolute inset-0 grid place-items-center overflow-hidden [backface-visibility:hidden] motion-reduce:transition-opacity motion-reduce:duration-200 ${side.image ? '' : 'lp-card'} ${isBack ? '[transform:rotateY(180deg)] motion-reduce:[transform:none]' : ''} ${flipped !== isBack ? 'motion-reduce:opacity-0' : ''}`}
      style={{ borderRadius: 'var(--lp-card-r)' }}
    >
      {side.image ? (
        <Image src={side.image} alt="" fill sizes="(max-width: 640px) 100vw, 480px" className="object-cover" draggable={false} />
      ) : (
        <span className="max-h-full overflow-y-auto whitespace-pre-line px-6 py-5 text-center text-[1em]/[1.5] font-semibold [text-wrap:balance]">{side.text}</span>
      )}
    </span>
  );
  return (
    <button
      type="button"
      onClick={() => setFlipped((f) => !f)}
      aria-pressed={flipped}
      aria-label={`${label ? `Flip card: ${label}` : 'Flip card'} (${flipped ? 'back' : 'front'} side)`}
      className="group block w-full text-left [perspective:1200px]"
      style={{ borderRadius: 'var(--lp-card-r)' }}
    >
      <span
        className={`relative block aspect-[4/3] w-full transition-transform [transform-style:preserve-3d] [transition-timing-function:cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${flipped ? '[transform:rotateY(180deg)] motion-reduce:[transform:none]' : ''}`}
        style={{ borderRadius: 'var(--lp-card-r)', transitionDuration: 'calc(700ms / var(--lp-speed, 1))' }}
      >
        {face(front, false)}
        {face(back, true)}
      </span>
      {/* The hint under the card, so visitors know it turns. */}
      <span className="pointer-events-none mt-1.5 flex items-center justify-center gap-1 text-[0.625em]/[1.5] font-semibold opacity-60">
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-3-6.7" />
          <path d="M21 4v5h-5" />
        </svg>
        Tap to flip
      </span>
    </button>
  );
}
