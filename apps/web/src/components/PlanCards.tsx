'use client';

import { useState, type ReactNode } from 'react';
import {
  FREE_POSTS_POINT, PLANS, PLAN_ORDER, GiB, priceFor, formatUsd,
  type BillingInterval, type PlanKey,
} from '@/lib/billing/plans';
import { useT } from '@/lib/i18n/client';
import { pricingMessages } from '@/lib/i18n/pricing';
import { fill } from '@/lib/i18n/locales';

/**
 * The four plans, one design for the pricing page and Billing.
 *
 * What sets the plans apart is how many channels they hold, so every card
 * draws that: a small beehive of 100 cells, lit one per channel. Computers see
 * the four cards side by side. Phones get four buttons with the prices and one
 * card under them, so nobody scrolls past three plans to reach the fourth.
 */

/** Per-month display price at the given interval (annual is billed yearly).
 *  Annual equivalent rounds UP to the next whole dollar so the headline is
 *  never lower than the true charge (e.g. $384/yr shows $32/mo). */
export function perMonth(plan: PlanKey, interval: BillingInterval): number {
  const billed = priceFor(plan, interval);
  return interval === 'annual' ? Math.ceil(billed / 12) : billed;
}

const fmt = (n: number) => n.toLocaleString('en-US');
type T = (k: string) => string;

export function channelsLine(key: PlanKey, t: T): string {
  const c = PLANS[key].limits.channels;
  return c === null ? t('prUnlimitedChannels') : fill(t('prUpToChannels'), { n: fmt(c) });
}
function creditsLine(key: PlanKey, t: T): string {
  const c = PLANS[key].limits.aiCredits;
  return c === null ? t('prUnlimitedCredits') : fill(t(key === 'free' ? 'prCreditsMo' : 'prCreditsMoX'), { n: fmt(c) });
}
function membersLine(key: PlanKey, t: T): string {
  const u = PLANS[key].limits.users;
  if (u === null) return t('prUnlimitedMembers');
  return u === 1 ? t('prJustYou') : fill(t('prNMembers'), { n: fmt(u) });
}
function storageLine(key: PlanKey, t: T): string {
  const b = PLANS[key].limits.storageBytes;
  return b === null ? t('prUnlimitedStorage') : fill(t('prStorageGb'), { n: fmt(Math.round(b / GiB)) });
}

/** A price that rolls when it changes. Screen readers get the plain text. */
function Digits({ text }: { text: string }) {
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex">
        {[...text].map((ch, i) => (
          <span key={`${i}-${ch}`} className="pr-digit" style={{ animationDelay: `${i * 55}ms` }}>
            {ch}
          </span>
        ))}
      </span>
    </>
  );
}

/** 100 cells in five rows, the plan's share of them lit. */
const COMB = Array.from({ length: 100 }, (_, i) => {
  // Column by column, so a plan's cells fill the hive from the left.
  const col = Math.floor(i / 5);
  const row = i % 5;
  const x = 6 + col * 11 + (row % 2) * 5.5;
  const y = 7 + row * 9.6;
  return `M${x} ${y - 5.6}l4.7 2.8v5.6l-4.7 2.8-4.7-2.8v-5.6z`;
});
function Comb({ n }: { n: number }) {
  return (
    <svg viewBox="0 0 226.5 52.5" className="pl-comb" aria-hidden="true">
      {COMB.map((d, i) => (
        <path key={i} d={d} className={i < n ? 'is-lit' : undefined} style={i < n ? { animationDelay: `${Math.round(i * (n > 30 ? 6 : 24))}ms` } : undefined} />
      ))}
    </svg>
  );
}

