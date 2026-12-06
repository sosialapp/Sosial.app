'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

/**
 * AI credit meter under the AI Generate boxes: what is left this month, what
 * the next run will cost, and a nudge to Billing when it would not fit.
 *
 * Reads /api/billing/ai-usage, and re-reads whenever a panel announces a
 * finished generation with notifyAiUsed(), so the number moves right after
 * the credits are spent.
 */

const EVENT = 'sosial:ai-used';

/** Call after a generation finishes (success or failure: failed runs are free,
 *  re-reading just confirms that). */
export function notifyAiUsed(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

interface AiUsage {
  used: number;
  limit: number | null;
  remaining: number | null;
}

export default function AiUsageMeter({ cost }: { cost: number }) {
  const t = useMessages();
  const [u, setU] = useState<AiUsage | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/billing/ai-usage', { cache: 'no-store' });
      if (!res.ok) return;
      // Accept only a well-formed answer: the landing demo (and any odd proxy)
      // can answer with another shape, and a missing number must hide the
      // meter, not crash the panel around it.
      const j = (await res.json().catch(() => null)) as Partial<AiUsage> | null;
      const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
      if (!j || !num(j.used) || !(j.limit === null || num(j.limit)) || !(j.remaining === null || num(j.remaining))) return;
      setU({ used: j.used!, limit: j.limit ?? null, remaining: j.remaining ?? null });
    } catch {
      /* the meter is a hint; the server still enforces the limit */
    }
  }, []);

  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Credits are booked when the edge function finishes; a short delay lets
    // the counter land before we re-read.
    const onUsed = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 1200);
    };
    window.addEventListener(EVENT, onUsed);
    window.addEventListener('focus', onUsed);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener(EVENT, onUsed);
      window.removeEventListener('focus', onUsed);
    };
  }, [load]);

  if (!u) return <div className="h-5" aria-hidden="true" />;

  const unlimited = u.limit === null;
  const left = u.remaining ?? 0;
  const pctLeft = unlimited || !u.limit ? 100 : Math.max(0, Math.min(100, Math.round((left / u.limit) * 100)));
  const short = !unlimited && cost > left;
  const low = !unlimited && pctLeft <= 10;

  return (
    <div className="space-y-1" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex min-w-0 items-center gap-2 font-semibold text-soft tabular-nums">
          <UsageRing pct={pctLeft} low={low} label={t('blAiCredits')} />
          <span className="truncate">
            {unlimited
              ? fill(t('aiUsageUnlimited'), { used: u.used.toLocaleString() })
              : fill(t('aiUsageLeft'), { left: left.toLocaleString(), limit: u.limit!.toLocaleString() })}
          </span>
        </span>
        <span className={`shrink-0 tabular-nums ${short ? 'font-semibold text-[#9F2F2D] dark:text-[#F2A8A8]' : 'text-muted'}`}>
          {fill(t('aiUsageRun'), { n: cost })}
        </span>
      </div>
      {short ? (
        <p className="text-xs text-[#9F2F2D] dark:text-[#F2A8A8]">
          {t('aiUsageShort')}{' '}
          <Link href="/billing#change-plan" className="font-bold underline">
            {t('aiUsageMore')}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** Small ring: the coloured arc is the share of credits LEFT (full on unlimited). */
function UsageRing({ pct, low, label }: { pct: number; low: boolean; label: string }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return (
    <svg
      viewBox="0 0 18 18"
      className="h-4 w-4 flex-none -rotate-90"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <circle cx="9" cy="9" r={r} fill="none" strokeWidth="2.5" className="stroke-line" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - pct / 100)}
        className={`transition-[stroke-dashoffset] duration-500 ${low ? 'stroke-[#D64545]' : 'stroke-bolt'}`}
      />
    </svg>
  );
}
