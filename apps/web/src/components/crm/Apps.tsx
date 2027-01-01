'use client';

/** Apps (p381): what brings people and sales into the CRM by itself. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Link2, LoaderCircle, Plus } from '@/components/icons';
import { errorBox, when } from '@/components/community/parts';
import CrmDialog from '@/components/crm/CrmDialog';
import CrmFrame from '@/components/crm/CrmFrame';
import ShopConnect, { callShops } from '@/components/crm/ShopConnect';
import { ShopMark } from '@/components/crm/ShopMark';
import { agoText } from '@/lib/crm';
import { shopHost, shopProblem, type CrmApps, type CrmShop } from '@/lib/crmShops';
import { createClient } from '@/lib/supabase/client';

const pill = 'inline-flex h-9 items-center gap-1.5 rounded-full border border-line px-3.5 text-xs font-bold text-soft transition hover:border-ink hover:text-ink';
const card = 'flex min-w-0 flex-col rounded-3xl bg-card p-4 sm:p-5';
const On = () => <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-[#e3f4e9] px-2.5 text-xs font-bold text-[#14663a] dark:bg-[#16331f] dark:text-[#a9e2bd]"><Check className="h-3.5 w-3.5" aria-hidden="true" />On</span>;

export default function Apps({ workspaceId, initial, back }: {
  workspaceId: string;
  initial: CrmApps;
  /** Just back from the shop's own page. */
  back?: { ref: string; approved: boolean };
}) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  /** The address to connect; '' is a new one. */
  const [connect, setConnect] = useState<string | null>(null);
  const [off, setOff] = useState<CrmShop | null>(null);
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(!!back?.approved);

  const load = useCallback(async () => {
    const { data: d, error } = await createClient().rpc('crm_apps', { p_workspace: workspaceId });
    if (error) return setErr(error.message);
    setData(d as CrmApps);
  }, [workspaceId]);
  const done = useCallback(async (name: string) => {
    setConnect(null);
    setErr(null);
    setSaid(`${name} is connected. Its orders of the last 12 months are coming in.`);
    await load();
  }, [load]);

  const once = useRef(false);
  useEffect(() => {
    if (!back || once.current) return;
    once.current = true;
    // The reference works one time: out of the address, so a reload does not try again.
    window.history.replaceState(null, '', '/crm/apps');
    if (!back.approved) return setErr('You did not approve it in your shop. Nothing changed.');
    void callShops<{ name: string }>({ action: 'finish', ref: back.ref })
      .then((r) => done(r.name))
      .catch((e: Error) => setErr(e.message))
      .finally(() => setFinishing(false));
  }, [back, done]);

  // Orders come in while they watch: quick at first, then now and then.
  const coming = data.shops.some((s) => !s.synced_at && !s.error);
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === 'visible' && void load(), coming ? 4000 : 30_000);
    return () => window.clearInterval(t);
  }, [load, coming]);

  const disconnect = async () => {
    if (!off) return;
    setBusy(true);
    try {
      await callShops({ action: 'off', shop: off.id });
      setOff(null);
      setSaid(null);
      setErr(null);
      await load();
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not disconnect. Try again.');
      setOff(null);
    }
    setBusy(false);
  };

  return (
    <CrmFrame title="apps">
      {err ? <p className={`${errorBox} mb-3`} role="alert">{err}</p> : null}
      {said ? <p className="mb-3 flex items-center gap-2 rounded-3xl bg-card px-4 py-3 text-sm" role="status"><Check className="h-4 w-4 shrink-0 text-[#1f9d55]" aria-hidden="true" />{said}</p> : null}
      <ul className="grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data.shops.map((s) => {
          const problem = shopProblem(s);
          return (
            <li key={s.id} className={card}>
              <div className="flex items-center gap-3">
                <ShopMark />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-bold">{s.name}</h2>
                  <a href={s.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-xs text-muted transition hover:text-ink"><span className="truncate">{shopHost(s.url)}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" /></a>
                </div>
                {problem ? null : <On />}
              </div>
              {problem ? <p className="mt-3 text-sm text-[#9F2F2D] dark:text-[#f2a8a8]" role="alert">{problem.text}</p> : null}
              <p className="mt-3 flex-1 text-sm text-soft" suppressHydrationWarning>
                {!s.synced_at && !problem ? <><LoaderCircle className="mr-1.5 inline h-3.5 w-3.5 animate-spin align-[-2px]" aria-hidden="true" />Getting your older orders. {s.orders ? `${s.orders.toLocaleString('en')} so far.` : ''}</>
                  : s.orders ? `${s.orders.toLocaleString('en')} ${s.orders === 1 ? 'order' : 'orders'} in your CRM.${s.last_at ? ` The last one ${agoText(when(s.last_at))}.` : ''}` : 'No orders yet. The next one shows up by itself.'}
              </p>
              {data.can_manage ? (
                <div className="mt-4 flex flex-wrap gap-2">
                  {problem?.again ? <button type="button" onClick={() => setConnect(s.url)} className="btn btn-bolt h-9 px-4 text-xs">Connect again</button> : null}
                  <button type="button" onClick={() => setOff(s)} className={pill}>Disconnect</button>
                </div>
              ) : null}
            </li>
          );
        })}
        <li className={card}>
          <div className="flex items-center gap-3">
            <ShopMark />
            <div className="min-w-0 flex-1"><h2 className="truncate text-base font-bold">WooCommerce</h2><p className="truncate text-xs text-muted">Shops made with WordPress</p></div>
          </div>
          <p className="mt-3 flex-1 text-sm text-soft">Paid orders become customers. Orders that are not paid yet become leads, so you can follow up.</p>
          <div className="mt-4">
            {!data.can_manage ? <p className="text-xs text-muted">Ask an owner or admin of your team to connect a shop.</p> : (
              <button type="button" disabled={finishing} onClick={() => { setSaid(null); setErr(null); setConnect(''); }} className={data.shops.length ? pill : 'btn btn-bolt h-9 px-4 text-xs'}>
                {finishing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                {finishing ? 'Connecting your shop' : data.shops.length ? 'Add another shop' : 'Connect'}
              </button>
            )}
          </div>
        </li>
        <li className={card}>
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#8A5A00] text-white"><Link2 className="h-1/2 w-1/2" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><h2 className="truncate text-base font-bold">Link page</h2><p className="truncate text-xs text-muted">Forms and sales</p></div>
            <On />
          </div>
          <p className="mt-3 flex-1 text-sm text-soft">People who fill in a form become leads. People who buy become customers.</p>
          <div className="mt-4"><Link href="/link-page" className={pill}>Open your link pages</Link></div>
        </li>
      </ul>

      {connect !== null ? <ShopConnect url={connect} onClose={() => setConnect(null)} onDone={(name) => void done(name)} /> : null}
      {off ? (
        <CrmDialog
          title={`Disconnect ${off.name}?`}
          busy={busy}
          onClose={() => setOff(null)}
          foot={<><button type="button" disabled={busy} onClick={() => setOff(null)} className="btn btn-ghost ml-auto">Keep it</button><button type="button" data-first disabled={busy} onClick={() => void disconnect()} className="btn btn-primary">{busy ? 'Disconnecting' : 'Disconnect'}</button></>}
        >
          <p className="mt-2 text-sm text-soft">New orders stop coming in. The customers and sales you have stay here.</p>
          <p className="mt-2 text-sm text-soft">To take back the key too, open WooCommerce, Settings, Advanced, REST API in your shop and revoke the one called Sosial.</p>
        </CrmDialog>
      ) : null}
    </CrmFrame>
  );
}
