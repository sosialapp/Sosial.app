'use client';

/** Sending a template from a WhatsApp chat (p375): pick one, fill in its blanks, see it, send it. */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, LoaderCircle, Plus } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import TemplateBubble from '@/components/crm/TemplateBubble';
import { pickFile, uploadChatFile, type PickedFile } from '@/lib/chatFiles';
import { edgeErrorMessage } from '@/lib/functions';
import { createClient } from '@/lib/supabase/client';
import { CATEGORY_NAMES, priceText, templatePhoto, type ChatTemplates, type Template } from '@/lib/templates';
import { HEADER_FILES, asText, cannotSend, fieldsOf, filled, languageName, readValues, titleOf, viewOf } from '@/lib/whatsappTemplates';
import { fillText } from '@/lib/whatsappRules';

const NEEDS = { image: 'Add a photo', video: 'Add an MP4 video', document: 'Add a PDF' } as const;

export default function SendTemplate({ conversationId, onClose, onSent }: {
  conversationId: string;
  onClose: () => void;
  /** The text that was sent, to find it in the chat. */
  onSent: (text: string) => void;
}) {
  const [data, setData] = useState<ChatTemplates | null>(null);
  const [t, setT] = useState<Template | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [file, setFile] = useState<PickedFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    void createClient().rpc('whatsapp_chat_templates', { p_conversation: conversationId }).then(({ data: d, error }) => {
      if (!live) return;
      if (error) setErr(error.message);
      else setData(d as ChatTemplates);
    });
    return () => {
      live = false;
    };
  }, [conversationId]);
  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url);
  }, [file]);

  const open = (x: Template) => {
    setErr(null);
    setFile(null);
    setT(x);
    // Only the name is known; a code is nearly always the one it was made with.
    const first = fillText('{{name}}', data?.name);
    setValues(Object.fromEntries(fieldsOf(x).map((f) => [f.key, f.key === 'b:name' || f.key === 'h:name' ? first : f.key.startsWith('c:') ? f.example : ''])));
  };
  const kind = t ? viewOf(t).header.kind : 'none';
  const media = kind === 'image' || kind === 'video' || kind === 'document' ? kind : null;
  const missing = !!media && !t?.file && !file;

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    try {
      const got = await pickFile(f);
      const fits = HEADER_FILES[got.mime];
      if (fits?.kind !== media || got.blob.size > fits.max) {
        URL.revokeObjectURL(got.url);
        throw new Error(fits?.kind === media ? `This file is too big. It can be up to ${fits.max / 1024 / 1024} MB.` : 'This template needs another kind of file.');
      }
      setFile(got);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'This file could not be opened.');
    }
  };
  const send = async () => {
    if (!t || busy) return;
    const got = readValues(t, values);
    if ('error' in got) return setErr(got.error);
    if (missing) return setErr(`${NEEDS[media!]} first.`);
    setBusy(true);
    setErr(null);
    try {
      const uploaded = file ? await uploadChatFile({ conversationId }, file) : null;
      const { data: d, error } = await createClient().functions.invoke('inbox-send', {
        body: { conversation_id: conversationId, template: { id: t.id, values: got.values }, ...(uploaded ? { file: uploaded } : {}) },
      });
      if (error) throw new Error((await edgeErrorMessage(error)) ?? error.message);
      const res = d as { ok?: boolean; error?: string } | null;
      if (res?.ok === false) throw new Error(res.error ?? 'Could not send the template.');
      onSent(asText(filled(t, got.values)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send the template.');
      setBusy(false);
    }
  };

  const manage = data ? `/crm/whatsapp/templates?number=${data.channelId}` : '/crm/whatsapp/templates';
  if (!t || !data) {
    const list = (data?.templates ?? []).filter((x) => !cannotSend(x));
    return (
      <CrmDialog wide title="Send a template" onClose={onClose}>
        {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
        {!data && !err ? <LoaderCircle className="mx-auto my-10 h-5 w-5 animate-spin text-faint" aria-label="Loading" /> : null}
        {data && !list.length ? (
          <div className="py-6 text-center text-sm text-soft">
            <p className="font-bold text-ink">{data.waiting ? 'Meta is still checking' : 'No approved template yet'}</p>
            <p className="mx-auto mt-1 max-w-sm">{data.waiting ? `${data.waiting === 1 ? 'One template is' : `${data.waiting} templates are`} waiting for Meta. You can send ${data.waiting === 1 ? 'it' : 'them'} here when approved.` : 'After 24 hours only a message Meta checked before can go out.'}</p>
            {data.canManage ? <Link href={manage} className="btn btn-primary mt-5">{data.waiting ? 'See templates' : 'Write one'}</Link> : data.waiting ? null : <p className="mt-3">Ask an owner or admin of your team to write one.</p>}
          </div>
        ) : null}
        {data && list.length ? (
          <>
            <ul className="mt-3 max-h-[60dvh] space-y-1.5 overflow-y-auto">
              {list.map((x) => {
                const no = x.category === 'marketing' && data.promo === 'no';
                return (
                  <li key={x.id}>
                    <button type="button" disabled={no} onClick={() => open(x)} className="flex w-full items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-left transition enabled:hover:brightness-[0.98] disabled:opacity-60 dark:enabled:hover:brightness-110">
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2"><span className="min-w-0 truncate text-sm font-bold">{titleOf(x.name)}</span><span className="shrink-0 text-[11px] text-muted">{CATEGORY_NAMES[x.category]} · {languageName(x.language)}</span></span>
                        <span className="mt-0.5 line-clamp-2 text-xs text-muted">{no ? 'This person does not want promotions.' : filled(x, {}).body}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
            {data.canManage ? <Link href={manage} className="mt-3 inline-flex text-xs font-bold text-soft underline-offset-2 hover:underline">All templates</Link> : null}
          </>
        ) : null}
      </CrmDialog>
    );
  }

  const price = priceText(data.prices, t.category);
  return (
    <CrmDialog
      wide
      title={titleOf(t.name)}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void send()}
      foot={
        <>
          <button type="button" disabled={busy} onClick={() => { setT(null); setErr(null); }} className="btn btn-ghost"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Back</button>
          <span className="min-w-0 flex-1 text-right text-xs text-muted">{price ? `Meta charges about ${price}` : ''}</span>
          <button type="submit" disabled={busy} className="btn btn-bolt">{busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Send</button>
        </>
      }
    >
      <div className="mt-3 max-h-[62dvh] space-y-3 overflow-y-auto">
        {fieldsOf(t).map((f, i) => (
          <label key={f.key} className="block">
            <span className={fieldLabel}>{f.label}</span>
            <input data-first={i === 0 ? '' : undefined} value={values[f.key] ?? ''} onChange={(e) => { setErr(null); setValues((v) => ({ ...v, [f.key]: e.target.value })); }} maxLength={500} placeholder={f.example ? `For example ${f.example}` : ''} className={fieldText} />
          </label>
        ))}
        {media && !t.file ? (
          <div>
            <button type="button" onClick={() => picker.current?.click()} className="btn btn-ghost btn-sm"><Plus className="h-3.5 w-3.5" aria-hidden="true" />{file ? file.name : NEEDS[media]}</button>
            <input ref={picker} type="file" className="hidden" aria-label="File on top" accept={{ image: 'image/*', video: 'video/mp4,.mp4', document: 'application/pdf,.pdf' }[media]} onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = '';
            }} />
          </div>
        ) : null}
        <div className="rounded-2xl bg-paper px-5 py-4">
          <div className="ml-auto w-fit max-w-[92%]"><TemplateBubble view={filled(t, values)} photo={file?.kind === 'image' ? file.url : templatePhoto(data.channelId, t)} fileName={file?.name ?? t.file?.name} /></div>
        </div>
        {t.category === 'marketing' && data.promo !== 'yes' ? <p className="rounded-2xl bg-surface px-4 py-3 text-xs text-soft">This is a promotion, and nobody noted that this person said yes to promotions. Send it only if they did, or they may report your number.</p> : null}
        {err ? <p className={errorBox} role="alert">{err}</p> : null}
      </div>
    </CrmDialog>
  );
}