function Mark({ kind }: { kind: 'yes' | 'auto' | 'no' }) {
  const d = kind === 'yes' ? 'm3.5 8.5 3 3 6-7' : kind === 'auto' ? 'M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z' : 'M4 8h8';
  return (
    <svg viewBox="0 0 16 16" className={`pl-mark mt-[3px] h-4 w-4 flex-none ${kind === 'no' ? 'opacity-50' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export default function PlanCards({
  interval,
  action,
  current = null,
  currentLabel,
  start,
  hideFreePosts = false,
}: {
  interval: BillingInterval;
  /** The card's button. */
  action: (plan: PlanKey) => ReactNode;
  /** The plan this workspace is on (Billing). */
  current?: PlanKey | null;
  currentLabel?: string;
  /** The plan phones open on. */
  start: PlanKey;
  /** Free accounts from before the monthly post limit do not have it. */
  hideFreePosts?: boolean;
}) {
  const t = useT(pricingMessages);
  const [shown, setShown] = useState<PlanKey>(start);
  const annual = interval === 'annual';

  return (
    <div className="pl-wrap">
      <div className="pl-tabs" role="tablist" aria-label={t('prPlanTitle')}>
        {PLAN_ORDER.map((k) => (
          <button key={k} type="button" role="tab" id={`pl-tab-${k}`} aria-controls={`pl-${k}`} aria-selected={shown === k} data-plan={k} onClick={() => setShown(k)} className="pl-tab">
            <span className="block truncate text-[13px] font-semibold">{PLANS[k].label}</span>
            <span className="mt-0.5 block text-[17px] leading-tight font-semibold tabular-nums">{formatUsd(perMonth(k, interval))}</span>
          </button>
        ))}
      </div>

      <div className="pl-row">
        {PLAN_ORDER.map((k, i) => {
          const p = PLANS[k];
          const free = k === 'free';
          const hot = !!p.featured;
          const on = current === k;
          // Channels, credits and (where a point covers them) members have their own lines.
          const points = p.points.filter((x) => !/connected channels|credits a month/.test(x) && !(hideFreePosts && x === FREE_POSTS_POINT));
          const members = points.some((x) => /team members/.test(x)) ? null : membersLine(k, t);
          return (
            <article key={k} id={`pl-${k}`} data-plan={k} data-shown={shown === k ? '' : undefined} data-current={on ? '' : undefined} aria-labelledby={`pl-name-${k}`} className={`pl-card ${hot ? 'pl-hot on-light' : ''}`}>
              <header className="flex min-h-7 items-center justify-between gap-2">
                <h3 id={`pl-name-${k}`} className="m-0 text-[22px] leading-none font-semibold tracking-[-0.02em]">{p.label}</h3>
                {on || hot ? <span className="pl-tag">{on ? currentLabel : t('prMostPopular')}</span> : null}
              </header>
              <p className="pl-blurb mt-2 text-sm text-muted">{p.blurb}</p>

              <p className="mt-6 flex items-baseline gap-1.5">
                <span className="text-[56px] leading-[0.9] font-semibold tracking-[-0.045em] tabular-nums">
                  <Digits text={formatUsd(perMonth(k, interval))} />
                </span>
                {free ? null : <span className="text-[15px] text-muted">{t('prPerMoShort')}</span>}
                {!free && annual ? <s className="ml-1 text-[15px] text-muted">{formatUsd(priceFor(k, 'monthly'))}</s> : null}
              </p>
              <p className="mt-2.5 text-[13px] text-muted">
                {free ? t('prFreeForever') : annual ? fill(t('prBilledYearly'), { price: formatUsd(priceFor(k, 'annual')) }) : t('prBilledMonthly')}
              </p>

              <div className="pl-action mt-5">{action(k)}</div>

              <div className="mt-6">
                <p className="text-[15px] font-semibold">{channelsLine(k, t)}</p>
                <Comb n={p.limits.channels ?? 100} />
              </div>

              <ul className="pl-list">
                {[creditsLine(k, t), members, storageLine(k, t)].map((x) => (x ? <li key={x}><Mark kind="yes" />{x}</li> : null))}
                {i > 0 ? <li className="pl-plus">{fill(t('prEverythingIn'), { plan: PLANS[PLAN_ORDER[i - 1]].label })}</li> : null}
                {points.map((x) => <li key={x}><Mark kind={/needs a paid plan/.test(x) ? 'no' : 'yes'} />{x}</li>)}
                {p.automate.map((x) => <li key={x}><Mark kind="auto" />{x}</li>)}
              </ul>
            </article>
          );
        })}
      </div>
    </div>
  );
}
