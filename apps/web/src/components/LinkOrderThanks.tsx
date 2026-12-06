'use client';

import { useEffect, useState } from 'react';
import { formatBytes } from '@/lib/linkSelling';

interface Download { name: string; size: number; url: string }

type Shown =
  | { kind: 'checking' }
  | { kind: 'paid'; title: string; email: string | null; delivery?: string; files: Download[] }
  | { kind: 'pending' }
  | { kind: 'problem'; text: string };

const SELL_ERRORS: Record<string, string> = {
  seller_not_ready: 'This shop can’t take payments right now. Try again later.',
  not_for_sale: 'That item isn’t for sale any more.',
  unavailable: 'Checkout isn’t available right now. Try again in a moment.',
};

/**
 * The card a buyer sees back on a link page after Stripe Checkout (p200):
 * ?order=<session> → "Payment received", plus the download or private link
 * for digital goods (api/sell/order checks the payment first). ?sell=<reason>
 * → why checkout didn't open. Clears the address once read, unless it leads
 * to a download.
 */
export default function LinkOrderThanks({ pageId }: { pageId: string }) {
  const [shown, setShown] = useState<Shown | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const order = q.get('order');
    const sell = q.get('sell');
    if (!order && !sell) return;
    const clear = () => window.history.replaceState(null, '', window.location.pathname);
    if (sell) {
      clear();
      setShown({ kind: 'problem', text: SELL_ERRORS[sell] ?? SELL_ERRORS.unavailable });
      return;
    }
    setShown({ kind: 'checking' });
    let tries = 0;
    const look = async () => {
      tries += 1;
      const res = await fetch(`/api/sell/order?s=${encodeURIComponent(order!)}&p=${encodeURIComponent(pageId)}`, { cache: 'no-store' }).catch(() => null);
      const body = res ? ((await res.json().catch(() => null)) as { paid?: boolean; pending?: boolean; title?: string; email?: string | null; delivery?: string; files?: Download[] } | null) : null;
      if (body?.paid) {
        const files = body.files ?? [];
        // A download keeps its address, so the buyer can bookmark the way back to it.
        if (!body.delivery && !files.length) clear();
        setShown({ kind: 'paid', title: body.title ?? '', email: body.email ?? null, delivery: body.delivery, files });
      }
      // A bank payment can take a little while to settle: look again a few times.
      else if (body?.pending && tries < 4) setTimeout(look, 2500);
      else if (body?.pending) setShown({ kind: 'pending' });
      else setShown({ kind: 'problem', text: 'We couldn’t find that payment. If you were charged, check your email for the receipt.' });
    };
    void look();
  }, [pageId]);

  if (!shown) return null;
  const close = () => setShown(null);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="lp-thanks-title" className="fixed inset-0 z-[80] grid place-items-center bg-black/45 p-4" onClick={close}>
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 text-center text-[#1c1a14] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        {shown.kind === 'checking' ? (
          <p id="lp-thanks-title" className="text-sm font-semibold">Checking your payment…</p>
        ) : shown.kind === 'paid' ? (
          <>
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[#E3F6EC] text-xl" aria-hidden="true">✓</div>
            <h2 id="lp-thanks-title" className="mt-3 text-lg font-extrabold tracking-tight">Payment received</h2>
            <p className="mt-1 text-sm text-[#5c584c]">
              Thank you for buying{shown.title ? <> <b>{shown.title}</b></> : null}.{shown.email ? <> A receipt is on its way to {shown.email}.</> : null}
            </p>
            {shown.files.length ? (
              <ul className="mt-4 space-y-2 text-left">
                {shown.files.map((f) => (
                  <li key={f.url}>
                    <a href={f.url} download={f.name} className="flex items-center gap-3 rounded-2xl bg-[#f4f1ea] px-3 py-2.5 hover:bg-[#ece7dc]">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#1c1a14] text-white" aria-hidden="true">
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m0 0-4-4m4 4 4-4M5 21h14" /></svg>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold">{f.name}</span>
                        <span className="block text-[11px] text-[#8a8577]">{formatBytes(f.size)} · Download</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            {shown.delivery ? (
              <a href={shown.delivery} target="_blank" rel="noopener noreferrer" className="mt-4 flex h-11 items-center justify-center rounded-full bg-[#1c1a14] text-sm font-bold text-white">
                {shown.files.length ? 'Open your link' : 'Get your download'}
              </a>
            ) : null}
            {shown.delivery || shown.files.length ? <p className="mt-2 text-[11px] text-[#8a8577]">Bookmark this page to come back to your {shown.files.length > 1 ? 'downloads' : 'download'}.</p> : null}
          </>
        ) : shown.kind === 'pending' ? (
          <>
            <h2 id="lp-thanks-title" className="text-lg font-extrabold tracking-tight">Payment on its way</h2>
            <p className="mt-1 text-sm text-[#5c584c]">Your bank is still confirming it. You’ll get a receipt by email once it clears.</p>
          </>
        ) : (
          <>
            <h2 id="lp-thanks-title" className="text-lg font-extrabold tracking-tight">Checkout didn’t open</h2>
            <p className="mt-1 text-sm text-[#5c584c]">{shown.text}</p>
          </>
        )}
        {shown.kind !== 'checking' ? (
          <button type="button" onClick={close} className="mt-4 h-10 w-full rounded-full text-sm font-bold text-[#5c584c] hover:bg-[#f4f1ea]">
            Close
          </button>
        ) : null}
      </div>
    </div>
  );
}
