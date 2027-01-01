'use client';

/** Connecting a WooCommerce shop (p381): its address, then a yes on the shop's own page. Or with keys made by hand. */

import { useState } from 'react';
import { LoaderCircle } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import { cleanShopUrl } from '@/lib/crmShops';

export async function callShops<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/crm/shops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = (await res?.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res?.ok || !d) throw new Error(d?.error ?? 'Could not reach Sosial. Try again.');
  return d;
}

export default function ShopConnect({ url: first = '', onClose, onDone }: {
  /** Connect this one again. */
  url?: string;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const [url, setUrl] = useState(first.replace(/^https:\/\//, ''));
  const [byHand, setByHand] = useState(false);
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!cleanShopUrl(url)) return setErr('Type the address of your shop, like myshop.com.');
    setBusy(true);
    setErr(null);
    try {
      if (byHand) {
        const r = await callShops<{ name: string }>({ action: 'keys', url, key, secret });
        setKey('');
        setSecret('');
        return onDone(r.name);
      }
      const r = await callShops<{ url: string }>({ action: 'start', url });
      // Stays busy: the browser is leaving for the shop.
      window.location.assign(r.url);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not connect. Try again.');
      setBusy(false);
    }
  };

  return (
    <CrmDialog
      title="Connect WooCommerce"
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
      foot={
        <button type="submit" disabled={busy || !url.trim() || (byHand && (!key.trim() || !secret.trim()))} className="btn btn-bolt ml-auto min-w-28">
          {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          {busy ? 'Connecting' : byHand ? 'Connect' : 'Go to my shop'}
        </button>
      }
    >
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
      <label className="mt-3 block">
        <span className={fieldLabel}>Address of your shop</span>
        <input data-first inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="myshop.com" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={300} className={fieldText} />
      </label>
      {byHand ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-soft">In WordPress open WooCommerce, Settings, Advanced, REST API. Add a key with Read/Write and paste both here.</p>
          <label className="block">
            <span className={fieldLabel}>Consumer key</span>
            <input autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="ck_" value={key} onChange={(e) => setKey(e.target.value)} maxLength={60} className={fieldText} />
          </label>
          <label className="block">
            <span className={fieldLabel}>Consumer secret</span>
            <input type="password" autoComplete="off" placeholder="cs_" value={secret} onChange={(e) => setSecret(e.target.value)} maxLength={60} className={fieldText} />
          </label>
          <p className="text-xs text-muted">The keys are stored encrypted and are never shown again.</p>
        </div>
      ) : (
        <>
          <p className="mt-3 text-sm text-soft">Your shop opens and asks if Sosial may connect. Press Approve there and you come back here.</p>
          <p className="mt-2 text-sm text-soft">It says &quot;read and write&quot;. Sosial needs that to hear about new orders. It never changes your orders, products or prices.</p>
        </>
      )}
      <button type="button" disabled={busy} onClick={() => { setErr(null); setByHand(!byHand); }} className="mt-4 text-xs font-bold text-soft underline underline-offset-2 transition hover:text-ink">
        {byHand ? 'Approve it on my shop instead' : 'That page does not open? Use a key'}
      </button>
    </CrmDialog>
  );
}
