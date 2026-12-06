'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  PAID_PLANS_OPEN, PLANS, PLAN_ORDER, GiB, annualSavingsPct, priceFor, formatUsd,
  type BillingInterval, type PlanKey,
} from '@/lib/billing/plans';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { AiMark, SourceMark } from '@/components/SourceMarks';
import HeroGrid from '@/components/site/HeroGrid';
import SegmentedPills from '@/components/ui/segmented-pills';
import { useT } from '@/lib/i18n/client';
import { pricingMessages } from '@/lib/i18n/pricing';
import { fill } from '@/lib/i18n/locales';
import { CHECKED, TOOLS, type ChannelStep } from '@/content/priceCompare';

/**
 * Pricing band: one compact white order form on the interactive honeycomb (HeroGrid). The
 * left half picks a plan (radio rows, the chosen one framed by corner marks),
 * the right half shows what that plan gets (quotas, the channels and tools it
 * connects, what runs by itself, its features), and the bottom sums it up
 * with the total and the start button. Prices roll digit by digit as the
 * plan or the monthly/annual toggle changes.
 */

/** Soft pastel tints per plan, dark ink reads on all four. */
export const CARD_COLORS: Record<Exclude<PlanKey, 'ultimate'>, { bg: string; ink: string; sub: string }> = {
  free: { bg: '#DCE6FF', ink: '#1E2B5C', sub: '#42507E' },
  solo: { bg: '#D6EFE0', ink: '#16452C', sub: '#2F5C42' },
  team: { bg: '#F9DCEF', ink: '#5E1147', sub: '#7E3B68' },
  business: { bg: '#E6DEFB', ink: '#3A2A66', sub: '#5A4B86' },
};

const CHANNELS: BrandProvider[] = [
  'instagram', 'tiktok', 'x', 'facebook', 'threads', 'youtube',
  'linkedin', 'bluesky', 'mastodon', 'pinterest', 'telegram', 'discord',
  'wordpress', 'devto', 'hashnode', 'ghost', 'vk', 'gmb',
];

const INTEGRATIONS = ['canva', 'unsplash', 'drive', 'gphotos', 'dropbox', 'onedrive', 'notion', 'zapier', 'grok'] as const;

/** AI apps that run Sosial over MCP, shown after the integrations (same list as the landing LogoDock). */
const AI_APPS = ['openbot', 'claude', 'chatgpt', 'gemini', 'copilot', 'cursor', 'codex', 'muse', 'hermes', 'openclaw'] as const;


/** Listed but not connectable yet, mirrors ConnectPanel's COMING_SOON. */
const COMING_SOON: BrandProvider[] = ['gmb'];

/** The biggest annual saving across the paid plans (the "−20% yearly" tag). */
const BEST_SAVING = Math.max(...PLAN_ORDER.map(annualSavingsPct));

/** Per-month display price at the given interval (annual is billed yearly).
 *  Annual equivalent rounds UP to the next whole dollar so the headline is
 *  never lower than the true charge (e.g. $384/yr shows $32/mo). */
