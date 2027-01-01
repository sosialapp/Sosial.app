'use client';

/**
 * People from a list (p374): a CSV file or cells copied from a spreadsheet.
 * The file is read in the browser; only phone numbers and names are sent.
 */

import { useMemo, useState } from 'react';
import { Check, LoaderCircle, Upload } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import { MAX_TAGS, addTags } from '@/lib/crm';
import { IMPORT_CHUNK, IMPORT_MAX, countryCode, guessColumns, parseTable, readPeople, type Columns } from '@/lib/leads';
import { createClient } from '@/lib/supabase/client';

export interface WaNumber {
  id: string;
  name: string;
  phone: string | null;
}

interface Result {
  added: number;
  updated: number;
  stopped: number;
}

const n = (v: number) => v.toLocaleString('en');
const people = (v: number) => `${n(v)} ${v === 1 ? 'person' : 'people'}`;

export default function ImportDialog({ numbers, onClose, onDone }: { numbers: WaNumber[]; onClose: () => void; onDone: () => void }) {
  const [number, setNumber] = useState(numbers[0].id);
  const chosen = numbers.find((x) => x.id === number) ?? numbers[0];
  const [cc, setCc] = useState(countryCode(numbers[0].phone) || '60');
  const [rows, setRows] = useState<string[][] | null>(null);
  const [cols, setCols] = useState<Columns>({ phone: 0, name: -1, header: false });
  const [pasted, setPasted] = useState('');
  const [tags, setTags] = useState('');
  const [agreed, setAgreed] = useState<'yes' | 'no' | null>(null);
  const [how, setHow] = useState('');
  const [sent, setSent] = useState<number | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const read = useMemo(() => (rows ? readPeople(rows, cols, cc) : null), [rows, cols, cc]);
  const busy = sent !== null;

  const take = (text: string) => {
    const table = parseTable(text);
    if (!table.length) return setErr('There is nothing in this list.');
    if (table.length > IMPORT_MAX + 1) return setErr(`A list can have up to ${n(IMPORT_MAX)} people. Split it in parts.`);
    setErr(null);
    setCols(guessColumns(table, cc));
    setRows(table);
  };
  const takeFile = async (f: File | undefined) => {
    if (!f) return;
    if (/\.(xlsx?|numbers|ods)$/i.test(f.name)) return setErr('Open the file in Excel or Google Sheets, save it as CSV, then choose the CSV file.');
    if (f.size > 5_000_000) return setErr('This file is too big. Keep only names and phone numbers, up to 5 MB.');
    const bytes = await f.arrayBuffer();
    // Excel on Windows still writes older files that are not UTF-8.
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder(new Uint8Array(bytes)[0] === 0xff ? 'utf-16le' : 'windows-1252').decode(bytes);
    }
    if (text.includes('\0')) return setErr('We cannot read this file. Save it as CSV and choose it again.');
    take(text);
  };

  const add = async () => {
    if (!rows) return pasted.trim() ? take(pasted) : setErr('Choose a file or paste your list.');
    if (busy || !read) return;
    if (!read.people.length) return setErr('We found no phone numbers. Check the phone column and the country code.');
    if (!agreed) return setErr('Say if these people agreed to promotions.');
    if (agreed === 'yes' && !how.trim()) return setErr('Say how they agreed.');
    setErr(null);
    const total: Result = { added: 0, updated: 0, stopped: 0 };
    const sb = createClient();
    for (let i = 0; i < read.people.length; i += IMPORT_CHUNK) {
      setSent(i);
      const { data, error } = await sb.rpc('crm_import', {
        p_channel: number, p_people: read.people.slice(i, i + IMPORT_CHUNK), p_tags: addTags([], tags).slice(0, MAX_TAGS), p_how: agreed === 'yes' ? how.trim() : null,
      });
      if (error) {
        setSent(null);
        if (i) onDone();
        return setErr(i ? `${error.message} The first ${people(i)} are in. You can press Add again, nobody is added twice.` : error.message);
      }
      const r = data as Result;
      total.added += r.added;
      total.updated += r.updated;
      total.stopped += r.stopped;
    }
    setSent(null);
    setDone(total);
    onDone();
  };

  if (done) {
    return (
      <CrmDialog title="List added" onClose={onClose} onSubmit={onClose} foot={<button type="submit" data-first className="btn btn-bolt ml-auto min-w-24">Done</button>}>
        <div className="mt-4 flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent-soft"><Check className="h-5 w-5" aria-hidden="true" /></span>
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-bold">{people(done.added)} added</p>
            {done.updated ? <p className="text-soft">{people(done.updated)} already here. We kept their names and added the tags.</p> : null}
            {done.stopped ? <p className="text-soft">{people(done.stopped)} said no to promotions before. That stays.</p> : null}
          </div>
        </div>
      </CrmDialog>
    );
  }

  const width = rows ? Math.max(...rows.slice(0, 50).map((r) => r.length)) : 0;
  const colName = (i: number) => (cols.header && rows?.[0][i] ? rows[0][i] : `Column ${i + 1}`).slice(0, 40);
  const pick = (on: boolean) => `flex cursor-pointer items-start gap-2.5 rounded-2xl border px-3 py-2.5 text-sm transition ${on ? 'border-accent bg-accent-soft' : 'border-line hover:border-ink'}`;
  return (
    <CrmDialog
      title="Add a list"
      wide
      busy={busy}
      onClose={onClose}
      onSubmit={() => void add()}
      foot={
        <>
          {rows ? <button type="button" disabled={busy} onClick={() => { setRows(null); setErr(null); }} className="btn btn-ghost">Other list</button> : null}
          <button type="submit" disabled={busy} className="btn btn-bolt ml-auto min-w-24">
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {busy ? `${n(sent)} of ${n(read?.people.length ?? 0)}` : rows ? `Add ${people(read?.people.length ?? 0)}` : 'Next'}
          </button>
        </>
      }
    >
      {!rows ? (
        <>
          <label
            className="mt-3 flex cursor-pointer flex-col items-center gap-2 rounded-3xl border border-dashed border-line px-4 py-7 text-center transition focus-within:border-ink hover:border-ink"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void takeFile(e.dataTransfer.files[0]);
            }}
          >
            <Upload className="h-5 w-5 text-soft" aria-hidden="true" />
            <span className="text-sm font-bold">Choose a CSV file</span>
            <span className="text-xs text-muted">With a phone number on every row, and a name if you have it</span>
            <input data-first type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,.xlsx,.xls" className="sr-only" onChange={(e) => { void takeFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <label className="mt-3 block">
            <span className={fieldLabel}>Or paste from your spreadsheet</span>
            <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={4} placeholder={'Siti, 012-345 6789\nAli, +60 19-876 5432'} className={`${fieldText} resize-none`} />
          </label>
          <p className="mt-3 text-xs leading-relaxed text-muted">Only add people who know your business. Never add bought or collected numbers, WhatsApp can block you for it.</p>
        </>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="block min-w-0">
              <span className={fieldLabel}>Phone number</span>
              <select data-first value={cols.phone} onChange={(e) => setCols({ ...cols, phone: Number(e.target.value) })} className={fieldText}>
                {Array.from({ length: width }, (_, i) => <option key={i} value={i}>{colName(i)}</option>)}
              </select>
            </label>
            <label className="block min-w-0">
              <span className={fieldLabel}>Name</span>
              <select value={cols.name} onChange={(e) => setCols({ ...cols, name: Number(e.target.value) })} className={fieldText}>
                <option value={-1}>No names</option>
                {Array.from({ length: width }, (_, i) => <option key={i} value={i}>{colName(i)}</option>)}
              </select>
            </label>
            <label className="block min-w-0">
              <span className={fieldLabel}>Country code</span>
              <span className="relative block">
                <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base text-muted lg:text-sm" aria-hidden="true">+</span>
                <input value={cc} onChange={(e) => setCc(e.target.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 3))} inputMode="numeric" aria-label="Country code for numbers without one" className={`${fieldText} !pl-7`} />
              </span>
            </label>
            {numbers.length > 1 ? (
              <label className="block min-w-0">
                <span className={fieldLabel}>For your number</span>
                <select value={number} onChange={(e) => setNumber(e.target.value)} className={fieldText}>
                  {numbers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            ) : null}
          </div>
          <label className="mt-2.5 flex items-center gap-2 text-xs text-soft">
            <input type="checkbox" checked={cols.header} onChange={(e) => setCols({ ...cols, header: e.target.checked })} className="h-4 w-4 accent-[#F2A400]" />
            The first row holds titles
          </label>
          {read?.people.length ? (
            <ul className="mt-3 rounded-2xl bg-surface px-3 py-2 text-sm" aria-label="The first people in your list">
              {read.people.slice(0, 3).map((p) => (
                <li key={p.phone} className="flex items-baseline gap-3 py-0.5"><span className="min-w-0 flex-1 truncate">{p.name || 'No name'}</span><span className="shrink-0 tabular-nums text-soft">+{p.phone}</span></li>
              ))}
              {read.people.length > 3 ? <li className="py-0.5 text-xs text-muted">and {n(read.people.length - 3)} more</li> : null}
            </ul>
          ) : null}
          {read && (read.twice || read.unclear.length) ? (
            <p className="mt-2 text-xs leading-relaxed break-words text-muted">
              {read.twice ? `${n(read.twice)} came twice and count once. ` : ''}
              {read.unclear.length ? `${n(read.unclear.length)} left out, because the number is not clear: ${read.unclear.slice(0, 3).map((u) => u.slice(0, 30)).join(', ')}${read.unclear.length > 3 ? '…' : ''}` : ''}
            </p>
          ) : null}
          <label className="mt-3 block">
            <span className={fieldLabel}>Tags for everyone in this list</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} maxLength={120} placeholder="Raya 2027, Shop visitors (optional)" className={fieldText} />
          </label>
          <fieldset className="mt-3">
            <legend className={fieldLabel}>Did these people agree to get promotions from {chosen.name} on WhatsApp?</legend>
            <div className="space-y-2">
              <label className={pick(agreed === 'yes')}>
                <input type="radio" name="agreed" checked={agreed === 'yes'} onChange={() => { setAgreed('yes'); setErr(null); }} className="mt-0.5 h-4 w-4 shrink-0 accent-[#F2A400]" />
                <span className="font-bold">Yes, all of them</span>
              </label>
              <label className={pick(agreed === 'no')}>
                <input type="radio" name="agreed" checked={agreed === 'no'} onChange={() => { setAgreed('no'); setErr(null); }} className="mt-0.5 h-4 w-4 shrink-0 accent-[#F2A400]" />
                <span><span className="block font-bold">No, or I am not sure</span><span className="block text-xs text-muted">We add them without promotions</span></span>
              </label>
            </div>
          </fieldset>
          {agreed === 'yes' ? (
            <label className="mt-3 block">
              <span className={fieldLabel}>How did they agree?</span>
              <input value={how} onChange={(e) => setHow(e.target.value)} maxLength={120} placeholder="Ticked the box on our order form" className={fieldText} />
              <span className="mt-1 block text-xs text-muted">Saved on every card with today&apos;s date, in case WhatsApp or a customer asks.</span>
            </label>
          ) : null}
        </>
      )}
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
    </CrmDialog>
  );
}
