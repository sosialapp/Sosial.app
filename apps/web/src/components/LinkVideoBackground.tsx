'use client';

import { useEffect, useState } from 'react';
import { DESKTOP_MIN_PX } from '@/lib/linkBackground';

type NetworkInfo = { saveData?: boolean };

/**
 * A link page's video background: a muted clip looping behind everything,
 * with its still frame shown until it plays (and instead of it for visitors
 * with reduced motion or data saver on, or when the phone blocks autoplay,
 * e.g. iOS Low Power Mode). A tint in the page colour keeps the text readable.
 */
export default function LinkVideoBackground({
  src,
  poster,
  tint,
  compact = false,
  blur = 0,
  phoneOnly = false,
}: {
  src?: string;
  /** Still frame, when the clip has one. */
  poster?: string;
  /** The page colour; laid over the clip at 30%. */
  tint: string;
  /** Inside the editor's phone frame. */
  compact?: boolean;
  /** Blur of the clip, px (lib/linkBackground). */
  blur?: number;
  /** A desktop background takes over on wide screens: hidden there, and not downloaded. */
  phoneOnly?: boolean;
}) {
  // Decided after mount, so visitors who asked for less motion or data never download the clip.
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const saveData = (navigator as Navigator & { connection?: NetworkInfo }).connection?.saveData === true;
    const wide = phoneOnly && !compact && matchMedia(`(min-width: ${DESKTOP_MIN_PX}px)`).matches;
    setPlay(!still && !saveData && !wide);
  }, [phoneOnly, compact]);

  return (
    <div aria-hidden="true" className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${phoneOnly ? ' lp-bg-mobile' : ''}`} style={{ background: tint }}>
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={poster} alt="" className="absolute inset-0 h-full w-full object-cover" style={blur ? { filter: `blur(${blur}px)`, transform: 'scale(1.08)' } : undefined} />
      ) : null}
      {play && src ? (
        <video
          key={src}
          src={src}
          poster={poster}
          autoPlay
          muted
          loop
          playsInline
          preload="auto"
          disablePictureInPicture
          className="absolute inset-0 h-full w-full object-cover"
          style={blur ? { filter: `blur(${blur}px)`, transform: 'scale(1.08)' } : undefined}
        />
      ) : null}
      <div className="absolute inset-0" style={{ background: `${tint}4D` }} />
    </div>
  );
}
