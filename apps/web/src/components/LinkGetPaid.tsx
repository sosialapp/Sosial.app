'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight, CreditCard } from '@/components/icons';
import { formatPrice, SELLER_COUNTRIES, type SellerStatus } from '@/lib/linkSelling';

interface Order {
  id: string;
  title: string;
  amount_total: number;
  currency: string;
  fee_amount: number;
  buyer_email: string | null;
  buyer_name: string | null;
  shipping: { name?: string | null; address?: Record<string, string | null> | null } | null;
  status: 'paid' | 'refunded' | 'partially_refunded';
  created_at: string;
}

interface Status {
  configured: boolean;
  canSell: boolean;
  fee: string;
  seller: SellerStatus;
  orders: Order[];
}

/** A guess at the seller's country from the browser's language ("en-MY" → MY). */
function guessCountry(): string {
  const region = typeof navigator !== 'undefined' ? navigator.language.split('-')[1]?.toUpperCase() : '';
  return SELLER_COUNTRIES.some((c) => c.code === region) ? region! : 'MY';
}

/** Stripe's "S" mark, for the buttons that open Stripe. */
function StripeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z" />
    </svg>
  );
}

/** Stripe's own purple, so the button reads as Stripe's sign-up. */
const STRIPE_BTN = 'inline-flex h-9 items-center gap-2 rounded-full bg-[#635BFF] px-4 text-sm font-bold text-white transition hover:bg-[#5249e0] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#635BFF]/50 disabled:opacity-60';

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const addressLine = (a: Record<string, string | null> | null | undefined) =>
  a ? [a.line1, a.line2, a.city, a.postal_code, a.state, a.country].filter(Boolean).join(', ') : '';

/**
 * The Shop section's "Get paid" card (p200): connect a Stripe account so
 * products can be sold right on the page, then the latest orders. Sosial's
 * fee on the plan is spelled out before anyone connects.
 */
export default function LinkGetPaid() {
  // null while loading; 'off' when the status can't be read (the card stays hidden).
  const [status, setStatus] = useState<Status | 'off' | null>(null);
  const [country, setCountry] = useState('MY');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCountry(guessCountry());
    let live = true;
    fetch('/api/sell/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: Status | null) => { if (live) setStatus(s ?? 'off'); })
      .catch(() => { if (live) setStatus('off'); });
    return () => { live = false; };
  }, []);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/sell/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country }) });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (body.url) {
        window.location.href = body.url;
        return;
      }
      setError(body.error || `Stripe didn’t answer (error ${res.status}). Try again.`);
    } catch {
      setError('Couldn’t reach Sosial. Check your connection and try again.');
    }
    setBusy(false);
  };

  if (!status) return <div className="mt-4 h-24 animate-pulse rounded-2xl bg-surface" aria-hidden="true" />;
  if (status === 'off' || !status.canSell) return null;
  const { seller } = status;

  return (
    <section aria-label="Get paid" className="mt-4 rounded-2xl border border-line p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-ink"><CreditCard className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">Get paid on your page</p>
          <p className="mt-0.5 text-xs text-muted">
            {seller.ready
              ? `Payments are on. Turn on “Sell on this page” in a product. Sosial’s fee is ${status.fee} per sale; Stripe’s own fees are separate.`
              : seller.connected
                ? seller.submitted
                  ? 'Stripe is checking your details. This usually takes a few minutes; selling turns on by itself.'
                  : 'Finish your Stripe sign-up to start selling.'
                : `Buyers pay by card and the money goes to your own Stripe account. Sosial’s fee is ${status.fee} per sale on your plan; Stripe’s own fees are separate.`}
          </p>
        </div>
      </div>

      {!status.configured ? (
        <p className="mt-3 text-xs font-semibold text-muted">Selling on link pages is being switched on. Check back soon.</p>
      ) : seller.ready ? (
        <a href="https://dashboard.stripe.com/" target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm mt-3 gap-1.5">
          <StripeMark className="h-4 w-4 text-[#635BFF]" />Payouts and refunds in Stripe<ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </a>
      ) : seller.connected ? (
        seller.submitted ? null : (
          <button type="button" onClick={() => void connect()} disabled={busy} className={`${STRIPE_BTN} mt-3`}><StripeMark className="h-4 w-4" />{busy ? 'Opening Stripe…' : 'Finish sign-up with Stripe'}</button>
        )
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="lp-sell-country">Your business’s country</label>
          <select id="lp-sell-country" value={country} onChange={(e) => setCountry(e.target.value)} className="h-9 rounded-xl bg-surface px-2 text-sm font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/40">
            {SELLER_COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          <button type="button" onClick={() => void connect()} disabled={busy} className={STRIPE_BTN}><StripeMark className="h-4 w-4" />{busy ? 'Opening Stripe…' : 'Connect with Stripe'}</button>
        </div>
      )}
      {!seller.connected && status.configured ? <p className="mt-2 text-[11px] text-faint">Pick where your business is. Stripe can’t change it later.</p> : null}
      {error ? <p className="mt-2 text-xs font-semibold text-red-700">{error}</p> : null}

      {seller.connected ? (
        <div className="mt-4">
          <p className="text-xs font-bold uppercase tracking-wide text-faint">Orders</p>
          {status.orders.length ? (
            <ul className="mt-2 divide-y divide-line">
              {status.orders.map((o) => (
                <li key={o.id} className="py-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-semibold text-ink">{o.title || 'Order'}</span>
                    <span className="shrink-0 text-sm font-bold text-ink">{formatPrice(o.amount_total, o.currency)}</span>
                  </div>
                  <p className="truncate text-xs text-muted">
                    {when(o.created_at)} · {o.buyer_name || o.buyer_email || 'Buyer'}
                    {o.status !== 'paid' ? ` · ${o.status === 'refunded' ? 'Refunded' : 'Part refunded'}` : ''}
                  </p>
                  {o.shipping?.address ? <p className="truncate text-[11px] text-faint">Ship to {o.shipping.name ? `${o.shipping.name}, ` : ''}{addressLine(o.shipping.address)}</p> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-muted">No orders yet. They show here as soon as someone pays.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
