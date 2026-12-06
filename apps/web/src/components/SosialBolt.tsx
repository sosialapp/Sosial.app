'use client';

import { useId, type CSSProperties } from 'react';

/**
 * The Sosial bolt, drawn from the logo's vector (public/brand/sosial-bolt.svg):
 * its real shape and colours, at any size. Each copy gets its own gradient
 * ids (SVG ids are page-wide, and a gallery of page previews shows many).
 */
const BOLT = 'M210.01 2.23A9.20 9.20 0 0 1 224.09 13.60L150.33 148.91A1.30 1.30 0 0 0 151.47 150.83L244.93 150.83A15.67 15.67 0 0 1 255.53 178.05L52.78 364.13A10.47 10.47 0 0 1 36.42 351.55L113.47 204.49A1.89 1.89 0 0 0 111.79 201.72L12.81 201.72A12.81 12.81 0 0 1 4.45 179.20Z';

export default function SosialBolt({ className, style }: { className?: string; style?: CSSProperties }) {
  const id = `sb${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const face = `${id}-face`;
  const top = `${id}-fold-top`;
  const bottom = `${id}-fold-bottom`;
  const clip = `${id}-clip`;
  return (
    <svg viewBox="0 0 260.6 366.89" className={className} style={style} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={face} gradientUnits="userSpaceOnUse" x1="185.47" y1="237.92" x2="80.15" y2="119.73">
          <stop offset="0" stopColor="#FDBE01" />
          <stop offset="1" stopColor="#FDEA0C" />
        </linearGradient>
        <linearGradient id={top} gradientUnits="userSpaceOnUse" x1="156.08" y1="149.58" x2="171.99" y2="13.93">
          <stop offset="0" stopColor="#FDB101" />
          <stop offset="1" stopColor="#FDDD03" />
        </linearGradient>
        <linearGradient id={bottom} gradientUnits="userSpaceOnUse" x1="131.77" y1="247.05" x2="22.03" y2="329.07">
          <stop offset="0" stopColor="#FCAD01" />
          <stop offset="1" stopColor="#FDDE04" />
        </linearGradient>
        <clipPath id={clip}>
          <path d={BOLT} />
        </clipPath>
      </defs>
      <path d={BOLT} fill={`url(#${face})`} />
      <g clipPath={`url(#${clip})`}>
        <path d="M248.23 -30.68L149.28 150.82L125.82 150.82A8.67 8.67 0 0 1 118.95 136.85Z" fill={`url(#${top})`} />
        <path d="M8.57 404.71L114.92 201.72L132.13 201.72A14.97 14.97 0 0 1 144.07 225.73Z" fill={`url(#${bottom})`} />
      </g>
    </svg>
  );
}
