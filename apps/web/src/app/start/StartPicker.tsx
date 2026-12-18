'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { COMING_SOON, ORDER, providerLabel, type ProviderId } from '@/components/ConnectPanel';
import { Check } from '@/components/icons';
import { canConnectProvider, type PlanKey } from '@/lib/billing/plans';
import { SETUP_KEY } from '@/lib/setupPicks';
import { createClient } from '@/lib/supabase/client';
import type { SetupKind } from '@/lib/connectEvents';

type Copy = Record<'stEyebrow' | 'stTitle' | 'stSub' | 'stPicked' | 'stGo' | 'stSkip' | 'stPaid' | 'stFree', string>;

/** Funnel (p263): went on or skipped. Best effort, never delays the user. */
function logSetup(kind: SetupKind, workspaceId: string, detail: string | null) {
  try {
    void Promise.resolve(
      createClient().rpc('log_connect_event', {
        p_provider: 'setup',
        p_kind: kind,
        p_detail: detail,
        p_workspace_id: workspaceId,
        p_client: 'web',
      }),
    ).catch(() => {});
  } catch {
    /* analytics only */
  }
}

/** Bento tiles of every network; tap to pick, then go connect them. */
export default function StartPicker({ plan, copy, workspaceId }: { plan: PlanKey; copy: Copy; workspaceId: string }) {
  const router = useRouter();
  const [picked, setPicked] = useState<ProviderId[]>([]);
  const providers = ORDER.filter((p) => !COMING_SOON.includes(p) && p !== 'tiktok_business');

  const toggle = (p: ProviderId) =>
    setPicked((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));

  const go = () => {
    logSetup('setup_go', workspaceId, picked.join(','));
    try {
      localStorage.setItem(SETUP_KEY, JSON.stringify(picked));
    } catch {
      /* the URL carries the picks anyway */
    }
    router.push(`/channels?setup=${encodeURIComponent(picked.join(','))}`);
  };

  const skip = () => {
    logSetup('setup_skip', workspaceId, null);
    try {
      localStorage.removeItem(SETUP_KEY);
    } catch {}
    router.push('/dashboard');
  };

  return (
    <>
      <div className="mx-auto mb-8 max-w-xl text-center">
        <p className="eyebrow mb-2">{copy.stEyebrow}</p>
        <h1 className="font-display text-2xl font-extrabold leading-tight tracking-tight sm:text-3xl">{copy.stTitle}</h1>
        <p className="mt-2 text-sm text-muted">{copy.stSub}</p>
      </div>

      <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6" role="group" aria-label={copy.stTitle}>
        {providers.map((p) => {
          const on = picked.includes(p);
          const paid = !canConnectProvider(plan, p);
          return (
            <button
              key={p}
              type="button"
              aria-pressed={on}
              aria-label={paid ? `${providerLabel(p)} (${copy.stPaid})` : providerLabel(p)}
              onClick={() => toggle(p)}
              className={`relative flex aspect-square flex-col items-center justify-center gap-2 rounded-2xl border p-2 text-center transition ${
                on
                  ? 'border-ink bg-card shadow-sm ring-2 ring-accent'
                  : 'border-line bg-card hover:-translate-y-0.5 hover:border-ink/25 hover:shadow-sm'
              }`}
            >
              {on ? (
                <span className="absolute top-2 right-2 grid h-5 w-5 place-items-center rounded-full bg-accent text-on-accent">
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                </span>
              ) : null}
              <BrandIcon provider={p as BrandProvider} className="h-10 w-10 sm:h-11 sm:w-11" />
              <span className="w-full truncate text-[12px] font-bold sm:text-[13px]">{providerLabel(p)}</span>
              {paid ? (
                <span className="absolute top-2 left-2 rounded-full bg-ink px-1.5 py-0.5 text-[9px] font-bold text-paper">{copy.stPaid}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Sticky footer: always reachable on a phone, however many tiles. */}
      <div className="sticky bottom-0 mt-8 -mx-4 border-t border-line bg-bone/95 px-4 py-4 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border">
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
          <p className="text-xs text-muted">
            {picked.length ? copy.stPicked.replace('{n}', String(picked.length)) : plan === 'free' ? copy.stFree : copy.stSub}
          </p>
          {/* Connecting is the step that matters; skipping stays one tap away
              as a quiet link rather than a second button of equal weight. */}
          <div className="flex w-full flex-col-reverse items-center gap-2 sm:w-auto sm:flex-row sm:gap-4">
            <button
              type="button"
              onClick={skip}
              className="px-2 py-1.5 text-xs font-bold text-muted underline-offset-2 hover:text-ink hover:underline"
            >
              {copy.stSkip}
            </button>
            <button type="button" onClick={go} disabled={!picked.length} className="btn btn-primary w-full sm:w-auto">
              {copy.stGo}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
