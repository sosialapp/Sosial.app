'use client';

import { useEffect, useRef } from 'react';

/** One frame of a video, drawn by a paused video element (no canvas: a signed URL would taint it). */
export default function FrameStill({ src, atMs, className = 'absolute inset-0 h-full w-full object-cover' }: { src: string; atMs: number; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const seek = () => {
      try {
        v.currentTime = Math.max(0, atMs / 1000);
      } catch {
        /* not seekable yet */
      }
    };
    if (v.readyState >= 1) seek();
    else v.addEventListener('loadedmetadata', seek, { once: true });
    return () => v.removeEventListener('loadedmetadata', seek);
  }, [src, atMs]);
  return <video ref={ref} src={src} muted playsInline preload="metadata" className={className} aria-hidden="true" />;
}
