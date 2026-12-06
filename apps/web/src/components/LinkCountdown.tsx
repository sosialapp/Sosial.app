'use client';

import { useEffect, useState } from 'react';
import { countdownText } from '@/lib/linkBlocks';

/**
 * A banner's countdown (lib/linkBlocks, data.ends): ticks once a second in
 * the browser; the server's render is the time when the page was made. Says
 * "Ended" once it's over.
 */
export default function LinkCountdown({ ends }: { ends: string }) {
  const end = Date.parse(ends);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(end)) return;
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [end]);
  if (!Number.isFinite(end)) return null;
  const left = end - now;
  return (
    <span className="lp-countdown" suppressHydrationWarning>
      {left > 0 ? countdownText(left) : 'Ended'}
    </span>
  );
}
