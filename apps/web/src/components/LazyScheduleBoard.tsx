'use client';

import dynamic from 'next/dynamic';

/**
 * The dashboard's week board, split out of the page's first JavaScript.
 * ScheduleXBoard pulls in the whole Schedule-X calendar, its CSS and the
 * Temporal polyfill even for the mini variant, so the dashboard loads its own
 * code first and this card's code after. Still server-rendered: the board
 * shows at once, it just becomes interactive a moment later.
 */
const LazyScheduleBoard = dynamic(() => import('@/components/ScheduleXBoard'), {
  loading: () => <div className="h-72 animate-pulse rounded-xl bg-surface" aria-hidden="true" />,
});

export default LazyScheduleBoard;
