/**
 * StudioCanvas, DOM port of mobile PostCanvas (+ ContentBlockView +
 * SocialCardChrome). All-inline styles so the export serializer captures
 * the exact tree. Unit system: canvas units, design width 340 (k = width/340).
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { BrandIcon } from '@/components/BrandIcon';
import {
  DATA,
  placeCss,
  type CardStyle,
  type ContentBlock,
  type FontId,
  type PostPage,
} from '@/lib/studio/model';
import { ff, luminance } from '@/lib/studio/paint';
import { PatternBackground } from './patterns';
import { cropLayout, isCropV2, type ImageCrop } from '@/lib/studio/crop';

/** v2 crop: measures its frame's layout size (AutoFit can widen the card
 *  body, so the px estimate isn't always the real box) and lays the photo
 *  out in exact px. Mirrors mobile ContentBlockView CroppedPhoto. */
function CroppedImg({ src, crop, guess }: { src: string; crop: ImageCrop & { ar: number }; guess: { w: number; h: number } }) {
  const ref = useRef<HTMLImageElement | null>(null);
  const [size, setSize] = useState(guess);
  useLayoutEffect(() => {
    const frame = ref.current?.parentElement;
    if (!frame) return;
    const read = () => {
      // offset* = layout px, unaffected by AutoFit's scale transform.
      const w = frame.offsetWidth;
      const h = frame.offsetHeight;
      if (w > 0 && h > 0) setSize((p) => (Math.abs(p.w - w) > 0.5 || Math.abs(p.h - h) > 0.5 ? { w, h } : p));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);
  const box = cropLayout(crop, size.w, size.h);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img ref={ref} src={src} alt="" style={{ position: 'absolute', display: 'block', maxWidth: 'none', width: box.width, height: box.height, left: box.left, top: box.top }} />
  );
}

/* --------------------------- chrome icon set --------------------------- */

/** Scalloped verified seal (check laid over it by the caller in white). */
export const VERIFIED_SEAL =
  'M22.02 11.164a1.84 1.84 0 0 0-.57-.67l-1.33-1a.35.35 0 0 1-.14-.2a.36.36 0 0 1 0-.25l.55-1.63a2 2 0 0 0 .06-.9a1.8 1.8 0 0 0-.36-.84a1.86 1.86 0 0 0-.7-.57a1.75 1.75 0 0 0-.85-.17h-1.5a.41.41 0 0 1-.39-.3l-.43-1.5a1.9 1.9 0 0 0-.46-.81a2 2 0 0 0-.78-.49a2 2 0 0 0-.92-.06a1.9 1.9 0 0 0-.83.39l-1.14.9a.35.35 0 0 1-.23.09a.36.36 0 0 1-.22-.05l-1.13-.9a1.85 1.85 0 0 0-.8-.38a1.9 1.9 0 0 0-.88 0a1.9 1.9 0 0 0-.78.43a2.1 2.1 0 0 0-.51.79l-.43 1.51a.38.38 0 0 1-.15.22a.4.4 0 0 1-.27.07H5.41a1.9 1.9 0 0 0-.89.18a1.8 1.8 0 0 0-.71.57a1.9 1.9 0 0 0-.36.83c-.05.293-.03.595.06.88L4 8.993a.41.41 0 0 1-.14.45l-1.33 1c-.242.18-.44.412-.58.68a1.93 1.93 0 0 0 0 1.71a2 2 0 0 0 .58.68l1.33 1a.41.41 0 0 1 .14.45l-.55 1.63a2 2 0 0 0-.07.91c.05.298.174.58.36.82c.183.25.428.45.71.58c.265.126.557.184.85.17h1.49a.38.38 0 0 1 .25.08a.34.34 0 0 1 .14.21l.43 1.51a2 2 0 0 0 .46.8a1.89 1.89 0 0 0 2.54.17l1.15-.91a.39.39 0 0 1 .49 0l1.13.9c.24.202.53.337.84.39q.17.015.34 0a1.9 1.9 0 0 0 .58-.09a1.87 1.87 0 0 0 1.24-1.28l.44-1.52a.34.34 0 0 1 .14-.21a.4.4 0 0 1 .27-.08h1.43a2 2 0 0 0 .89-.17a1.91 1.91 0 0 0 1.06-1.4a1.9 1.9 0 0 0-.07-.92l-.54-1.62a.36.36 0 0 1 0-.25a.35.35 0 0 1 .14-.2l1.33-1a1.9 1.9 0 0 0 .57-.68a1.8 1.8 0 0 0 .21-.86a1.9 1.9 0 0 0-.23-.78';

const ICON_PATHS: Record<string, React.ReactNode> = {
  heart: <path d="M12 20.5C7 16.5 3.5 13.3 3.5 9.6 3.5 7 5.5 5 8 5c1.6 0 3.1.8 4 2.1C12.9 5.8 14.4 5 16 5c2.5 0 4.5 2 4.5 4.6 0 3.7-3.5 6.9-8.5 10.9Z" />,
  'heart-fill': <path d="M12 20.5C7 16.5 3.5 13.3 3.5 9.6 3.5 7 5.5 5 8 5c1.6 0 3.1.8 4 2.1C12.9 5.8 14.4 5 16 5c2.5 0 4.5 2 4.5 4.6 0 3.7-3.5 6.9-8.5 10.9Z" fill="currentColor" stroke="none" />,
  comment: <path d="M4 6.5A3.5 3.5 0 0 1 7.5 3h9A3.5 3.5 0 0 1 20 6.5v6a3.5 3.5 0 0 1-3.5 3.5H9l-5 4V6.5Z" />,
  send: <path d="M20 4 11 13M20 4l-6.5 16-2.5-6.5L4.5 11 20 4Z" />,
  bookmark: <path d="M7 4h10v16l-5-3.5L7 20V4Z" />,
  repeat: <path d="M4 8h13l-3-3M20 16H7l3 3" />,
  star: <path d="m12 4 2.3 4.9 5.2.6-3.9 3.6 1 5.2-4.6-2.6-4.6 2.6 1-5.2L4.5 9.5l5.2-.6L12 4Z" />,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.3 2.3 3.5 5.2 3.5 8.5s-1.2 6.2-3.5 8.5c-2.3-2.3-3.5-5.2-3.5-8.5S9.7 5.8 12 3.5Z" /></>,
  dots: <><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
  'dots-v': <><circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none" /></>,
  like: <path d="M7 10.5V20H4.5A1.5 1.5 0 0 1 3 18.5v-6.5A1.5 1.5 0 0 1 4.5 10.5H7Zm0 0 4-7c1.4 0 2.2 1.2 1.9 2.6L12.5 9H19a2 2 0 0 1 2 2.4l-1.3 6A2 2 0 0 1 17.7 19H7" />,
  /* Custom action set, uniform 24 box; odd-grid glyphs scale inside. */
  'fb-like': <path d="M7 10v12m8-16.12L14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88" />,
  'fb-comment': <g transform="translate(24 0) scale(-1 1)"><path d="m3 20 1.3-3.9A9 8 0 1 1 7.7 19z" /></g>,
  'fb-share': <path d="M13 4v4C6.425 9.028 3.98 14.788 3 20c-.037.206 5.384-5.962 10-6v4l8-7z" />,
  /* Instagram outline glyphs (user-supplied art, 20-unit boxes), bookmark
     stays as-is. Stroke inherits currentColor via ChromeIcon. */
  /* Instagram outline glyphs, normalized to the bookmark's footprint
     (~19.7/24 grid units, 2.15 margin) so all five icons read as one set.
     Stroke width scaled to match the bookmark's visual weight at size. */
  'ig-heart': <g transform="scale(1.16)"><path d="M10.5167 17.3417C10.2334 17.4417 9.76669 17.4417 9.48335 17.3417C7.06669 16.5167 1.66669 13.075 1.66669 7.24166C1.66669 4.66666 3.74169 2.58333 6.30002 2.58333C7.81669 2.58333 9.15835 3.31666 10 4.45C10.4282 3.87156 10.9858 3.40143 11.6283 3.07728C12.2709 2.75313 12.9804 2.58396 13.7 2.58333C16.2584 2.58333 18.3334 4.66666 18.3334 7.24166C18.3334 13.075 12.9334 16.5167 10.5167 17.3417Z" fill="none" strokeWidth={1.42} /></g>,
  'ig-comment': <g transform="scale(1.16)"><path d="M41 17.5C39.5166 17.5 38.0666 17.0601 36.8332 16.236C35.5999 15.4119 34.6386 14.2406 34.0709 12.8701C33.5032 11.4997 33.3547 9.99168 33.6441 8.53683C33.9335 7.08197 34.6478 5.7456 35.6967 4.6967C36.7456 3.64781 38.082 2.9335 39.5368 2.64411C40.9917 2.35472 42.4997 2.50325 43.8701 3.07091C45.2406 3.63856 46.4119 4.59986 47.236 5.83323C48.0601 7.0666 48.5 8.51664 48.5 10C48.5 11.24 48.2 12.4083 47.6667 13.4392L48.5 17.5L44.4392 16.6667C43.4092 17.1992 42.2392 17.5 41 17.5Z" fill="none" strokeWidth={1.42} transform="translate(-30.7 -0.3)" /></g>,
  'ig-plane': <g transform="translate(-3.98 -0.47) scale(1.338)">
    <path d="M14.976 6.80765C15.4221 6.54474 15.5706 5.97002 15.3076 5.52397C15.0447 5.07791 14.47 4.92944 14.024 5.19235L14.5 6L14.976 6.80765ZM14.5 6L14.024 5.19235L8.16584 8.64516L8.64188 9.45281L9.11791 10.2605L14.976 6.80765L14.5 6Z" fill="currentColor" stroke="none" />
    <path d="M8.23336 9.05267L5.36783 6.24073C4.08955 4.98637 4.9777 2.81323 6.76863 2.81323H17.1097C18.6606 2.81323 19.6213 4.50191 18.8289 5.83509L13.4754 14.8423C12.5592 16.3838 10.2339 16.0337 9.81226 14.2908L8.77647 10.0098C8.68851 9.64627 8.50035 9.31466 8.23336 9.05267Z" fill="none" strokeWidth={1.23} />
  </g>,
  'ig-repost': <g transform="scale(1.16)">
    <path d="M74.0167 4.29999H67.5C66.1167 4.29999 65 5.41665 65 6.79999V11" fill="none" strokeWidth={1.42} transform="translate(-63.3 -0.9)" />
    <path d="M72.6333 7.01667L75.2667 4.38333L72.6333 1.75" fill="none" strokeWidth={1.42} transform="translate(-63.3 -0.9)" />
    <path d="M70.2333 15.7H76.75C78.1333 15.7 79.25 14.5834 79.25 13.2V9" fill="none" strokeWidth={1.42} transform="translate(-63.3 -0.9)" />
    <path d="M71.6167 12.9833L68.9833 15.6167L71.6167 18.25" fill="none" strokeWidth={1.42} transform="translate(-63.3 -0.9)" />
  </g>,
  repost: <><path d="m2 9 3-3 3 3" /><path d="M13 18H7a2 2 0 0 1-2-2V6" /><path d="m22 15-3 3-3-3" /><path d="M11 6h6a2 2 0 0 1 2 2v10" /></>,
  'x-comment': <g transform="translate(1 1.55) scale(1.1)"><path d="M0 7.64406C0 3.42072 3.42454 0 7.64884 0H11.8206C16.1108 0 19.5879 3.47805 19.5879 7.76827C19.5879 10.5966 18.0524 13.1956 15.5786 14.5619L7.88294 18.8235V15.2977H7.81892C3.52869 15.3932 0 11.9438 0 7.64406ZM7.64884 1.91101C4.47942 1.91101 1.91101 4.48133 1.91101 7.64406C1.91101 10.8641 4.55777 13.4535 7.77592 13.3867L8.1113 13.3771H9.79395V15.5748L14.6546 12.8898C16.5188 11.8578 17.6769 9.89906 17.6769 7.76827C17.6769 4.5291 15.055 1.91101 11.8206 1.91101H7.64884Z" fill="currentColor" stroke="none" /></g>,
  'x-retweet': <g transform="scale(1.1429)"><path d="m13.5 13.5 3 3 3-3" /><path d="M9.5 4.5h3a4 4 0 0 1 4 4v8m-9-9-3-3-3 3" /><path d="M11.5 16.5h-3a4 4 0 0 1-4-4v-8" /></g>,
  'x-views': <path d="M4 9v11M8 4v16m4-9v9m4-13v13m4-6v6" />,
  'x-bookmark': <g transform="translate(1.5 1.5) scale(0.041)"><path d="M352 48H160a48 48 0 0 0-48 48v368l144-128 144 128V96a48 48 0 0 0-48-48" fill="currentColor" stroke="none" /></g>,
  'x-share': <g transform="translate(1 4.2) scale(0.8)"><path d="M22 18.5a3.5 3.5 0 1 1-7 0a3.5 3.5 0 0 1 7 0M18.5 20a1.5 1.5 0 1 0 0-3a1.5 1.5 0 0 0 0 3M9 11.5a3.5 3.5 0 1 1-7 0a3.5 3.5 0 0 1 7 0M5.5 13a1.5 1.5 0 1 0 0-3a1.5 1.5 0 0 0 0 3M22 5.5a3.5 3.5 0 1 0-7 0a3.5 3.5 0 0 0 7 0M18.5 4a1.5 1.5 0 1 1 0 3a1.5 1.5 0 0 1 0-3" fill="currentColor" stroke="none" fillRule="evenodd" /><path d="M16.617 18.065a1 1 0 0 0-.388-1.36l-8.243-4.58a1 1 0 0 0-.972 1.75l8.244 4.579a1 1 0 0 0 1.36-.389Zm.115-12.168a1 1 0 0 1-.508 1.32l-8.318 3.697a1 1 0 0 1-.812-1.828l8.318-3.697a1 1 0 0 1 1.32.508" fill="currentColor" stroke="none" fillRule="evenodd" /></g>,
  'bsky-comment': <g transform="translate(-1.401 -2.77) scale(0.042)"><path d="m267.7 576.9-37.8 26.7c-7.3 5.2-16.9 5.8-24.9 1.7S192 593 192 584v-72h-32c-53 0-96-43-96-96V192c0-53 43-96 96-96h320c53 0 96 43 96 96v224c0 53-43 96-96 96H359.6zM332 472.8c8.1-5.7 17.8-8.8 27.7-8.8H480c26.5 0 48-21.5 48-48V192c0-26.5-21.5-48-48-48H160c-26.5 0-48 21.5-48 48v224c0 26.5 21.5 48 48 48h56c10.4 0 19.3 6.6 22.6 15.9c.9 2.5 1.4 5.2 1.4 8.1v49.7c32.7-23.1 63.3-44.7 91.9-64.9z" fill="currentColor" stroke="none" /></g>,
  'bsky-repost': <g transform="translate(-0.542 -0.542) scale(1.194)"><path d="m13.5 13.5 3 3 3-3" /><path d="M9.5 4.5h3a4 4 0 0 1 4 4v8m-9-9-3-3-3 3" /><path d="M11.5 16.5h-3a4 4 0 0 1-4-4v-8" /></g>,
  'bsky-heart': <g transform="translate(-2.252 -2.278) scale(0.056)"><path d="M352.92 80C288 80 256 144 256 144s-32-64-96.92-64c-52.76 0-94.54 44.14-95.08 96.81c-1.1 109.33 86.73 187.08 183 252.42a16 16 0 0 0 18 0c96.26-65.34 184.09-143.09 183-252.42c-.54-52.67-42.32-96.81-95.08-96.81" fill="currentColor" stroke="none" /></g>,
  'bsky-bookmark': <g transform="translate(-1.714 -2.178) scale(1.143)"><path d="M5 6.09A3.09 3.09 0 0 1 8.09 3h7.82A3.09 3.09 0 0 1 19 6.09v13.697c0 1.336-1.597 2.024-2.568 1.107L12 16.71l-4.432 4.185c-.97.918-2.568.229-2.568-1.107V6.091ZM8.09 5A1.09 1.09 0 0 0 7 6.09v12.59l3.954-3.735a1.523 1.523 0 0 1 2.091 0L17 18.68V6.09A1.09 1.09 0 0 0 15.91 5z" fill="currentColor" stroke="none" /></g>,
  'bsky-share': <g transform="translate(1.25 1.25) scale(0.018)"><path d="M754.553 35.03v294.208C487.317 329.246 0 332.178 0 1164.97c55.25-556.9 309.061-560.402 754.553-560.408v321.292L1200 480.407z" fill="currentColor" stroke="none" /></g>,
  /* Threads outline glyphs (user-supplied art, 20-unit boxes), filled
     crescents stay filled, brackets stay stroked; stroke inherits
     currentColor via ChromeIcon. */
  'th-heart': <g transform="translate(2 2)"><path d="M10.5167 17.3417C10.2334 17.4417 9.76669 17.4417 9.48335 17.3417C7.06669 16.5167 1.66669 13.075 1.66669 7.24166C1.66669 4.66666 3.74169 2.58333 6.30002 2.58333C7.81669 2.58333 9.15835 3.31666 10 4.45C10.4282 3.87156 10.9858 3.40143 11.6283 3.07728C12.2709 2.75313 12.9804 2.58396 13.7 2.58333C16.2584 2.58333 18.3334 4.66666 18.3334 7.24166C18.3334 13.075 12.9334 16.5167 10.5167 17.3417Z" fill="none" strokeWidth={1.5} /></g>,
  'th-comment': <g transform="translate(-30 2)"><path d="M41 17.5C39.5166 17.5 38.0666 17.0601 36.8332 16.236C35.5999 15.4119 34.6386 14.2406 34.0709 12.8701C33.5032 11.4997 33.3547 9.99168 33.6441 8.53683C33.9335 7.08197 34.6478 5.7456 35.6967 4.6967C36.7456 3.64781 38.082 2.9335 39.5368 2.64411C40.9917 2.35472 42.4997 2.50325 43.8701 3.07091C45.2406 3.63856 46.4119 4.59986 47.236 5.83323C48.0601 7.0666 48.5 8.51664 48.5 10C48.5 11.24 48.2 12.4083 47.6667 13.4392L48.5 17.5L44.4392 16.6667C43.4092 17.1992 42.2392 17.5 41 17.5Z" fill="none" strokeWidth={1.5} /></g>,
  'th-repost': <g transform="translate(-60 2.1)">
    <path d="M79.1776 7.70637C79.3125 8.09802 79.7393 8.30619 80.1309 8.17134C80.5226 8.03648 80.7308 7.60967 80.5959 7.21802L79.8868 7.4622L79.1776 7.70637ZM64.9765 7.42151L65.6843 7.66955C66.041 6.65182 66.6235 5.72807 67.3881 4.9676L66.8592 4.43582L66.3303 3.90405C65.4051 4.82423 64.7003 5.94199 64.2687 7.17347L64.9765 7.42151ZM66.8592 4.43582L67.3881 4.9676C68.1527 4.20713 69.0796 3.62968 70.0993 3.27858L69.8551 2.56944L69.611 1.8603C68.3771 2.28514 67.2556 2.98386 66.3303 3.90405L66.8592 4.43582ZM69.8551 2.56944L70.0993 3.27858C71.8903 2.66188 73.853 2.78192 75.5555 3.6123L75.8843 2.9382L76.213 2.26411C74.153 1.25934 71.7781 1.11409 69.611 1.8603L69.8551 2.56944ZM75.8843 2.9382L75.5555 3.6123C77.258 4.44267 78.5609 5.91535 79.1776 7.70637L79.8868 7.4622L80.5959 7.21802C79.8497 5.05085 78.2731 3.26887 76.213 2.26411L75.8843 2.9382Z" fill="currentColor" stroke="none" />
    <path d="M64.2687 12.8742C64.1317 12.4833 64.3376 12.0554 64.7285 11.9184C65.1194 11.7814 65.5473 11.9873 65.6843 12.3782L64.9765 12.6262L64.2687 12.8742ZM64.9765 12.6262L65.6843 12.3782C66.041 13.3959 66.6235 14.3196 67.3881 15.0801L66.8592 15.6119L66.3303 16.1437C65.4051 15.2235 64.7003 14.1057 64.2687 12.8742L64.9765 12.6262ZM66.8592 15.6119L67.3881 15.0801C68.1527 15.8406 69.0796 16.418 70.0993 16.7691L69.8551 17.4783L69.611 18.1874C68.3771 17.7626 67.2556 17.0639 66.3303 16.1437L66.8592 15.6119ZM69.8551 17.4783L70.0993 16.7691C71.8903 17.3858 73.853 17.2658 75.5555 16.4354L75.8843 17.1095L76.213 17.7836C74.153 18.7884 71.7781 18.9336 69.611 18.1874L69.8551 17.4783ZM75.8843 17.1095L75.5555 16.4354C77.258 15.605 78.5609 14.1324 79.1776 12.3413L79.8868 12.5855L80.5959 12.8297C79.8497 14.9969 78.2731 16.7788 76.213 17.7836L75.8843 17.1095Z" fill="currentColor" stroke="none" />
    <path d="M63.8621 3.99999V7.72409H67.5862" fill="none" strokeWidth={1.5} />
    <path d="M81.0011 16.0477V12.3236H77.277" fill="none" strokeWidth={1.5} />
  </g>,
  'th-send': <g transform="translate(-3.06 2.43) scale(1.188 1.1)">
    <path d="M7.50768 8.50735L18.7714 8.71422" fill="none" strokeWidth={1.3} />
    <path d="M7.39229 8.09433L5.95051 2.90982C5.59064 1.61573 6.98243 0.537292 8.14567 1.20889L18.9219 7.43054C19.9292 8.01212 19.92 9.46923 18.9054 10.038L7.92819 16.1917C6.75508 16.8493 5.37603 15.75 5.75571 14.4598L7.38611 8.91969C7.46531 8.65056 7.46745 8.36462 7.39229 8.09433Z" fill="none" strokeWidth={1.3} />
  </g>,
  'ig-bookmark': <g transform="translate(2.14 1) scale(0.043)"><path d="M32.256 0h394.488c8.895 0 16.963 3.629 22.795 9.462C455.371 15.294 459 23.394 459 32.256v455.929c0 13.074-10.611 23.685-23.686 23.685-7.022 0-13.341-3.07-17.683-7.93L230.124 330.422 39.692 505.576c-9.599 8.838-24.56 8.214-33.398-1.385a23.513 23.513 0 01-6.237-16.006L0 32.256C0 23.459 3.629 15.391 9.461 9.55l.089-.088C15.415 3.621 23.467 0 32.256 0zm379.373 47.371H47.371v386.914l166.746-153.364c8.992-8.198 22.933-8.319 32.013.089l165.499 153.146V47.371z" fill="currentColor" stroke="none" fillRule="nonzero" /></g>,
  chat: <path d="M4 6.5A3.5 3.5 0 0 1 7.5 3h9A3.5 3.5 0 0 1 20 6.5v6a3.5 3.5 0 0 1-3.5 3.5H9l-5 4V6.5Z" />,
  undo: <path d="M8 5 4 9l4 4M4 9h9a7 7 0 0 1 0 14h-2" />,
  redo: <path d="m16 5 4 4-4 4M20 9h-9a7 7 0 0 0 0 14h2" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></>,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />,
  check: <><circle cx="12" cy="12" r="9" fill="#1D9BF0" stroke="none" /><path d="m8.5 12.2 2.4 2.4 4.6-5" stroke="#fff" strokeWidth={2} /></>,
  ghost: <path d="M12 3C7.5 3 5 6.5 5 10v9l2.6-1.6 2.2 1.6 2.2-1.6 2.2 1.6 2.2-1.6L19 19v-9c0-3.5-2.5-7-7-7ZM9 11.5h.01M15 11.5h.01" />,
};

export function ChromeIcon({ name, size, color }: { name: string; size: number; color: string }) {
  // display:block: an inline svg sits on the text baseline with descender
  // space under the glyph, so the visible mark rides high inside its box and
  // no parent alignItems:center can truly center it. Block + no-shrink keeps
  // every header/footer row optically aligned.
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ color, display: 'block', flexShrink: 0 }} aria-hidden="true">
      {ICON_PATHS[name] ?? null}
    </svg>
  );
}

