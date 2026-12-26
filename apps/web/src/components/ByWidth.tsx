'use client';

import { useEffect, useState, type ReactNode } from 'react';

/**
 * Two versions of one screen: phones keep theirs, computers (1024px and up)
 * get the other. Both are sent so nothing jumps while the page loads; the one
 * this screen does not use is then dropped, so it never polls or saves.
 */
export default function ByWidth({ phone, wide }: { phone: ReactNode; wide: ReactNode }) {
  const [isWide, setIsWide] = useState<boolean | null>(null);
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1024px)');
    const read = () => setIsWide(m.matches);
    read();
    m.addEventListener('change', read);
    return () => m.removeEventListener('change', read);
  }, []);
  return (
    <>
      {isWide !== true ? <div className="lg:hidden">{phone}</div> : null}
      {isWide !== false ? <div className="hidden lg:block">{wide}</div> : null}
    </>
  );
}
