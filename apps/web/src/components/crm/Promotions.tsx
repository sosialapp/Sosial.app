'use client';

import { useState } from 'react';
import { when } from '@/components/community/parts';
import type { CustomerCardRow } from '@/lib/customerCards';

const chip = 'rounded-full border border-line px-2.5 py-1 text-xs font-bold text-soft transition hover:border-ink hover:text-ink disabled:opacity-50';

/** Did this person agree to promotions on WhatsApp, how and when (p374). WhatsApp only allows them after a yes. */
export default function Promotions({ card, by, busy, onChange }: {
  card: Pick<CustomerCardRow, 'promo' | 'promo_how' | 'promo_at' | 'promo_by'> | null;
  by: string | null;
  busy: boolean;
  onChange: (changes: { promo: 'yes' | 'no'; promo_how?: string }) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [how, setHow] = useState('');
  const promo = card?.promo ?? null;
  return (
    <section>
      <p className="text-[11px] font-bold uppercase tracking-wide text-faint">Promotions on WhatsApp</p>
      <p className="mt-2 text-sm font-bold">{promo === 'yes' ? 'Agreed' : promo === 'no' ? 'No promotions' : 'Not asked yet'}</p>
      <p className="mt-0.5 text-xs leading-relaxed break-words text-muted">
        {promo
          ? [card?.promo_how, card?.promo_at ? when(card.promo_at) : '', promo === 'yes' && by ? `saved by ${by}` : ''].filter(Boolean).join(' · ')
          : 'WhatsApp allows promotions only to people who said yes to your business.'}
      </p>
      {asking ? (
        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!how.trim() || busy) return;
            onChange({ promo: 'yes', promo_how: how.trim() });
            setAsking(false);
            setHow('');
          }}
        >
          <label className="block text-xs text-soft" htmlFor="cc-promo-how">How did they agree?</label>
          <input id="cc-promo-how" autoFocus value={how} maxLength={120} onChange={(e) => setHow(e.target.value)} placeholder="Said yes in this chat" className="field mt-1 w-full !py-2 text-base lg:text-sm" />
          <div className="mt-2 flex gap-1.5">
            <button type="submit" disabled={!how.trim() || busy} className="btn btn-primary !px-3 !py-1.5 !text-xs">Save</button>
            <button type="button" onClick={() => setAsking(false)} className={chip}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {promo !== 'yes' ? <button type="button" disabled={busy} onClick={() => setAsking(true)} className={chip}>They agreed</button> : null}
          {promo !== 'no' ? <button type="button" disabled={busy} onClick={() => onChange({ promo: 'no' })} className={chip}>No promotions</button> : null}
        </div>
      )}
    </section>
  );
}
