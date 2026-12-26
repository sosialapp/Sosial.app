import Image from 'next/image';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import ThemeScope from '@/components/ThemeScope';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getLocale } from '@/lib/i18n/server';
import { translator } from '@/lib/i18n/locales';
import { authMessages } from '@/lib/i18n/auth';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { deviceOf, logConnect } from '@/lib/connectEvents';
import StartPicker from './StartPicker';

export const metadata = { title: 'Pick your channels', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * First step after a new account signs up (/auth/callback sends new accounts
 * here): "Which channels do you want to connect?". The picks open the Connect
 * page with those channels first and a progress bar (ConnectPanel `setup`).
 */
export default async function StartPage({ searchParams }: { searchParams: Promise<{ trial?: string }> }) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login?next=/start');
  const fromCheckout = (await searchParams).trial === 'on';
  let ent = await getEntitlement(ctx.workspace.id);
  // Stripe's webhook switches the trial on; it can land just after the visitor does.
  for (let i = 0; fromCheckout && !ent.active && i < 4; i++) {
    await new Promise((r) => setTimeout(r, 750));
    ent = await getEntitlement(ctx.workspace.id);
  }
  const { plan } = ent;
  // Arrived from a trial button (/trial/start) and the trial is running.
  const trialOn = fromCheckout && ent.status === 'trialing' && !!ent.currentPeriodEnd;
  // Funnel (p263): this step was shown. Best effort, never blocks the page.
  await logConnect(await createClient(), 'setup', 'setup_view', {
    workspaceId: ctx.workspace.id,
    detail: deviceOf((await headers()).get('user-agent')),
  });
  const t = translator(authMessages, await getLocale());
  const keys = ['stEyebrow', 'stTitle', 'stSub', 'stPicked', 'stGo', 'stSkip', 'stPaid', 'stFree'] as const;
  const copy = Object.fromEntries(keys.map((k) => [k, t(k)])) as Record<(typeof keys)[number], string>;

  return (
    <ThemeScope site>
      <main className="min-h-screen bg-bone px-4 py-10 text-ink sm:py-14">
        <div className="mx-auto w-full max-w-4xl">
          <div className="mb-8 flex items-center justify-center gap-2.5">
            <Image src="/bolt.png" alt="" width={30} height={30} />
            <span className="font-display text-xl font-extrabold tracking-tight">Sosial</span>
          </div>
          {trialOn ? (
            <p role="status" className="mx-auto mb-6 max-w-2xl rounded-2xl border border-[#E5A400] bg-[#FFF5D6] px-4 py-3 text-center text-sm font-bold text-[#1C1A14]">
              {t('stTrialOn').replace('{date}', new Date(ent.currentPeriodEnd as string).toLocaleDateString(await getLocale(), { month: 'long', day: 'numeric' }))}
            </p>
          ) : null}
          <StartPicker plan={plan} copy={copy} workspaceId={ctx.workspace.id} />
        </div>
      </main>
    </ThemeScope>
  );
}