/* -------------------------------- blocks ------------------------------- */

/** Outer wrapper honouring per-block width % + alignment (width math inside
 *  keeps using the full content width so text scale stays predictable). */
export function BlockView(props: { block: ContentBlock; width: number; font: FontId; zoom?: number; cell?: number; unit?: number }) {
  const { block, width } = props;
  const st = block.style;
  const k = width / 340;
  // Free placement is in canvas design units (unit = canvas px per unit).
  const place = placeCss(st, props.unit ?? k);
  const zoom = (props.zoom ?? 1) * (st?.scale != null ? Math.min(2.5, Math.max(0.5, st.scale)) : 1);
  // Box fill: padded, rounded panel behind the block.
  const boxed = st?.boxBg ? { backgroundColor: st.boxBg, borderRadius: 10 * k, padding: 10 * k } : null;
  const pct = st?.width != null ? Math.min(1, Math.max(0.2, st.width)) : 1;
  // cell = the width the frame really gets, so a square image stays square
  // at 50% (mobile gets this from aspectRatio).
  const inner = <BlockInner {...props} zoom={zoom} cell={props.cell ?? pct} boxPad={boxed ? 20 * k : 0} />;
  const body = boxed ? <div style={boxed}>{inner}</div> : inner;
  // Inside a multi-block row the row wrapper owns the width.
  if (props.cell != null) return <div data-block-id={block.id} style={place}>{body}</div>;
  const align = st?.align ?? 'left';
  if (pct >= 1 && align === 'left') return <div data-block-id={block.id} style={place}>{body}</div>;
  return (
    <div
      data-block-id={block.id}
      style={{
        ...place,
        width: `${pct * 100}%`,
        marginRight: align === 'left' ? 'auto' : align === 'center' ? 'auto' : 0,
        marginLeft: align === 'right' ? 'auto' : align === 'center' ? 'auto' : 0,
      }}
    >
      {body}
    </div>
  );
}