export function perMonth(plan: PlanKey, interval: BillingInterval): number {
  const billed = priceFor(plan, interval);
  return interval === 'annual' ? Math.ceil(billed / 12) : billed;
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

export function channelsLine(key: PlanKey, t: (k: string) => string): string {
  const c = PLANS[key].limits.channels;
  return c === null ? t('prUnlimitedChannels') : fill(t('prUpToChannels'), { n: fmt(c) });
}

export function creditsLine(key: PlanKey, t: (k: string) => string): string {
  const c = PLANS[key].limits.aiCredits;
  return c === null ? t('prUnlimitedCredits') : fill(t('prCreditsMo'), { n: fmt(c) });
}

function membersLine(key: PlanKey, t: (k: string) => string): string {
  const u = PLANS[key].limits.users;
  if (u === null) return t('prUnlimitedMembers');
  return u === 1 ? t('prJustYou') : fill(t('prNMembers'), { n: fmt(u) });
}

function storageLine(key: PlanKey, t: (k: string) => string): string {
  const b = PLANS[key].limits.storageBytes;
  return b === null ? t('prUnlimitedStorage') : fill(t('prStorageGb'), { n: fmt(Math.round(b / GiB)) });
}

/**
 * A price that rolls when it changes: each character that differs drops (or
 * rises, when the number went down) into place, one after another. Screen
 * readers get the plain text.
 */
function Digits({ text, dir }: { text: string; dir: 1 | -1 }) {
  return (
    <span className="pr-digits">
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex" style={{ ['--pr-dir' as string]: dir }}>
        {[...text].map((ch, i) => (
          <span key={`${i}-${ch}`} className="pr-digit" style={{ animationDelay: `${i * 55}ms` }}>
            {ch}
          </span>
        ))}
      </span>
    </span>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <span className="mr-1 w-[84px] flex-none text-[10px] font-semibold uppercase tracking-[0.12em] text-[#9A958C]">{children}</span>;
}

/** The comparison step each plan is charted at (Free compares at Solo's size). */
const STEP: Record<PlanKey, ChannelStep> = { free: 6, solo: 6, team: 25, business: 100, ultimate: 100 };

const CHECKED_LABEL = new Date(`${CHECKED}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/**
 * What the chosen plan's channel count costs on the best-known schedulers,
 * billed monthly (content/priceCompare: prices read off each tool's own
 * pricing page). One thin bar a tool, cheapest first; the bars glide to the
 * new prices when the plan changes.
 */
function CompareBars({ plan, t }: { plan: PlanKey; t: (k: string) => string }) {
  const n = STEP[plan];
  const rows = TOOLS.flatMap((tool) => {
    const q = tool.quote[n];
    return q ? [{ id: tool.id, name: tool.name, logo: tool.logo, price: q.price }] : [];
  }).sort((a, b) => a.price - b.price || Number(b.id === 'sosial') - Number(a.id === 'sosial'));
  const max = Math.max(...rows.map((r) => r.price));
  return (
    <div className="mt-4 border-t border-[#EFEEEB] pt-4">
      <p className="m-0 mb-2.5 flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-semibold text-[#1C1A14]">{fill(t('prCompareTitle'), { n })}</span>
        <span className="text-[11px] text-[#9A958C]">{t('prCompareMonthly')}</span>
      </p>
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {rows.map((r) => {
          const us = r.id === 'sosial';
          return (
            <li key={r.id} className="grid grid-cols-[92px_1fr_52px] items-center gap-2.5 text-xs">
              <span className={`flex min-w-0 items-center gap-1.5 ${us ? 'font-semibold text-[#1C1A14]' : 'text-[#6B675F]'}`}>
                {us ? (
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 flex-none" aria-hidden="true">
                    <path fill="#FFC62E" stroke="#F2A400" strokeWidth="1" strokeLinejoin="round" d="M13.5 2 4 13.5h7L10 22l10-12h-7z" />
                  </svg>
                ) : r.logo ? (
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 flex-none" fill="currentColor" aria-hidden="true">
                    <path d={r.logo} />
                  </svg>
                ) : (
                  <span aria-hidden="true" className="flex h-3.5 w-3.5 flex-none items-center justify-center rounded-[3px] bg-[#1C1A14] text-[8px] font-bold text-white">
                    {r.name[0]}
                  </span>
                )}
                <span className="truncate">{r.name}</span>
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-[#F2F1EE]">
                <span
                  className="block h-full rounded-full transition-[width] duration-500 ease-out"
                  style={{ width: `${Math.max(4, (r.price / max) * 100)}%`, backgroundColor: us ? '#FFC62E' : '#CFCBC2' }}
                />
              </span>
              <span className={`text-right tabular-nums ${us ? 'font-semibold text-[#1C1A14]' : 'text-[#6B675F]'}`}>
                {formatUsd(r.price)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="m-0 mt-2.5 text-[10px] leading-snug text-[#9A958C]">{fill(t('prCompareNote'), { date: CHECKED_LABEL })}</p>
    </div>
  );
}

export default function PricingPlans({
  title,
  lede,
  updated,
}: {
  title: string;
  lede: string;
  updated?: string;
}) {
  const [interval, setInterval] = useState<BillingInterval>('annual');
  const [plan, setPlan] = useState<PlanKey>(PLAN_ORDER.find((k) => PLANS[k].featured) ?? 'free');
  // Which way the numbers roll: up when the price went up.
  const [dir, setDir] = useState<1 | -1>(1);
  const t = useT(pricingMessages);

  const choose = (next: PlanKey, nextInterval: BillingInterval = interval) => {
    setDir(perMonth(next, nextInterval) >= perMonth(plan, interval) ? 1 : -1);
    setPlan(next);
    setInterval(nextInterval);
  };

  const p = PLANS[plan];
  const free = plan === 'free';
  const annual = interval === 'annual';
  const idx = PLAN_ORDER.indexOf(plan);
  const prevLabel = idx > 0 ? PLANS[PLAN_ORDER[idx - 1]].label : null;
  const ordered = [...CHANNELS.filter((c) => !COMING_SOON.includes(c)), ...CHANNELS.filter((c) => COMING_SOON.includes(c))];
  const ctaHref = free ? '/login' : '/billing';
  const ctaLabel = free ? t('prStartFree') : t('prStartZero');
  const billed = priceFor(plan, interval);

  return (
    <section aria-label="Plans" className="relative overflow-clip [touch-action:pan-y]">
      {/* The honeycomb every page hero shares (channel and tool logos in the lit cells). */}
      <HeroGrid />

      <div className="relative z-[2] mx-auto max-w-6xl px-4 py-16 md:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <h1 data-grid-avoid className="font-display text-4xl font-extrabold tracking-tight text-balance sm:text-5xl md:text-6xl">
            {title}
          </h1>
          <p data-grid-avoid className="mt-4 text-base leading-relaxed text-muted md:text-lg">{lede}</p>
          {updated ? <p className="mt-3 text-xs text-faint">{fill(t('prUpdated'), { date: updated })}</p> : null}
        </div>

        {/* Interval toggle */}
        <div className="mt-10 flex justify-center">
          <SegmentedPills
            ariaLabel={t('blIntervalAria')}
            size="lg"
            value={interval}
            onChange={(v) => choose(plan, v)}
            buttonClassName="font-semibold"
            options={[
              { value: 'monthly', label: t('blMonthly') },
              { value: 'annual', label: t('blAnnual') },
            ]}
          />
        </div>

        {/* The order form */}
        <div data-grid-avoid className="pr-frame mx-auto mt-8 grid max-w-5xl grid-cols-1 lg:grid-cols-[1fr_1.1fr]">
          {/* Left: the plans */}
          <div className="pr-half">
            <div className="mb-3 flex items-center gap-2.5">
              <h2 className="m-0 text-base font-semibold text-[#1C1A14]">{t('prPlanTitle')}</h2>
              <span className="pr-yearly" data-active={annual ? '' : undefined}>
                {fill(t('prSaveYearly'), { n: BEST_SAVING })}
              </span>
            </div>

            <div role="radiogroup" aria-label={t('prPlanTitle')} className="grid gap-2">
              {PLAN_ORDER.map((key) => {
                const k = PLANS[key];
                const checked = key === plan;
                const showWas = key !== 'free' && annual;
                return (
                  <label key={key} className="pr-choice" data-checked={checked ? '' : undefined}>
                    <input
                      type="radio"
                      name="pricing-plan"
                      value={key}
                      checked={checked}
                      onChange={() => choose(key)}
                      className="sr-only"
                    />
                    <span className="pr-dot" aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <strong className="text-[15px] font-semibold text-[#1C1A14]">{k.label}</strong>
                      {k.featured ? <span className="pr-badge">{t('prMostPopular')}</span> : null}
                      <span className="basis-full text-xs leading-snug text-[#6B675F]">{channelsLine(key, t)}</span>
                    </span>
                    <span className="flex flex-none items-baseline gap-1.5">
                      <s className="pr-was text-xs text-[#9A958C]" data-shown={showWas ? '' : undefined}>
                        <span>{formatUsd(priceFor(key, 'monthly'))}</span>
                      </s>
                      <span className="text-xl font-semibold leading-none tracking-[-0.03em] text-[#1C1A14] tabular-nums">
                        {key === 'free' ? '$0' : <Digits text={formatUsd(perMonth(key, interval))} dir={dir} />}
                      </span>
                      {key === 'free' ? null : <span className="text-[11px] text-[#9A958C]">{t('prPerMoShort')}</span>}
                    </span>
                  </label>
                );
              })}
            </div>

            <CompareBars plan={plan} t={t} />
          </div>

          {/* Right: what the chosen plan gets */}
          <div className="pr-half pr-half-detail">
            <div key={plan} className="pr-swap">
              <h2 className="m-0 mb-3 text-base font-semibold text-[#1C1A14]">{fill(t('prIncluded'), { plan: p.label })}</h2>

              {/* Quotas */}
              <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                {[
                  { label: channelsLine(plan, t), icon: 'M10.3 4.4 5.7 7.1M5.7 8.9l4.6 2.7M13.8 3.5a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0ZM5.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0ZM13.8 12.5a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Z' },
                  { label: creditsLine(plan, t), icon: 'M2 5a4 2 0 1 0 8 0a4 2 0 1 0-8 0M2 5v3c0 1.1 1.8 2 4 2s4-.9 4-2V5M6 10v1c0 1.1 1.8 2 4 2s4-.9 4-2V8c0-1.1-1.8-2-4-2' },
                  { label: membersLine(plan, t), icon: 'M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.5 14c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M11 3a2.2 2.2 0 0 1 0 4.4M12.5 10c1.3.5 2 1.8 2 4' },
                  { label: storageLine(plan, t), icon: 'M2.5 4.5h11v3h-11zM2.5 9h11v3h-11zM5 6h.01M5 10.5h.01' },
                ].map((q) => (
                  <div key={q.label} className="flex items-center gap-2 text-[13px] leading-snug text-[#1C1A14]">
                    <svg viewBox="0 0 16 16" className="h-4 w-4 flex-none text-[#F2A400]" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={q.icon} />
                    </svg>
                    {q.label}
                  </div>
                ))}
              </div>

              {/* Channels and tools */}
              <div className="mt-4 grid gap-3 border-t border-[#EFEEEB] pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Heading>{t('prChannels')}</Heading>
                  {ordered.map((c) => {
                    const locked = free && c === 'x';
                    const soon = COMING_SOON.includes(c);
                    return (
                      <span
                        key={c}
                        title={locked ? t('prXPaid') : soon ? t('prSoon') : undefined}
                        className={`flex h-[18px] w-[18px] items-center justify-center ${locked || soon ? 'opacity-30' : ''}`}
                      >
                        <BrandIcon provider={c} className="h-full w-full" />
                      </span>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Heading>{t('prIntegrations')}</Heading>
                  {INTEGRATIONS.map((id) => (
                    <span key={id} title={id} className="flex h-[18px] w-[18px] items-center justify-center text-[#1C1A14]">
                      <SourceMark id={id} className="flex h-full w-full items-center justify-center [&_svg]:h-full [&_svg]:w-full" />
                    </span>
                  ))}
                  {AI_APPS.map((id) => (
                    <span key={id} title={id} className="flex h-[18px] w-[18px] items-center justify-center text-[#1C1A14]">
                      <AiMark id={id} className="flex h-full w-full items-center justify-center [&_svg]:h-full [&_svg]:w-full" />
                    </span>
                  ))}
                  <span className="text-xs text-[#6B675F]">{t('prAndMore')}</span>
                </div>
              </div>

              {/* Features, then what runs by itself */}
              <ul className="m-0 mt-4 grid list-none gap-1.5 border-t border-[#EFEEEB] p-0 pt-4">
                {prevLabel ? <li className="text-xs text-[#6B675F]">{fill(t('prEverythingIn'), { plan: prevLabel })}</li> : null}
                {p.points.map((pt) => (
                  <li key={pt} className="flex gap-2 text-[13px] leading-snug text-[#1C1A14]">
                    <svg viewBox="0 0 16 16" className="mt-px h-3.5 w-3.5 flex-none text-[#2F8F5B]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m3.5 8.5 3 3 6-7" />
                    </svg>
                    {pt}
                  </li>
                ))}
                {p.automate.map((a) => (
                  <li key={a} className="flex gap-2 text-[13px] leading-snug text-[#1C1A14]">
                    <svg viewBox="0 0 16 16" className="mt-px h-3.5 w-3.5 flex-none text-[#F2A400]" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                      <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" strokeLinejoin="round" />
                    </svg>
                    {a}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Total */}
          <div className="pr-summary flex flex-wrap items-center justify-between gap-3 px-[var(--pr-pad)] py-4 lg:col-span-2">
            <p className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="text-sm text-[#6B675F]">{t('prTotal')}</span>
              <span className="text-[32px] font-semibold leading-none tracking-[-0.04em] text-[#1C1A14] tabular-nums">
                <Digits text={formatUsd(perMonth(plan, interval))} dir={dir} />
              </span>
              <span className="text-sm text-[#6B675F]">
                {free ? t('prForever') : annual ? fill(t('prBilledYearly'), { price: formatUsd(billed) }) : t('prBilledMonthly')}
              </span>
            </p>
            {!free && !PAID_PLANS_OPEN ? (
              // Sales closed: greyed, not a link, so nobody reaches checkout.
              <span aria-disabled="true" className="btn btn-bolt cursor-not-allowed opacity-50">
                {ctaLabel}
              </span>
            ) : (
              <Link href={ctaHref} className="btn btn-bolt">
                {ctaLabel}
              </Link>
            )}
          </div>
        </div>

        <p className="mx-auto mt-5 max-w-3xl text-center text-xs leading-relaxed text-muted">{t('prTrialNote')}</p>
        <p data-grid-avoid className="mt-2 text-center text-xs text-faint">
          {t('prFoot')}
        </p>
      </div>
    </section>
  );
}
