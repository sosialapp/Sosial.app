'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import {
  PAID_PLANS_OPEN, PLANS, PLAN_ORDER, priceFor, priceLabel, formatUsd, monthlyEquivalent,
  annualSavingsPct, type BillingInterval, type PlanKey,
} from '@/lib/billing/plans';
import type { UsageSnapshot } from '@/lib/billing/usage';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import SegmentedPills from '@/components/ui/segmented-pills';
import { channelsLine, creditsLine, perMonth } from '@/components/PricingPlans';

interface EntitlementView {
  plan: PlanKey;
  billingInterval: BillingInterval | null;
  status: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  active: boolean;
  provider: 'stripe' | 'google_play';
}

function fmtDate(iso: string | null): string {
  if (!iso) return '-';
  // Fixed locale + zone: the server and the browser must print the same text
  // (an unpinned locale made them disagree and broke hydration).
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function Note({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl border border-line bg-surface/60 px-4 py-3 text-sm text-soft">{children}</p>;
}

/**
 * Billing panel. Shows the REAL price for the REAL interval (an annual
 * subscriber sees "$384/year · ≈ $32/month", never "$39/month"), the
 * usage period vs billing period distinction, and plan changes that always
 * respect the selected billing interval.
 *
 * Layout: one overview card (plan, price, billing actions, this month's
 * usage), a watermark switch row, then neutral plan cards. Colour is kept to
 * the primary buttons and status labels.
 */
export default function BillingPanel({
  entitlement,
  usage,
  stripeReady,
  showWatermark,
  watermarkRequired,
  trialEligible,
}: {
  entitlement: EntitlementView;
  usage: UsageSnapshot;
  stripeReady: boolean;
  showWatermark: boolean;
  watermarkRequired: boolean;
  /** The owner has not used their one free trial yet (paid plans only). */
  trialEligible: boolean;
}) {
  const router = useRouter();
  const t = useMessages();
  const [interval, setInterval] = useState<BillingInterval>(entitlement.billingInterval ?? 'monthly');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wm, setWm] = useState(showWatermark);
  const [wmBusy, setWmBusy] = useState(false);

  const toggleWatermark = async () => {
    const next = !wm;
    setWmBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/workspace/watermark', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ show: next }),
      });
      const data = (await res.json()) as { showWatermark?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error ?? t('blErrSave'));
      setWm(data.showWatermark ?? next);
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('blErrSave'));
    } finally {
      setWmBusy(false);
    }
  };

  const select = async (plan: Exclude<PlanKey, 'free'>) => {
    setBusy(plan);
    setErr(null);
    setNotice(null);
    try {
      const res = await fetch('/api/billing/select', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan, interval }),
      });
      const text = await res.text();
      let data: { url?: string; mode?: string; error?: string };
      try {
        data = text ? (JSON.parse(text) as { url?: string; mode?: string; error?: string }) : {};
      } catch {
        throw new Error(`Billing request failed (status ${res.status}).`);
      }
      if (!res.ok) throw new Error(data.error ?? t('blErrStart'));
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      setNotice(fill(t('blPlanUpdated'), { plan: PLANS[plan].label, interval: interval === 'annual' ? t('blAnnual') : t('blMonthly') }));
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('blErrStart'));
    } finally {
      setBusy(null);
    }
  };

  const openPortal = async () => {
    setBusy('portal');
    setErr(null);
    try {
      const res = await fetch('/api/billing/portal', { method: 'POST' });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? t('blErrPortal'));
      window.location.href = data.url;
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('blErrPortal'));
    } finally {
      setBusy(null);
    }
  };

  const setCancel = async (cancel: boolean) => {
    setBusy(cancel ? 'cancel' : 'resume');
    setErr(null);
    try {
      const res = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cancel }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? t('blErrUpdate'));
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('blErrUpdate'));
    } finally {
      setBusy(null);
    }
  };

  const plan = PLANS[entitlement.plan];
  const intervalText = entitlement.billingInterval === 'annual' ? t('blAnnual') : entitlement.billingInterval === 'monthly' ? t('blMonthly') : '-';
  const paid = entitlement.active;
  const trialing = paid && entitlement.status === 'trialing';
  /** Lifetime Ultimate: every listed plan is already included. */
  const lifetime = paid && entitlement.plan === 'ultimate';
  const playBilled = paid && entitlement.provider === 'google_play';

  const price = lifetime
    ? t('blOnce')
    : paid && entitlement.billingInterval
      ? priceLabel(entitlement.plan, entitlement.billingInterval)
      : t('prFree');
  const priceSub = lifetime
    ? t('blLifetime').replace(/^ · /, '')
    : paid && entitlement.billingInterval === 'annual'
      ? fill(t('blPerMonth'), { price: formatUsd(monthlyEquivalent(entitlement.plan)) })
      : paid
        ? t('blBilledMonthly').replace(/^ · /, '')
        : t('blFreePlan');

  const statusChip = trialing
    ? { text: t('blTrial'), cls: 'bg-[#E3F4EA] text-[#1F6B43] dark:bg-[#183326] dark:text-[#8FD9AE]' }
    : entitlement.cancelAtPeriodEnd
      ? { text: t('blCancelsEnd'), cls: 'bg-[#FDECEC] text-[#9F2F2D] dark:bg-[#3a1d1d] dark:text-[#f2a8a8]' }
      : lifetime
        ? { text: 'Lifetime', cls: 'bg-accent-soft text-ink dark:bg-[#3a3214] dark:text-[#FFD966]' }
        : paid
          ? { text: entitlement.status, cls: 'bg-[#E3F4EA] text-[#1F6B43] dark:bg-[#183326] dark:text-[#8FD9AE]' }
          : null;

  const meters: { label: string; value: string; caption: string; pct: number | null }[] = [
    {
      label: t('blAiCredits'),
      value: usage.aiCreditsUsed.toLocaleString(),
      caption: usage.aiCreditsLimit === null ? 'used · unlimited' : `of ${usage.aiCreditsLimit.toLocaleString()} this month`,
      pct: usage.aiCreditsLimit ? Math.min(100, Math.round((usage.aiCreditsUsed / usage.aiCreditsLimit) * 100)) : null,
    },
    {
      label: t('blScheduled'),
      value: usage.scheduledTotal.toLocaleString(),
      caption:
        usage.scheduledPerChannelLimit === null
          ? 'scheduled · unlimited'
          : `scheduled · ${usage.scheduledPerChannelLimit.toLocaleString()} per channel`,
      pct: null,
    },
    {
      label: t('blConnectedChannels'),
      value: usage.channelsConnected.toLocaleString(),
      caption: usage.channelsLimit === null ? 'across your teams · unlimited' : `of ${usage.channelsLimit.toLocaleString()} across your teams`,
      pct: usage.channelsLimit ? Math.min(100, Math.round((usage.channelsConnected / usage.channelsLimit) * 100)) : null,
    },
  ];

  const wmOn = watermarkRequired || wm;

  return (
    <div className="grid gap-4">
      {/* ---- overview: plan, price, billing actions and this month's usage ---- */}
      <section className="overflow-hidden rounded-[28px] border border-line bg-card" aria-label={t('blCurrentPlan')}>
        <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-muted">{t('blCurrentPlan')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-[28px] leading-none font-extrabold tracking-tight text-ink">{plan.label}</h2>
              {statusChip ? (
                <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold capitalize ${statusChip.cls}`}>{statusChip.text}</span>
              ) : null}
            </div>
            <p className="mt-2 max-w-[46ch] text-sm text-muted">{plan.blurb}</p>
          </div>
          <div className="shrink-0 sm:text-right">
            <p className="font-display text-[28px] leading-none font-semibold tracking-tight text-ink">{price}</p>
            <p className="mt-1.5 text-xs text-muted">{priceSub}</p>
          </div>
        </div>

        {paid && !lifetime && !playBilled ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line px-6 py-4 text-sm">
            <span className="text-muted">
              {t('blBilling')} <span className="font-semibold text-ink">{intervalText}</span>
            </span>
            <span className="text-muted">
              {trialing ? t('blTrialEnds') : t('blNextDate')}{' '}
              <span className="font-semibold text-ink">{entitlement.cancelAtPeriodEnd ? '-' : fmtDate(entitlement.currentPeriodEnd)}</span>
            </span>
            <span className="text-muted">
              {t('blCurrentPeriod')}{' '}
              <span className="font-semibold text-ink">
                {fmtDate(entitlement.currentPeriodStart)} → {fmtDate(entitlement.currentPeriodEnd)}
              </span>
            </span>
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              <button type="button" onClick={openPortal} disabled={busy !== null} className="btn btn-ghost btn-sm">
                {busy === 'portal' ? t('blOpening') : t('blManageStripe')}
              </button>
              {entitlement.cancelAtPeriodEnd ? (
                <button type="button" onClick={() => setCancel(false)} disabled={busy !== null} className="btn btn-bolt btn-sm">
                  {busy === 'resume' ? t('blResuming') : t('blResume')}
                </button>
              ) : (
                <button type="button" onClick={() => setCancel(true)} disabled={busy !== null} className="btn btn-ghost btn-sm">
                  {busy === 'cancel' ? t('blCancelling') : t('blCancelEnd')}
                </button>
              )}
            </div>
          </div>
        ) : null}

        {playBilled ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-4 text-sm">
            <p className="text-muted">{t('blPlayManaged')}</p>
            <a href="https://play.google.com/store/account/subscriptions" target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">
              {t('blManagePlay')}
            </a>
          </div>
        ) : null}

        {!paid ? (
          <div className="border-t border-line px-6 py-4">
            <a href="#change-plan" className="btn btn-primary btn-sm">{t('blUpgradeBtn')}</a>
          </div>
        ) : null}

        <div className="border-t border-line bg-surface/40 px-6 py-5">
          <p className="text-xs font-semibold text-muted">{fill(t('blUsage'), { month: usage.month })}</p>
          <div className="mt-3 grid gap-5 sm:grid-cols-3">
            {meters.map((m) => (
              <div key={m.label} className="min-w-0">
                <p className="text-sm font-semibold text-ink">{m.label}</p>
                <p className="mt-1.5 flex min-w-0 items-baseline gap-1.5">
                  <span className="font-display text-2xl leading-none font-semibold tracking-tight text-ink">{m.value}</span>
                  <span className="truncate text-xs text-muted">{m.caption}</span>
                </p>
                {m.pct !== null ? (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
                    <div className={`h-full rounded-full ${m.pct >= 90 ? 'bg-[#D64545]' : 'bg-ink'}`} style={{ width: `${m.pct}%` }} />
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          <p className="mt-4 text-xs leading-relaxed text-faint">{t('blUsageNote')}</p>
        </div>
      </section>

      {trialing && !playBilled ? (
        <Note>
          {fill(t('blTrialNote'), { date: fmtDate(entitlement.currentPeriodEnd), plan: plan.label })}{' '}
          <button type="button" onClick={openPortal} disabled={busy !== null} className="font-bold text-ink underline">
            {t('blManageStripe')}
          </button>
        </Note>
      ) : null}
      {entitlement.cancelAtPeriodEnd ? <Note>{fill(t('blCancelNote'), { date: fmtDate(entitlement.currentPeriodEnd) })}</Note> : null}
      {usage.aiCreditsLimit !== null && usage.aiCreditsUsed >= usage.aiCreditsLimit ? (
        <Note>
          {t('blAiOut')} <a className="font-bold text-ink underline" href="#change-plan">{t('blUpgradeMore')}</a>.
        </Note>
      ) : usage.aiCreditsLimit !== null && usage.aiCreditsRemaining !== null && usage.aiCreditsRemaining <= 5 ? (
        <Note>
          {fill(t('blAiLow'), { n: usage.aiCreditsRemaining.toLocaleString() })} 1st,{' '}
          <a className="font-bold text-ink underline" href="#change-plan">{t('blUpgradeBigger')}</a>.
        </Note>
      ) : null}
      {usage.channelsLimit !== null && usage.channelsConnected >= usage.channelsLimit ? (
        <Note>
          {fill(t('blChannelsOut'), { n: usage.channelsLimit.toLocaleString() })}{' '}
          <a className="font-bold text-ink underline" href="#change-plan">{t('blUpgradeWord')}</a> {t('blToAddMore')}
        </Note>
      ) : null}

      {/* ---- watermark: a plain settings row with a real switch ---- */}
      <section className="flex items-center justify-between gap-4 rounded-[24px] border border-line bg-card px-6 py-5" aria-label={t('blWatermark')}>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">{t('blWatermark')}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted">{watermarkRequired ? t('blWmRequired') : t('blWmFree')}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={wmOn}
          aria-label={t('blWatermark')}
          disabled={wmBusy || watermarkRequired}
          onClick={toggleWatermark}
          title={watermarkRequired ? t('blWmRequiredLine') : undefined}
          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed ${wmOn ? 'bg-ink' : 'bg-line'} ${
            wmBusy || watermarkRequired ? 'opacity-60' : ''
          }`}
        >
          <span className={`absolute top-1 left-1 h-5 w-5 rounded-full bg-card shadow transition-transform ${wmOn ? 'translate-x-5' : ''}`} />
        </button>
      </section>

      {/* ---- change plan ---- */}
      <section id="change-plan" className="scroll-mt-24 pt-4" aria-label={t('blChangePlan')}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-xl font-extrabold tracking-tight text-ink">{t('blChangePlan')}</h2>
            <p className="mt-1 text-xs text-muted">{stripeReady ? t('blChangeNote') : t('blStripeNote')}</p>
          </div>
          {lifetime ? null : (
            <SegmentedPills
              ariaLabel={t('blIntervalAria')}
              value={interval}
              onChange={setInterval}
              options={(['monthly', 'annual'] as const).map((i) => ({
                value: i,
                label: i === 'monthly' ? t('blMonthly') : fill(t('blAnnualSave'), { n: annualSavingsPct('solo') }),
              }))}
            />
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PLAN_ORDER.map((k, idx) => {
            const p = PLANS[k];
            const current = k === 'free' ? !paid : paid && entitlement.plan === k;
            const prevLabel = idx > 0 ? PLANS[PLAN_ORDER[idx - 1]].label : null;
            const higher = !paid || PLAN_ORDER.indexOf(k) > PLAN_ORDER.indexOf(entitlement.plan);
            const highlight = !!p.featured && !current && !lifetime;
            return (
              <article
                key={k}
                className={`relative flex flex-col rounded-[24px] border bg-card p-5 ${
                  current ? 'border-ink ring-1 ring-ink' : highlight ? 'border-[#E9C766] dark:border-[#7a6420]' : 'border-line'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-base font-bold text-ink">
                    {p.label}
                  </p>
                  {current ? (
                    <span className="rounded-full bg-ink px-2.5 py-0.5 text-[11px] font-bold text-paper">{t('blCurrentPlan')}</span>
                  ) : highlight ? (
                    <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[11px] font-bold text-ink dark:bg-[#3a3214] dark:text-[#FFD966]">
                      {t('prMostPopular')}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 min-h-[2.6em] text-xs leading-snug text-muted">{p.blurb}</p>

                <p className="mt-4 font-display text-[30px] leading-none font-semibold tracking-tight text-ink">
                  {k === 'free' ? t('prFree') : fill(t('prPerMo'), { price: formatUsd(perMonth(k, interval)) })}
                </p>
                <p className="mt-1.5 text-xs text-muted">
                  {k === 'free'
                    ? t('prFreeForever')
                    : interval === 'annual'
                      ? fill(t('prBilledYearly'), { price: formatUsd(priceFor(k, 'annual')) })
                      : t('blBilledMonthly').replace(/^ · /, '')}
                </p>

                <div className="mt-5">
                  {lifetime ? (
                    <button type="button" disabled className="btn btn-ghost w-full">{t('blIncluded')}</button>
                  ) : current ? (
                    <button type="button" disabled className="btn btn-ghost w-full">{t('blActive')}</button>
                  ) : k === 'free' ? (
                    // Moving to Free is a cancellation: the paid plan runs to the period's end.
                    <button
                      type="button"
                      onClick={() => setCancel(true)}
                      disabled={busy !== null || entitlement.cancelAtPeriodEnd || playBilled}
                      className="btn btn-ghost w-full"
                    >
                      {entitlement.cancelAtPeriodEnd ? t('blCancelsEnd') : busy === 'cancel' ? t('blCancelling') : t('blCancelEnd')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null || !stripeReady || !PAID_PLANS_OPEN || playBilled}
                      onClick={() => select(k as Exclude<PlanKey, 'free'>)}
                      className={`btn w-full ${higher && p.featured ? 'btn-bolt' : higher ? 'btn-primary' : 'btn-ghost'}`}
                    >
                      {busy === k ? t('blWorking') : higher && trialEligible && !paid ? t('blStartTrial') : higher ? fill(t('prChoose'), { plan: p.label }) : t('blSwitch')}
                    </button>
                  )}
                </div>

                <div className="mt-5 grid gap-1.5 border-t border-line pt-5 text-sm font-semibold text-ink">
                  <p className="m-0">{channelsLine(k, t)}</p>
                  <p className="m-0">{creditsLine(k, t)}</p>
                </div>

                {prevLabel ? <p className="mt-4 mb-0 text-xs text-muted">{fill(t('prEverythingIn'), { plan: prevLabel })}</p> : null}
                <ul className="m-0 mt-2.5 grid list-none gap-2 p-0">
                  {p.points.map((pt) => (
                    <li key={pt} className="flex gap-2 text-xs leading-relaxed text-soft">
                      <svg
                        viewBox="0 0 16 16"
                        className="mt-[3px] h-3.5 w-3.5 flex-none text-[#2f8f5b] dark:text-[#8FD9AE]"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                      >
                        <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <span>{pt}</span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </section>

      {notice ? <p className="rounded-2xl border border-line bg-card p-4 text-sm font-bold text-[#2f8f5b]">{notice}</p> : null}
      {err ? <p className="rounded-2xl border border-line bg-card p-4 text-sm font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">{err}</p> : null}
    </div>
  );
}
