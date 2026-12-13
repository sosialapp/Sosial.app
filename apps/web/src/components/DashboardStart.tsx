import Link from 'next/link';
import { fill } from '@/lib/i18n/locales';
import { daysLeft, trialLosses } from '@/lib/billing/trialLoss';
import { PLANS, type PlanKey } from '@/lib/billing/plans';

type T = (k: string) => string;

const Tick = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true">
    <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * First-run checklist on the dashboard: Connect a channel → Schedule your
 * first post, plus "Start your 7-day free trial" while the owner still
 * qualifies. Hidden once the first two are done. The next open step has the
 * main button; the trial step always has its own (one click starts it).
 */
export function FirstRunChecklist({
  t,
  connected,
  scheduled,
  trialEligible,
  canManage,
}: {
  t: T;
  connected: boolean;
  scheduled: boolean;
  trialEligible: boolean;
  canManage: boolean;
}) {
  if (connected && scheduled) return null;
  const steps = [
    { key: 'connect', done: connected, title: t('obConnect'), sub: t('obConnectSub'), href: '/channels' },
    // The guided first post (AI draft, photo, post now) once a channel is in.
    { key: 'schedule', done: scheduled, title: t('obSchedule'), sub: t('obScheduleSub'), href: connected ? '/start/post' : '/post' },
    ...(trialEligible && canManage ? [{ key: 'trial', done: false, title: t('obTrial'), sub: t('obTrialSub'), href: '/billing' }] : []),
  ];
  const nextKey = steps.find((s) => !s.done)?.key;
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <section aria-labelledby="first-run-title" className="mt-5 rounded-2xl border border-line bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div>
          <p className="eyebrow">{t('obEyebrow')}</p>
          <h2 id="first-run-title" className="mt-0.5 font-display text-base font-extrabold tracking-tight">
            {t('obTitle')}
          </h2>
        </div>
        <p className="text-xs font-bold text-muted tabular-nums">{fill(t('obProgress'), { n: doneCount, total: steps.length })}</p>
      </div>
      <ol className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(220px,1fr))]">
        {steps.map((s, i) => {
          const next = s.key === nextKey;
          return (
            <li
              key={s.key}
              className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${next ? 'border-ink/25 bg-surface' : 'border-line'} ${s.done ? 'opacity-70' : ''}`}
            >
              <span
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-extrabold ${
                  s.done ? 'bg-[#12914A] text-white' : next ? 'bg-ink text-paper' : 'border border-line text-muted'
                }`}
                aria-hidden="true"
              >
                {s.done ? <Tick /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-sm font-bold ${s.done ? 'line-through decoration-1' : ''}`}>
                  {s.title}
                  {s.done ? <span className="sr-only">, {t('obDone')}</span> : null}
                </span>
                <span className="block truncate text-[11px] text-muted">{s.sub}</span>
              </span>
              {s.key === 'trial' ? (
                // Always actionable, and a plain <a>: /trial/start starts the
                // trial on the server, so it must be a full navigation.
                <a href={s.href} className={`btn btn-sm shrink-0 ${next ? 'btn-bolt' : 'btn-ghost'}`}>
                  {t('obGo')}
                </a>
              ) : next ? (
                <Link href={s.href} className="btn btn-bolt btn-sm shrink-0">
                  {t('obGo')}
                </Link>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * "X days left in your Solo trial" with what the owner would lose. Stripe
 * trials are card-less and cancel at the end without a payment method, so
 * that copy points at Billing; Google Play trials renew by themselves.
 */
export function TrialCountdown({
  t,
  plan,
  periodEnd,
  provider,
  locale,
  canManage,
}: {
  t: T;
  plan: PlanKey;
  periodEnd: string | null;
  provider: string | null;
  locale: string;
  canManage: boolean;
}) {
  const left = daysLeft(periodEnd);
  if (left === null) return null;
  const label = PLANS[plan]?.label ?? plan;
  const date = new Date(periodEnd as string).toLocaleDateString(locale, { month: 'long', day: 'numeric' });
  const play = provider === 'google_play';
  const headline = fill(left <= 0 ? t('tbToday') : left === 1 ? t('tbOne') : t('tbDays'), { n: left, plan: label });
  const losses = play ? [] : trialLosses(plan);
  const urgent = left <= 2;
  return (
    <section
      aria-label={headline}
      className={`mt-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:gap-5 sm:p-5 ${
        urgent ? 'border-[#E5A400] bg-[#FFF5D6] text-[#1C1A14]' : 'border-line bg-card'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="font-display text-base font-extrabold tracking-tight">{headline}</p>
        <p className={`mt-0.5 text-sm ${urgent ? 'text-[#1C1A14]/70' : 'text-muted'}`}>{fill(play ? t('tbPlay') : t('tbStripe'), { date, plan: label })}</p>
        {losses.length ? (
          <ul className={`mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold ${urgent ? 'text-[#1C1A14]/80' : 'text-soft'}`}>
            {losses.map((l) => (
              <li key={l.key} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
                {fill(t(l.key), l.vars)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {canManage && !play ? (
        <Link href="/billing" className="btn btn-bolt btn-sm shrink-0 self-start sm:self-center">
          {fill(t('tbKeep'), { plan: label })}
        </Link>
      ) : null}
    </section>
  );
}
