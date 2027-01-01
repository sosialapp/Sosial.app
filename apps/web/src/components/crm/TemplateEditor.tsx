'use client';

/** Writing a WhatsApp template (p375), with the message as the customer sees it beside it. */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, FileText, LoaderCircle, Plus, X } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import CrmFrame from '@/components/crm/CrmFrame';
import TemplateBubble from '@/components/crm/TemplateBubble';
import SegmentedPills from '@/components/ui/segmented-pills';
import { pickFile, uploadChatFile, type PickedFile } from '@/lib/chatFiles';
import { STARTERS, askTemplates, priceText, starterDraft, templatePhoto, type Template, type TemplatePrices } from '@/lib/templates';
import { sizeText } from '@/lib/whatsapp';
import {
  BODY_MAX, BUTTON_LIMITS, CODE_MAX, EXAMPLE_MAX, FOOTER_MAX, HEADER_FILES, HEADER_MAX, LABEL_MAX, LANGUAGES,
  blankLabel, blankName, blanksIn, draftProblem, exampleFor, filled, isStopLabel, languageName, metaComponents, stopLabel,
  type DraftPart, type HeaderKind, type TemplateButton, type TemplateCategory, type TemplateDraft,
} from '@/lib/whatsappTemplates';

const card = 'rounded-3xl bg-card p-4 sm:p-5';
const chip = 'inline-flex h-8 items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-bold text-soft transition hover:text-ink disabled:opacity-40';
const BLANKS = ['name', 'order_number', 'product', 'date', 'time', 'amount'];
const KINDS: { value: HeaderKind; label: string }[] = [
  { value: 'none', label: 'Nothing' }, { value: 'text', label: 'Title' }, { value: 'image', label: 'Photo' }, { value: 'video', label: 'Video' }, { value: 'document', label: 'PDF' },
];
const ACCEPT: Partial<Record<HeaderKind, string>> = { image: 'image/*', video: 'video/mp4,.mp4', document: 'application/pdf,.pdf' };