/** `cell` = fraction of the content width the block really gets (rows);
 *  only the image frame uses it, so text scale stays predictable. */
function BlockInner({ block, width, font, zoom = 1, cell = 1, boxPad = 0 }: { block: ContentBlock; width: number; font: FontId; zoom?: number; cell?: number; boxPad?: number }) {  const tc = block.textColor ?? '#111111';
  const w = width;
  const k = w / 340;
  const sz = (base: number, f: number) => Math.max(base * k, w * f) * zoom;
  const hair = Math.max(0.5, w / 340);
  // List rhythm scales with the block, so a 240% block keeps its markers,
  // gaps and spacing in proportion to its text. Mirrors mobile ContentBlockView.
  const gap = Math.max(6 * k, w * 0.02) * zoom;
  const rowGap = Math.max(4 * k, w * 0.015) * zoom;
  const bodyFs = sz(11, 0.038);
  const bodyLh = bodyFs * 1.36;
  const heading = block.heading ? (
    <p style={{ ...ff(font, true), fontSize: sz(12, 0.045), color: tc, margin: `0 0 ${rowGap}px` }}>{block.heading}</p>
  ) : null;

  if (block.type === 'free') {
    return (
      <div>
        {heading}
        {(block.items ?? []).map((line, i) => (
          <p key={i} style={{ ...ff(font), fontSize: sz(11, 0.038), color: tc, lineHeight: 1.36, margin: 0 }}>{line || '\u00A0'}</p>
        ))}
      </div>
    );
  }
  if (block.type === 'bullets') {
    return (
      <div>
        {heading}
        {(block.items ?? []).map((line, i) => (
          <div key={i} style={{ display: 'flex', gap, marginBottom: rowGap }}>
            {/* Dot centred on the first line at any size. */}
            <span style={{ width: gap, height: gap, borderRadius: gap / 2, backgroundColor: tc, marginTop: (bodyLh - gap) / 2, flexShrink: 0 }} />
            <p style={{ ...ff(font), fontSize: bodyFs, color: tc, flex: 1, minWidth: 0, lineHeight: `${bodyLh}px`, margin: 0, overflowWrap: 'anywhere' }}>{line}</p>
          </div>
        ))}
      </div>
    );
  }
  if (block.type === 'numbered') {
    return (
      <div>
        {heading}
        {(block.items ?? []).map((line, i) => (
          <div key={i} style={{ display: 'flex', gap, marginBottom: rowGap }}>
            <span
              style={{
                width: Math.max(16 * k, w * 0.045) * zoom, height: Math.max(16 * k, w * 0.045) * zoom,
                borderRadius: '50%', borderWidth: hair * 1.5 * zoom, borderStyle: 'solid', borderColor: tc,
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                marginTop: Math.max(0, (bodyLh - Math.max(16 * k, w * 0.045) * zoom) / 2),
                ...ff(font, true), fontSize: sz(9, 0.028), color: tc, boxSizing: 'border-box',
              }}
            >
              {i + 1}
            </span>
            <p style={{ ...ff(font), fontSize: bodyFs, color: tc, flex: 1, minWidth: 0, lineHeight: `${bodyLh}px`, margin: 0, overflowWrap: 'anywhere' }}>{line}</p>
          </div>
        ))}
      </div>
    );
  }
  if (block.type === 'table') {
    const rows = block.table ?? [['', '']];
    const st = block.style;
    const ts = st?.tableScale != null ? Math.min(1.6, Math.max(0.6, st.tableScale)) : 1;
    const colW = st?.tableColWidths;
    const headerBg = st?.tableHeaderBg ?? true;
    const zebra = st?.tableZebra ?? false;
    return (
      <div>
        {heading}
        <div style={{ borderWidth: hair, borderStyle: 'solid', borderColor: `${tc}44`, borderRadius: Math.max(6 * k, w * 0.015), overflow: 'hidden' }}>
          {rows.map((row, ri) => (
            <div
              key={ri}
              style={{ display: 'flex', backgroundColor: ri === 0 && headerBg ? `${tc}14` : zebra && ri % 2 === 1 ? `${tc}0A` : 'transparent' }}
            >
              {row.map((cell, ci) => (
                <p
                  key={ci}
                  style={{ ...ff(font, ri === 0), flex: colW?.[ci] ?? 1, fontSize: sz(9 * ts, 0.028 * ts), padding: Math.max(4 * k * ts, w * 0.012 * ts), color: tc, margin: 0, borderLeftWidth: ci > 0 ? hair : 0, borderLeftStyle: 'solid', borderLeftColor: `${tc}22` }}
                >
                  {cell}
                </p>
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (block.type === 'image') {
    const st = block.style;
    const asp = block.imageAspect ?? (block.imageH !== undefined ? 'custom' : 'wide');
    const frameW = w * cell - boxPad;
    const frameH = asp === 'custom' ? (block.imageH ?? 140) * k : asp === 'square' ? frameW : (frameW * 9) / 16;
    const fit = st?.imageFit ?? 'cover';
    const radius = st?.imageRadius != null ? Math.min(0.5, Math.max(0, st.imageRadius)) * w : 8 * k;
    const focus = block.imageFocus ?? 4;
    const fx = (focus % 3) - 1;
    const fy = Math.floor(focus / 3) - 1;
    // Manual crop wins over the focal preset. v2 crops lay the photo out in
    // exact px (lib/studio/crop.ts); legacy ones keep their old zoom + pan.
    // Mirrors mobile ContentBlockView, keep in sync.
    const crop = block.imageCrop;
    const zoom = Math.min(3, Math.max(1, crop?.zoom ?? 1));
    // Exact design px on both axes (capped at the cell): AutoFit widens the
    // body when it scales a card down, and a 100%-wide frame would stretch
    // there, a square turning wide. Same in mobile ContentBlockView.
    // Centred, so a widened body doesn't leave the photo hugging one side.
    const frameBox: React.CSSProperties = { width: frameW, maxWidth: '100%', height: frameH, marginLeft: 'auto', marginRight: 'auto' };
    return (
      <div>
        {heading}
        {block.imageUri ? (
          <div style={{ ...frameBox, overflow: 'hidden', borderRadius: radius, position: 'relative', backgroundColor: '#00000010' }}>
            {isCropV2(crop) ? (
              <CroppedImg src={block.imageUri} crop={crop} guess={{ w: frameW, h: frameH }} />
            ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={block.imageUri}
              alt=""
              style={
                crop
                  ? {
                      position: 'absolute', display: 'block',
                      width: `${zoom * 100}%`, height: `${zoom * 100}%`, objectFit: 'cover',
                      // (x-1) mapping: x=-1 shows the left edge, x=+1 the right,
                      // x=0 centered, always full frame coverage.
                      left: `${(crop.x - 1) * (zoom - 1) * 50}%`, top: `${(crop.y - 1) * (zoom - 1) * 50}%`,
                    }
                  : {
                      position: 'absolute', width: fx !== 0 || fy !== 0 ? '140%' : '100%', height: fx !== 0 || fy !== 0 ? '140%' : '100%',
                      objectFit: fit,
                      left: fx === 0 ? '0' : fx > 0 ? 'auto' : '-40%', right: fx > 0 ? '-40%' : 'auto',
                      top: fy === 0 ? '0' : fy > 0 ? 'auto' : '-40%', bottom: fy > 0 ? '-40%' : 'auto',
                    }
              }
            />
            )}
          </div>
        ) : (
          <div style={{ ...frameBox, borderRadius: radius, borderWidth: hair, borderStyle: 'dashed', borderColor: `${tc}66`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <p style={{ ...ff(font), fontSize: sz(10, 0.03), color: `${tc}99`, margin: 0 }}>No image yet. Pick one in the editor</p>
          </div>
        )}
      </div>
    );
  }
  if (block.type === 'bar' || block.type === 'pie' || block.type === 'vbar') {
    return (
      <div>
        {heading}
        <ChartBlock block={block} w={w} font={font} zoom={zoom} />
      </div>
    );
  }
  return null;
}

export function ChartBlock({ block, w, font, zoom = 1 }: { block: ContentBlock; w: number; font: FontId; zoom?: number }) {
  const k = w / 340;
  const sz = (base: number, f: number) => Math.max(base * k, w * f) * zoom;
  const txt = (base: number) => sz(base, 0.032);
  const st = block.style;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  // chartVariant re-aims the block at any renderer (bar=vbar→horizontal,
  // etc.); absent = the block type's own default.
  const variant = st?.chartVariant ?? (block.type === 'bar' ? 'hbar' : block.type);
  const showV = st?.chartShowValues ?? true;
  const showL = st?.chartShowLabels ?? true;
  const valPos = st?.chartValuePos ?? 'out';
  const labPos = st?.chartLabelPos ?? 'out';
  const barImg = st?.chartBarImg ?? 'none';
  const barImgPos = st?.chartBarImgPos ?? 'middle';
  const labelImg = st?.chartLabelImg ?? true;
  const imgScale = st?.chartLabelImgSize != null ? clamp(st.chartLabelImgSize, 0.5, 2) : 1;
  if (variant === 'hbar') {
    const data = block.chart ?? [];
    const total = data.reduce((a, b) => a + b.value, 0) || 1;
    const t = st?.chartThickness != null ? clamp(st.chartThickness, 0.25, 1.6) : 1;
    const barH = Math.max(6 * k, w * 0.03) * t;
    const rad = st?.chartRadius != null ? clamp(st.chartRadius, 0, 1) * barH * 0.6 : 6 * k;
    const inked = (c: string) => (luminance(c) < 0.55 ? '#ffffff' : '#111111');
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: Math.max(4 * k, w * 0.02) }}>
        {data.map((d, i) => {
          const fill = d.color ?? DATA[i % DATA.length];
          const pct = Math.max(0, d.value / total) * 100;
          const outsideL = showL && labPos === 'out';
          const outsideV = showV && valPos === 'out';
          return (
            <div key={i}>
              {outsideL || outsideV ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: Math.max(6 * k, w * 0.02) }}>
                  {outsideL ? (
                    <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: Math.max(2 * k, w * 0.01), flex: 1, minWidth: 0 }}>
                      {labelImg && d.img ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={d.img} alt="" style={{ width: Math.max(14 * k, w * 0.052) * imgScale, height: Math.max(14 * k, w * 0.052) * imgScale, borderRadius: Math.max(4 * k, w * 0.015) * imgScale, objectFit: 'cover', flexShrink: 0 }} />
                      ) : null}
                      <p style={{ ...ff(font, true), fontSize: txt(8), color: block.textColor ?? '#111', margin: 0, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.label}</p>
                    </span>
                  ) : null}
                  {outsideV ? <p style={{ ...ff(font), fontSize: txt(8), color: block.textColor ?? '#111', margin: 0 }}>{d.value}</p> : null}
                </div>
              ) : null}
              <div style={{ height: barH, backgroundColor: '#00000015', borderRadius: rad, overflow: 'hidden', position: 'relative' }}>
                <div style={{ position: 'relative', width: `${pct}%`, height: barH, backgroundColor: fill, borderRadius: rad, overflow: 'hidden' }}>
                  {barImg === 'fill' && d.img ? <img src={d.img} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} /> : null}
                  {barImg === 'tile' && d.img ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={d.img}
                      alt=""
                      style={{
                        position: 'absolute',
                        [barImgPos === 'top' ? 'left' : barImgPos === 'bottom' ? 'right' : 'left']: Math.max(3 * k, w * 0.012),
                        ...(barImgPos === 'middle' ? { left: Math.max(3 * k, w * 0.012) } : {}),
                        top: '50%',
                        transform: 'translateY(-50%)',
                        width: barH * 0.68,
                        height: barH * 0.68,
                        borderRadius: barH * 0.34,
                        objectFit: 'cover',
                      }}
                    />
                  ) : null}
                  {showV && valPos === 'in' ? (
                    <p style={{ position: 'absolute', right: Math.max(4 * k, w * 0.016), top: 0, bottom: 0, display: 'flex', alignItems: 'center', margin: 0, ...ff(font, true), fontSize: txt(8), color: d.img && barImg === 'fill' ? '#ffffff' : inked(fill), textShadow: d.img && barImg === 'fill' ? '0 1px 3px rgba(0,0,0,0.6)' : 'none' }}>{d.value}</p>
                  ) : null}
                  {showL && labPos === 'in' ? (
                    <p style={{ position: 'absolute', left: Math.max(4 * k, w * 0.016), top: 0, bottom: 0, display: 'flex', alignItems: 'center', maxWidth: '70%', margin: 0, ...ff(font, true), fontSize: txt(8), color: d.img && barImg === 'fill' ? '#ffffff' : inked(fill), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: d.img && barImg === 'fill' ? '0 1px 3px rgba(0,0,0,0.6)' : 'none' }}>{d.label}</p>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }
  if (variant === 'pie') {
    const data = block.chart ?? [];
    const total = data.reduce((a, b) => a + Math.max(0, b.value), 0) || 1;
    const R = Math.max(20 * k, w * 0.15);
    const SW = R * (st?.chartThickness != null ? clamp(st.chartThickness, 0.15, 0.8) : 0.35);
    const VB = (R + SW / 2 + 2) * 2;
    const CC = VB / 2;
    const C = 2 * Math.PI * R;
    let acc = 0;
    const legend = st?.chartLegend ?? 'right';
    const wheel = (
      <svg width={VB} height={VB} viewBox={`0 0 ${VB} ${VB}`} style={legend === 'bottom' ? { display: 'block', margin: '0 auto' } : { display: 'block', flexShrink: 0 }}>
        <circle cx={CC} cy={CC} r={R} stroke="#00000015" strokeWidth={SW} fill="none" />
        {data.map((d, i) => {
          const frac = Math.max(0, d.value) / total;
          const dash = frac * C;
          const off = -acc * C;
          acc += frac;
          return <circle key={i} cx={CC} cy={CC} r={R} stroke={d.color ?? DATA[i % DATA.length]} strokeWidth={SW} fill="none" strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={off} transform={`rotate(-90 ${CC} ${CC})`} />;
        })}
      </svg>
    );
    const legendRows = legend === 'none' ? null : (
      <div style={{ flex: legend === 'bottom' ? undefined : 1, width: legend === 'bottom' ? '100%' : undefined, display: 'flex', flexDirection: 'column', gap: Math.max(3 * k, w * 0.015) }}>
        {data.map((d, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: Math.max(4 * k, w * 0.02) }}>
            {labelImg && d.img ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={d.img} alt="" style={{ width: Math.max(14 * k, w * 0.05) * imgScale, height: Math.max(14 * k, w * 0.05) * imgScale, borderRadius: Math.max(4 * k, w * 0.014) * imgScale, objectFit: 'cover', flexShrink: 0 }} />
            ) : (
              <span style={{ width: Math.max(8 * k, w * 0.025), height: Math.max(8 * k, w * 0.025), borderRadius: Math.max(4 * k, w * 0.0125), backgroundColor: d.color ?? DATA[i % DATA.length], flexShrink: 0 }} />
            )}
            <p style={{ ...ff(font), fontSize: sz(10, 0.03), color: block.textColor ?? '#111', flex: 1, margin: 0 }}>{d.label}</p>
            <p style={{ ...ff(font, true), fontSize: sz(10, 0.03), color: block.textColor ?? '#111', margin: 0 }}>{Math.round((Math.max(0, d.value) / total) * 100)}%</p>
          </div>
        ))}
      </div>
    );
    if (legend === 'bottom')
      return <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: Math.max(8 * k, w * 0.04) }}>{wheel}{legendRows}</div>;
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: Math.max(8 * k, w * 0.04) }}>
        {wheel}
        {legendRows}
      </div>
    );
  }
  // vbar
  const data = block.chart ?? [];
  const total = data.reduce((a, b) => a + Math.max(0, b.value), 0) || 1;
  const t = st?.chartThickness != null ? clamp(st.chartThickness, 0.25, 1) : 1;
  const maxH = Math.max(80 * k, w * 0.35) * (st?.chartHeight != null ? clamp(st.chartHeight, 0.4, 1.6) : 1);
  const rad = st?.chartRadius != null ? clamp(st.chartRadius, 0, 1) * 12 * k : 6 * k;
  const inked = (c: string) => (luminance(c) < 0.55 ? '#ffffff' : '#111111');
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: Math.max(6 * k, w * 0.03) }}>
      {data.map((d, i) => {
        const h = Math.max(2 * k, (Math.max(0, d.value) / total) * maxH);
        const fill = d.color ?? DATA[i % DATA.length];
        const ink = inked(fill);
        return (
          <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 * k }}>
            {showV && valPos === 'out' ? <p style={{ ...ff(font, true), fontSize: txt(8), color: block.textColor ?? '#111', margin: 0 }}>{d.value}</p> : null}
            <div style={{ height: maxH, display: 'flex', alignItems: 'flex-end', width: '100%', justifyContent: 'center' }}>
              <div style={{ position: 'relative', height: h, width: `${t * 100}%`, backgroundColor: fill, borderRadius: rad, overflow: 'hidden' }}>
                {barImg === 'fill' && d.img ? <img src={d.img} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} /> : null}
                {barImg === 'tile' && d.img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={d.img}
                    alt=""
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      margin: '0 auto',
                      width: Math.max(10 * k, w * 0.05),
                      height: Math.max(10 * k, w * 0.05),
                      borderRadius: Math.max(3 * k, w * 0.014),
                      objectFit: 'cover',
                      ...(barImgPos === 'top'
                        ? { top: Math.max(2 * k, w * 0.01) }
                        : barImgPos === 'bottom'
                          ? { bottom: Math.max(2 * k, w * 0.01) }
                          : { top: '50%', transform: 'translateY(-50%)' }),
                    }}
                  />
                ) : null}
                {showV && valPos === 'in' ? (
                  <p style={{ position: 'absolute', top: Math.max(2 * k, w * 0.012), left: 0, right: 0, textAlign: 'center', margin: 0, ...ff(font, true), fontSize: txt(8), color: d.img && barImg === 'fill' ? '#ffffff' : ink, textShadow: d.img && barImg === 'fill' ? '0 1px 3px rgba(0,0,0,0.6)' : 'none' }}>{d.value}</p>
                ) : null}
                {showL && labPos === 'in' ? (
                  <p style={{ position: 'absolute', bottom: Math.max(2 * k, w * 0.012), left: 0, right: 0, textAlign: 'center', margin: 0, ...ff(font), fontSize: txt(8), color: d.img && barImg === 'fill' ? '#ffffff' : ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: d.img && barImg === 'fill' ? '0 1px 3px rgba(0,0,0,0.6)' : 'none' }}>{d.label}</p>
                ) : null}
              </div>
            </div>
            {showL && labPos === 'out' ? (
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: Math.max(2 * k, w * 0.01), maxWidth: '100%', minWidth: 0 }}>
                {labelImg && d.img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={d.img} alt="" style={{ width: Math.max(16 * k, w * 0.06) * imgScale, height: Math.max(16 * k, w * 0.06) * imgScale, borderRadius: Math.max(4 * k, w * 0.016) * imgScale, objectFit: 'cover', flexShrink: 0 }} />
                ) : null}
                <p style={{ ...ff(font), fontSize: txt(8), color: block.textColor ?? '#111', margin: 0, maxWidth: '100%', textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.label}</p>
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
