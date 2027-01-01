import { getLocale } from '@/lib/i18n/server';
import { navMessages } from '@/lib/i18n/nav';
import PageHeader from '@/components/ui/page-header';
import { redirect } from 'next/navigation';
import BillingPanel from '@/components/BillingPanel';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getUsage } from '@/lib/billing/usage';
import { pricesConfigured } from '@/lib/billing/stripe';
import { failedPayment } from '@/lib/billing/pastDue';
import { trialAvailable } from '@/lib/billing/trial';

export const metadata = { title: 'Billing' };


export const dynamic = 'force-dynamic';

/** Billing: current plan, interval, price, period, usage, changes + cancellation. */
export default async function BillingPage({ searchParams }: { searchParams: Promise<{ credits?: string }> }) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');

  const entitlement = await getEntitlement(ctx.workspace.id);
  const usage = await getUsage(ctx.workspace.id, entitlement.plan);
  const failed = await failedPayment(ctx.workspace.id);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-6 sm:px-6 lg:mx-0 lg:p-0">
      <PageHeader title={navMessages[await getLocale()].billing}>
      <p className="eyebrow">Workspace</p>
      <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">Billing</h1>
      <p className="mt-1 text-sm text-muted">
        {ctx.workspace.name} · plan, invoices and usage
      </p>
      </PageHeader>
      <div className="mt-4 lg:mt-0">
        <BillingPanel
          entitlement={{
            plan: entitlement.plan,
            billingInterval: entitlement.billingInterval,
            status: entitlement.status,
            currentPeriodStart: entitlement.currentPeriodStart,
            currentPeriodEnd: entitlement.currentPeriodEnd,
            cancelAtPeriodEnd: entitlement.cancelAtPeriodEnd,
            active: entitlement.active,
            provider: entitlement.provider,
          }}
          failedPayment={failed}
          usage={usage}
          stripeReady={pricesConfigured()}
          creditsAdded={(await searchParams).credits === 'added'}
          trialEligible={!entitlement.active && (await trialAvailable(ctx.workspace.id))}
        />
      </div>
    </div>
  );
}
