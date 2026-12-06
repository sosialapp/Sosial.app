'use client';

import dynamic from 'next/dynamic';

/** The dashboard's chart card, split out of the first load: Recharts is heavy
 *  and the chart only measures itself in the browser anyway. */
const LazyAnalyticsCard = dynamic(() => import('@/components/AnalyticsCard'), {
  loading: () => <div className="h-64 animate-pulse rounded-2xl bg-surface" aria-hidden="true" />,
});

export default LazyAnalyticsCard;
