'use client';

import Link from 'next/link';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { providerLabel, type ProviderId } from '@/components/ConnectPanel';
import { canConnectProvider, type PlanKey } from '@/lib/billing/plans';

/** The networks people connect most (production counts, Nov 2026). */
const POPULAR: ProviderId[] = ['instagram', 'tiktok', 'youtube', 'facebook', 'threads', 'linkedin', 'x', 'bluesky'];

type Copy = Record<
  'cfEyebrow' | 'cfTitle' | 'cfReTitle' | 'cfSub' | 'cfAll' | 'cfPaid' | 'cfMemberTitle' | 'cfMemberSub' | 'cfSteps',
  string
>;

/**
 * Dashboard hero while a workspace has no working account: one job on the
 * page, connect a network. Each tile opens Channels with that network first
 * (ConnectPanel `setup`). Members who cannot connect are told who can.
 */
export default function ConnectFirst({
  plan,
  canManage,
  hadChannels,
  copy,
}: {
  plan: PlanKey;
  canManage: boolean;
  hadChannels: boolean;
  copy: Copy;
}) {
  if (!canManage) {
    return (
      <section className="card mt-5 p-6 text-center sm:p-8" aria-label={copy.cfMemberTitle}>
        <h2 className="font-display text-xl font-extrabold tracking-tight">{copy.cfMemberTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-muted">{copy.cfMemberSub}</p>
      </section>
    );
  }

  return (
    <section className="card mt-5 overflow-hidden" aria-labelledby="connect-first-title" data-tour="dashboard-connect">
      <div className="h-1.5 bg-accent" aria-hidden="true" />
      <div className="p-5 sm:p-8">
        <p className="eyebrow mb-2">{copy.cfEyebrow}</p>
        <h2 id="connect-first-title" className="font-display text-2xl font-extrabold leading-tight tracking-tight sm:text-3xl">
          {hadChannels ? copy.cfReTitle : copy.cfTitle}
        </h2>
        <p className="mt-2 max-w-xl text-sm text-muted">{copy.cfSub}</p>

        <div className="mt-6 grid grid-cols-4 gap-2.5 sm:grid-cols-8">
          {POPULAR.map((p) => {
            const paid = !canConnectProvider(plan, p);
            return (
              <Link
                key={p}
                href={`/channels?setup=${p}`}
                aria-label={paid ? `${providerLabel(p)} (${copy.cfPaid})` : providerLabel(p)}
                className="relative flex aspect-square flex-col items-center justify-center gap-1.5 rounded-2xl border border-line bg-card p-1 text-center transition hover:-translate-y-0.5 sm:p-2 hover:border-ink/25 hover:shadow-sm"
              >
                <BrandIcon provider={p as BrandProvider} className="h-8 w-8 sm:h-9 sm:w-9" />
                <span className="w-full truncate text-[10px] font-bold tracking-tight sm:text-xs sm:tracking-normal">{providerLabel(p)}</span>
                {paid ? (
                  <span className="absolute top-1.5 left-1.5 rounded-full bg-ink px-1.5 py-0.5 text-[8px] font-bold text-paper">
                    {copy.cfPaid}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-bold text-faint">{copy.cfSteps}</p>
          <Link href="/channels" className="btn btn-bolt btn-sm !h-9">
            {copy.cfAll}
          </Link>
        </div>
      </div>
    </section>
  );
}
