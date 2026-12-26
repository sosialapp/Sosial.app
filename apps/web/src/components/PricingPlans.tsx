'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PAID_PLANS_OPEN, PLANS, PLAN_ORDER, annualSavingsPct, type BillingInterval, type PlanKey } from '@/lib/billing/plans';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { AiMark, SourceMark } from '@/components/SourceMarks';
import PlanCards from '@/components/PlanCards';
import HeroGrid from '@/components/site/HeroGrid';
import SegmentedPills from '@/components/ui/segmented-pills';
import { useT } from '@/lib/i18n/client';
import { pricingMessages } from '@/lib/i18n/pricing';
import { fill } from '@/lib/i18n/locales';

/** The pricing page's top: the question, monthly or annual, the four plans (PlanCards), and what every plan connects to. */

const CHANNELS: BrandProvider[] = [
  'instagram', 'tiktok', 'x', 'facebook', 'threads', 'youtube',
  'linkedin', 'bluesky', 'mastodon', 'pinterest', 'telegram', 'discord',
  'wordpress', 'devto', 'hashnode', 'ghost', 'vk',
];

const INTEGRATIONS = ['canva', 'unsplash', 'dropbox', 'onedrive', 'notion', 'zapier', 'grok'] as const;

/** AI apps that run Sosial over MCP, shown after the integrations (same list as the landing LogoDock). */
const AI_APPS = ['openbot', 'claude', 'chatgpt', 'gemini', 'copilot', 'cursor', 'codex', 'muse', 'hermes', 'openclaw'] as const;

/** The biggest annual saving across the paid plans (the "−20% yearly" tag). */
const BEST_SAVING = Math.max(...PLAN_ORDER.map(annualSavingsPct));
const FEATURED: PlanKey = PLAN_ORDER.find((k) => PLANS[k].featured) ?? 'free';

export default function PricingPlans({ title, lede, updated }: { title: string; lede: string; updated?: string }) {
  const [interval, setInterval] = useState<BillingInterval>('annual');
  const t = useT(pricingMessages);
  const mark = 'flex h-7 w-7 items-center justify-center [&_svg]:h-full [&_svg]:w-full';

  return (
    <section aria-label={t('prPlanTitle')} className="relative overflow-clip [touch-action:pan-y]">
      {/* The beehive every page hero shares: cells light up under the pointer. */}
      <HeroGrid />

      <div className="relative z-[2] mx-auto max-w-[1240px] px-4 pt-12 pb-14 sm:px-6 md:pt-20 md:pb-20">
        <div className="mx-auto max-w-2xl text-center">
          <h1 data-grid-avoid className="text-[2.6rem] leading-[1.03] text-balance sm:text-6xl md:text-7xl">{title}</h1>
          <p data-grid-avoid className="mt-5 text-base leading-relaxed text-muted md:text-lg">{lede}</p>
          {updated ? <p className="mt-3 text-xs text-faint">{fill(t('prUpdated'), { date: updated })}</p> : null}
        </div>

        <div className="mt-8 flex justify-center md:mt-10">
          <SegmentedPills
            ariaLabel={t('blIntervalAria')}
            size="lg"
            value={interval}
            onChange={setInterval}
            buttonClassName="font-semibold"
            options={[
              { value: 'monthly', label: t('blMonthly') },
              {
                value: 'annual',
                label: (
                  <span className="flex items-center gap-2">
                    {t('blAnnual')}
                    <span className="rounded-md bg-accent px-1.5 py-0.5 text-[11px] text-[#1C1A14]">{fill(t('prSaveYearly'), { n: BEST_SAVING })}</span>
                  </span>
                ),
              },
            ]}
          />
        </div>

        <div data-grid-avoid className="mt-8 md:mt-14">
          <PlanCards
            interval={interval}
            start={FEATURED}
            action={(k) => {
              const label = t(k === 'free' ? 'prStartFree' : 'prStartZero');
              const look = `btn btn-lg w-full ${PLANS[k].featured ? 'btn-primary' : k === 'free' ? 'btn-ghost' : 'btn-bolt'}`;
              // Sales closed: greyed, not a link, so nobody reaches checkout.
              if (k !== 'free' && !PAID_PLANS_OPEN) return <span aria-disabled="true" className={`${look} cursor-not-allowed opacity-50`}>{label}</span>;
              return <Link href={k === 'free' ? '/login' : '/billing'} className={look}>{label}</Link>;
            }}
          />
        </div>

        <div data-grid-avoid className="mx-auto mt-8 max-w-3xl text-center">
          <p className="text-sm leading-relaxed text-soft">{t('prTrialNote')}</p>
          <p className="mt-2 text-xs text-muted">{t('prFoot')}</p>
        </div>

        <div className="mt-14 grid gap-9 border-t border-line pt-10 md:mt-20 md:grid-cols-2 md:gap-14">
          <div>
            <h2 className="text-lg">{t('prChannels')}</h2>
            <div className="mt-4 flex flex-wrap gap-3">
              {CHANNELS.map((c) => (
                <span key={c} title={c === 'x' ? t('prXPaid') : undefined}><BrandIcon provider={c} className="h-7 w-7" /></span>
              ))}
            </div>
          </div>
          <div>
            <h2 className="text-lg">{t('prIntegrations')}</h2>
            <div className="mt-4 flex flex-wrap items-center gap-3 text-ink">
              {INTEGRATIONS.map((id) => <span key={id} title={id}><SourceMark id={id} className={mark} /></span>)}
              {AI_APPS.map((id) => <span key={id} title={id}><AiMark id={id} className={mark} /></span>)}
              <span className="text-sm text-muted">{t('prAndMore')}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
