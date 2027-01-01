'use client';

/** One person with a WhatsApp number (p378). A whole list goes through ImportDialog. */

import { useState } from 'react';
import { LoaderCircle, Upload } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import type { WaNumber } from '@/components/crm/ImportDialog';
import { countryCode, toPhone } from '@/lib/leads';
import { createClient } from '@/lib/supabase/client';

export default function AddPerson({ numbers, onList, onClose, onDone }: { numbers: WaNumber[]; onList: () => void; onClose: () => void; onDone: () => void }) {
  const [number, setNumber] = useState(numbers[0].id);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [how, setHow] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cc = countryCode(numbers.find((x) => x.id === number)?.phone) || '60';

  const add = async () => {
    if (busy) return;
    const full = toPhone(phone, cc);
    if (!full) return setErr(`Write the whole number, like +${cc} 12-345 6789.`);
    if (agreed && !how.trim()) return setErr('Say how they agreed.');
    setBusy(true);
    setErr(null);
    const { data, error } = await createClient().rpc('crm_import', { p_channel: number, p_people: [{ phone: full, name: name.trim() }], p_tags: [], p_how: agreed ? how.trim() : null });
    setBusy(false);
    if (error) return setErr(error.message);
    onDone();
    if ((data as { updated: number }).updated) return setErr(`+${full} was already here, so nobody was added.`);
    onClose();
  };

  return (
    <CrmDialog
      title="Add someone"
      busy={busy}
      onClose={onClose}
      onSubmit={() => void add()}
      foot={
        <>
          <button type="button" disabled={busy} onClick={onList} className="btn btn-ghost"><Upload className="h-4 w-4" aria-hidden="true" />Add a list</button>
          <button type="submit" disabled={busy} className="btn btn-bolt ml-auto min-w-24">{busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Add</button>
        </>
      }
    >
      <label className="mt-3 block">
        <span className={fieldLabel}>WhatsApp number</span>
        <input data-first type="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setErr(null); }} maxLength={30} placeholder={`+${cc} 12-345 6789`} autoComplete="off" className={fieldText} />
      </label>
      <label className="mt-3 block">
        <span className={fieldLabel}>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Siti" autoComplete="off" className={fieldText} />
      </label>
      {numbers.length > 1 ? (
        <label className="mt-3 block">
          <span className={fieldLabel}>For your number</span>
          <select value={number} onChange={(e) => setNumber(e.target.value)} className={fieldText}>{numbers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        </label>
      ) : null}
      <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-sm">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="h-4 w-4 shrink-0 accent-[#F2A400]" />
        They agreed to get promotions on WhatsApp
      </label>
      {agreed ? (
        <label className="mt-3 block">
          <span className={fieldLabel}>How did they agree?</span>
          <input value={how} onChange={(e) => setHow(e.target.value)} maxLength={120} placeholder="Asked in the shop" className={fieldText} />
        </label>
      ) : null}
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
    </CrmDialog>
  );
}
