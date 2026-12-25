'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { Lock } from '@/components/icons';
import { freePlanStage, NO_FREE_LIMITS, parseFreePlan, resetLabel, type FreePlanStatus } from '@/lib/freePlan';
import { useLocale, useT } from '@/lib/i18n/client';
import { freePlanMessages } from '@/lib/i18n/freePlan';
import { fill } from '@/lib/i18n/locales';

const PLANS_HREF = '/billing#change-plan';

/** The Free plan limits on this team; re-read when the tab comes back and when `refreshKey` changes. */
export function useFreePlan(refreshKey?: unknown): FreePlanStatus & { trial: boolean } {
  const [s, setS] = useState<FreePlanStatus & { trial: boolean }>({ ...NO_FREE_LIMITS, trial: false });
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/billing/free-plan', { cache: 'no-store' });
        if (!res.ok) return;
        const j = (await res.json()) as { trial?: unknown };
        if (alive) setS({ ...parseFreePlan(j), trial: j?.trial === true });
      } catch {
        /* a hint only; the server still enforces the limit */
      }
    };
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshKey]);
  return s;
}

/** "14 of 20 free posts used this month". Renders nothing when the limit does not apply. */
export function FreePostsMeter({ className = '', refreshKey }: { className?: string; refreshKey?: unknown }) {
  const s = useFreePlan(refreshKey);
  return <FreePostsCard status={s} trial={s.trial} className={className} />;
}

export function FreePostsCard({ status: s, trial, className = '' }: { status: FreePlanStatus; trial: boolean; className?: string }) {
  const t = useT(freePlanMessages);
  const locale = useLocale();
  if (!s.active) return null;
  const stage = freePlanStage(s);
  const date = resetLabel(s.resetsOn, locale);
  const note =
    stage === 'full'
      ? fill(t('fuFull'), { date })
      : stage === 'near'
        ? fill(t('fuNear'), { n: s.limit - s.used, date })
        : fill(t('fuNote'), { date });
  return (
    <section className={`flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border border-line bg-card px-4 py-3.5 ${className}`}>
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-sm font-bold text-ink">{fill(t('fuTitle'), { used: Math.min(s.used, s.limit), limit: s.limit })}</p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line" aria-hidden="true">
          <div
            className={`h-full rounded-full ${stage === 'full' ? 'bg-[#D64545]' : stage === 'near' ? 'bg-[#E5A400]' : 'bg-ink'}`}
            style={{ width: `${Math.min(100, (s.used / s.limit) * 100)}%` }}
          />
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">{note}</p>
      </div>
      <Link href={PLANS_HREF} className={`btn btn-sm shrink-0 ${stage === 'ok' ? 'btn-ghost' : 'btn-bolt'}`}>
        {stage !== 'ok' && trial ? t('fuTrial') : t('fuPlans')}
      </Link>
    </section>
  );
}

/** One line with a lock and a link to the plans, for a tool the Free plan does not include. */
export function PaidToolNote({ text, className = '' }: { text: 'flThread' | 'flOne' | 'flRange'; className?: string }) {
  const t = useT(freePlanMessages);
  return (
    <p className={`flex items-start gap-1.5 text-xs leading-relaxed text-muted ${className}`}>
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {t(text)}{' '}
        <Link href={PLANS_HREF} className="font-bold text-ink underline">
          {t('fuPlans')}
        </Link>
      </span>
    </p>
  );
}

/** Blurs the person's own numbers behind an offer when `locked`; otherwise just the children. */
export function PaidAnalytics({ locked, children }: { locked: boolean; children: ReactNode }) {
  const t = useT(freePlanMessages);
  if (!locked) return <>{children}</>;
  return (
    <div className="relative mt-4 min-h-64 overflow-hidden rounded-2xl">
      <div inert aria-hidden="true" className="pointer-events-none max-h-[420px] select-none overflow-hidden opacity-70 blur-[7px]">
        {children}
      </div>
      <div className="absolute inset-0 grid place-items-center p-4">
        <div className="max-w-sm rounded-2xl border border-line bg-card p-5 text-center shadow-lg">
          <span className="mx-auto grid h-9 w-9 place-items-center rounded-full bg-accent-soft text-accent-ink" aria-hidden="true">
            <Lock className="h-4 w-4" />
          </span>
          <p className="mt-3 font-display text-base font-extrabold tracking-tight text-ink">{t('flTitle')}</p>
          <p className="mt-1 text-sm leading-relaxed text-muted">{t('flBody')}</p>
          <Link href={PLANS_HREF} className="btn btn-bolt btn-sm mt-4">
            {t('fuPlans')}
          </Link>
        </div>
      </div>
    </div>
  );
}
