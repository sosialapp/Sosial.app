'use client';

import { useEffect, useState } from 'react';

type NetworkInfo = { saveData?: boolean };

/**
 * A muted loop: a link page's cover (lib/linkProfile) or a video block set
 * to loop (lib/linkBlocks); its parent sizes it (linkPage.css). Its still
 * frame shows until it plays, and instead of it for visitors with reduced
 * motion or data saver on (decided after mount, so they never download the
 * clip).
 */
export default function LinkCoverVideo({ src, poster }: { src?: string; poster?: string }) {
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const saveData = (navigator as Navigator & { connection?: NetworkInfo }).connection?.saveData === true;
    setPlay(!still && !saveData);
  }, []);
  return (
    <>
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={poster} alt="" />
      ) : null}
      {play && src ? <video key={src} src={src} poster={poster} autoPlay muted loop playsInline preload="auto" disablePictureInPicture /> : null}
    </>
  );
}