export default function TemplateEditor({ channelId, initial, from, prices, onClose, onSaved }: {
  channelId: string;
  initial: TemplateDraft;
  /** The stored one being changed; null for a new one. */
  from: Template | null;
  prices: TemplatePrices;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [d, setD] = useState(initial);
  const [file, setFile] = useState<PickedFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ at: string; text: string } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dirty = file !== null || JSON.stringify(d) !== JSON.stringify(initial);
  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [dirty]);
  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url);
  }, [file]);

  const set = (patch: Partial<TemplateDraft>) => {
    setErr(null);
    setD((x) => ({ ...x, ...patch }));
  };
  const blanks = useMemo(() => blanksIn(d.body), [d.body]);
  const examples = Object.fromEntries(blanks.map((k) => [k, d.examples[k] ?? exampleFor(k)]));
  const draft: TemplateDraft = { ...d, examples };
  const kept = from?.file && from.file.type === d.header.kind ? from.file : null;
  const media = !['none', 'text'].includes(d.header.kind);
  const shown = filled({ components: metaComponents(draft) }, Object.fromEntries(blanks.map((k) => [`b:${k}`, examples[k]])));
  const locked = !!from;

  const addBlank = (key: string) => {
    if (!key) return;
    const el = area.current;
    const at = el?.selectionStart ?? d.body.length;
    const word = `{{${key}}}`;
    const body = `${d.body.slice(0, at)}${word}${d.body.slice(el?.selectionEnd ?? at)}`;
    if (body.length > BODY_MAX) return;
    set({ body });
    setNaming(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + word.length, at + word.length);
    });
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    try {
      const got = await pickFile(f);
      const fits = HEADER_FILES[got.mime];
      const wrong = fits?.kind !== d.header.kind ? { image: 'Pick a photo.', video: 'Pick an MP4 video.', document: 'Pick a PDF.' }[d.header.kind as 'image'] ?? 'Pick another file.'
        : got.blob.size > fits.max ? `This file is too big. It can be up to ${fits.max / 1024 / 1024} MB.` : null;
      if (wrong) {
        URL.revokeObjectURL(got.url);
        throw new Error(wrong);
      }
      setFile(got);
    } catch (e) {
      setErr({ at: 'header', text: e instanceof Error ? e.message : 'This file could not be opened.' });
    }
  };
  const save = async () => {
    if (busy) return;
    const wrong = draftProblem(draft, !!file || !!kept);
    if (wrong) {
      setErr(wrong);
      requestAnimationFrame(() => document.getElementById(`tpl-${wrong.at}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const uploaded = media && file ? await uploadChatFile({ channelId }, file) : null;
      const r = await askTemplates({ action: 'save', channel_id: channelId, draft, ...(from ? { template_id: from.id } : {}), ...(uploaded ? { file: uploaded } : {}) });
      if (r.ok) return await onSaved();
      setErr({ at: r.at ?? '', text: r.error ?? 'Something went wrong. Try again.' });
    } catch (e) {
      setErr({ at: 'header', text: e instanceof Error ? e.message : 'The file could not be uploaded. Try again.' });
    }
    setBusy(false);
  };
  const problem = (at: DraftPart): ReactNode => (err?.at === at ? <p className={`${errorBox} mt-3`} role="alert">{err.text}</p> : null);

  const setButton = (i: number, patch: Record<string, string>) => set({ buttons: d.buttons.map((b, k) => (k === i ? ({ ...b, ...patch } as TemplateButton) : b)) });
  const room = (type: TemplateButton['type']) => d.buttons.filter((b) => b.type === type).length < BUTTON_LIMITS[type];
  const hasStop = d.buttons.some((b) => b.type === 'reply' && isStopLabel(b.text));
  // WhatsApp for computers leaves out templates with these mixes.
  const phoneOnly = d.buttons.length > 3 || (d.buttons.some((b) => b.type === 'reply') && d.buttons.some((b) => b.type !== 'reply'));

  return (
    <CrmFrame
      title="templates"
      actions={
        <button type="button" onClick={() => void save()} disabled={busy || (locked && !dirty)} className="btn btn-bolt h-10 shrink-0">
          {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}{busy ? 'Sending' : 'Send to Meta'}
        </button>
      }
    >
      <button id="tpl-top" type="button" onClick={() => (!dirty || window.confirm('Leave without sending it?')) && onClose()} disabled={busy} className="mb-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />All templates</button>
      {err && !['name', 'header', 'body', 'examples', 'footer', 'buttons'].includes(err.at) ? <p className={`${errorBox} mb-3`} role="alert">{err.text}</p> : null}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]">
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {!locked ? (
            <div className="flex flex-wrap items-center gap-2 px-1">
              <span className="text-xs text-muted">Start with</span>
              {STARTERS.map((s) => (
                <button
                  key={s.key} type="button" className="inline-flex h-8 items-center rounded-full bg-card px-3 text-xs font-bold text-soft transition hover:text-ink"
                  onClick={() => (!dirty || !d.body.trim() || window.confirm('Replace what you wrote?')) && (setErr(null), setFile(null), setD(starterDraft(s, d.language)))}
                >{s.name}</button>
              ))}
            </div>
          ) : null}
          <section className={card}>
            <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
              <label id="tpl-name" className="block min-w-0">
                <span className={fieldLabel}>Name</span>
                <input value={d.name} onChange={(e) => set({ name: e.target.value })} disabled={locked} maxLength={60} placeholder="Order ready" className={fieldText} />
                <span className="mt-1 block text-xs text-muted">{locked ? 'The name and language stay the same.' : 'Only your team sees it.'}</span>
              </label>
              <label className="block min-w-0">
                <span className={fieldLabel}>Language of the message</span>
                <select value={d.language} disabled={locked} onChange={(e) => {
                  const language = e.target.value;
                  // The stop button speaks the language of the message.
                  set({ language, buttons: d.buttons.map((b) => (b.type === 'reply' && isStopLabel(b.text) ? { ...b, text: stopLabel(language) } : b)) });
                }} className={fieldText}>
                  {(LANGUAGES.some(([c]) => c === d.language) ? LANGUAGES : [[d.language, languageName(d.language)] as [string, string], ...LANGUAGES]).map(([c, l]) => <option key={c} value={c}>{l}</option>)}
                </select>
              </label>
            </div>
            {problem('name')}
            <fieldset disabled={from?.status === 'approved'} className="mt-4 min-w-0">
              <legend className={fieldLabel}>What is it?</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {([['utility', 'Update', 'About something they did: an order, a booking, a payment.'], ['marketing', 'Promotion', 'Sells, invites or says hello again. Only for people who said yes.']] as [TemplateCategory, string, string][]).map(([value, label, text]) => (
                  <label key={value} className={`flex cursor-pointer items-start gap-2.5 rounded-2xl border p-3.5 transition ${d.category === value ? 'border-[var(--wa-green)] bg-[var(--wa-tint)]/40' : 'border-line'}`}>
                    <input type="radio" name="tpl-kind" checked={d.category === value} onChange={() => set({ category: value })} className="mt-0.5 accent-[var(--wa-green)]" />
                    <span className="min-w-0"><span className="block text-sm font-bold">{label}{priceText(prices, value) ? <span className="ml-1.5 text-xs font-normal text-muted">about {priceText(prices, value)} each</span> : null}</span><span className="block text-xs text-muted">{text}</span></span>
                  </label>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted">{from?.status === 'approved' ? 'This cannot change on an approved template.' : 'Meta checks this and may move an update to promotions.'}</p>
            </fieldset>
          </section>

          <section id="tpl-body" className={card}>
            <label className="block">
              <span className={fieldLabel}>Message</span>
              <textarea ref={area} value={d.body} onChange={(e) => set({ body: e.target.value })} maxLength={BODY_MAX} rows={5} placeholder="Hi {{name}}, your order is ready to pick up." className={`${fieldText} field-sizing-content max-h-96 min-h-32 resize-y`} />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">Add a blank:</span>
              {BLANKS.map((k) => <button key={k} type="button" onClick={() => addBlank(k)} className={chip}>{blankLabel(k)}</button>)}
              {naming === null ? <button type="button" onClick={() => setNaming('')} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />Other</button> : (
                <span className="inline-flex items-center gap-1.5">
                  <input
                    autoFocus value={naming} maxLength={30} placeholder="Table number" aria-label="Name of the blank" className="field h-8 w-36 !py-0 text-base lg:text-xs"
                    onChange={(e) => setNaming(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setNaming(null);
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      addBlank(blankName(naming));
                    }}
                  />
                  <button type="button" onClick={() => addBlank(blankName(naming))} disabled={!blankName(naming)} className={chip}>Add</button>
                </span>
              )}
              <span className="ml-auto text-xs text-muted tabular-nums">{d.body.length} / {BODY_MAX.toLocaleString('en')}</span>
            </div>
            {problem('body')}
            {blanks.length ? (
              <div id="tpl-examples" className="mt-4 border-t border-line-soft pt-4">
                <p className="text-sm font-bold">Examples for Meta</p>
                <p className="text-xs text-muted">The person who checks it sees these words. When you send it, you fill in the real ones.</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {blanks.map((k) => (
                    <label key={k} className="block min-w-0"><span className={fieldLabel}>{blankLabel(k)}</span>
                      <input value={examples[k]} maxLength={EXAMPLE_MAX} onChange={(e) => set({ examples: { ...d.examples, [k]: e.target.value } })} className={fieldText} /></label>
                  ))}
                </div>
                {problem('examples')}
              </div>
            ) : null}
          </section>

          <section id="tpl-header" className={card}>
            <p className={fieldLabel}>On top</p>
            <SegmentedPills ariaLabel="On top" size="sm" className="w-fit max-w-full" value={d.header.kind} onChange={(kind) => {
              setFile(null);
              set({ header: { ...d.header, kind } });
            }} options={KINDS} />
            {d.header.kind === 'text' ? <input value={d.header.text} onChange={(e) => set({ header: { kind: 'text', text: e.target.value } })} maxLength={HEADER_MAX} placeholder="Good news" aria-label="Title" className={`${fieldText} mt-3`} /> : null}
            {media ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {file || kept ? <span className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-bold"><FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{file?.name ?? kept?.name}</span><span className="shrink-0 font-normal text-muted">{sizeText(file?.blob.size ?? kept?.size)}</span></span> : null}
                <button type="button" onClick={() => picker.current?.click()} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />{file || kept ? 'Another one' : d.header.kind === 'image' ? 'Add a photo' : d.header.kind === 'video' ? 'Add an MP4 video' : 'Add a PDF'}</button>
                <input ref={picker} type="file" className="hidden" aria-label="File on top" accept={ACCEPT[d.header.kind]} onChange={(e) => {
                  void pick(e.target.files?.[0]);
                  e.target.value = '';
                }} />
              </div>
            ) : null}
            {problem('header')}
          </section>

          <section className={card}>
            <div id="tpl-buttons">
              <p className={fieldLabel}>Buttons</p>
              {d.buttons.length ? (
                <ul className="mb-3 space-y-2">
                  {d.buttons.map((b, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-2">
                      <span className="w-14 shrink-0 text-xs text-muted">{{ reply: 'Reply', url: 'Link', phone: 'Call', code: 'Code' }[b.type]}</span>
                      {b.type === 'code'
                        ? <input value={b.code} onChange={(e) => setButton(i, { code: e.target.value.toUpperCase() })} maxLength={CODE_MAX} placeholder="RAYA25" aria-label="Code they can copy" className={`${fieldText} min-w-0 flex-1 basis-32`} />
                        : <input value={b.text} onChange={(e) => setButton(i, { text: e.target.value })} maxLength={LABEL_MAX} placeholder={b.type === 'reply' ? 'Yes, please' : b.type === 'url' ? 'Open the shop' : 'Call us'} aria-label={`Words on button ${i + 1}`} className={`${fieldText} min-w-0 flex-1 basis-32`} />}
                      {b.type === 'url' ? <input value={b.url} onChange={(e) => setButton(i, { url: e.target.value })} type="url" inputMode="url" placeholder="https://" aria-label="Link" className={`${fieldText} min-w-0 flex-1 basis-44 max-sm:order-last max-sm:basis-full`} /> : null}
                      {b.type === 'phone' ? <input value={b.phone} onChange={(e) => setButton(i, { phone: e.target.value })} type="tel" placeholder="+60 12 345 6789" aria-label="Phone number" className={`${fieldText} min-w-0 flex-1 basis-44 max-sm:order-last max-sm:basis-full`} /> : null}
                      <button type="button" onClick={() => set({ buttons: d.buttons.filter((_, k) => k !== i) })} aria-label="Remove this button" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-soft transition hover:bg-surface hover:text-ink"><X className="h-4 w-4" aria-hidden="true" /></button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {room('reply') ? <button type="button" onClick={() => set({ buttons: [...d.buttons, { type: 'reply', text: '' }] })} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />Reply</button> : null}
                {room('url') ? <button type="button" onClick={() => set({ buttons: [...d.buttons, { type: 'url', text: '', url: '' }] })} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />Link</button> : null}
                {room('phone') ? <button type="button" onClick={() => set({ buttons: [...d.buttons, { type: 'phone', text: '', phone: '' }] })} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />Call</button> : null}
                {room('code') ? <button type="button" onClick={() => set({ buttons: [...d.buttons, { type: 'code', code: '' }] })} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />Code to copy</button> : null}
                {d.category === 'marketing' && !hasStop && room('reply') ? <button type="button" onClick={() => set({ buttons: [...d.buttons, { type: 'reply', text: stopLabel(d.language) }] })} className={chip}><Plus className="h-3 w-3" aria-hidden="true" />{stopLabel(d.language)}</button> : null}
              </div>
              {hasStop ? <p className="mt-2 text-xs text-muted">Whoever presses the stop button gets no more promotions from you.</p>
                : d.category === 'marketing' ? <p className="mt-2 text-xs text-muted">Add the stop button. Without it, people block or report you instead.</p> : null}
              {phoneOnly ? <p className="mt-2 text-xs text-muted">With these buttons, WhatsApp on a computer tells people to open the message on their phone.</p> : null}
              {problem('buttons')}
            </div>
            <label id="tpl-footer" className="mt-4 block">
              <span className={fieldLabel}>Small line at the bottom</span>
              <input value={d.footer} onChange={(e) => set({ footer: e.target.value })} maxLength={FOOTER_MAX} placeholder="Your shop name" className={fieldText} />
            </label>
            {problem('footer')}
          </section>
        </fieldset>
        <section aria-label="Preview" className="min-w-0 overflow-hidden rounded-3xl bg-card lg:sticky lg:top-4">
          <h2 className="border-b border-line-soft px-4 py-3 text-sm font-bold">What they see</h2>
          <div className="max-h-[calc(100dvh-10rem)] min-h-48 overflow-y-auto bg-paper px-5 py-5">
            {d.body.trim() || d.header.kind !== 'none' ? (
              <div className="ml-auto w-fit max-w-full"><TemplateBubble view={shown} photo={d.header.kind !== 'image' ? null : file?.url ?? (kept && from ? templatePhoto(channelId, from) : null)} fileName={file?.name ?? kept?.name} /></div>
            ) : <p className="px-4 pt-12 text-center text-sm text-muted">Write a message to see it here.</p>}
          </div>
        </section>
      </div>
    </CrmFrame>
  );
}
