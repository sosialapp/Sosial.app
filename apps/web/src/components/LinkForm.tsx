'use client';

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import Image from 'next/image';
import { FORM_CONSENT_YES, checkAnswer, formStatus, FORM_FILE_MAX, FORM_LONG_MAX, FORM_SHORT_MAX, timeLeft, type FormAnswerValue, type FormField, type FormFileAnswer, type FormGate, type FormStatus } from '@/lib/linkForms';

/** A date and time in the visitor's own words: "Dec 24, 6:00 PM". */
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** What a form that isn't taking answers says instead of its questions (p308). */
export function closedText(s: Exclude<FormStatus, { state: 'open' }>): { head: string; more?: string } {
  if (s.state === 'soon') return { head: 'This form isn’t open yet.', more: `Opens on ${when(s.opens)}.` };
  if (s.state === 'full') return { head: 'This form is no longer accepting responses.', more: 'It has all the responses it needs.' };
  return { head: 'This form is no longer accepting responses.', more: `It closed on ${when(s.closes)}.` };
}

/**
 * A form block on a link page (lib/linkForms): the visitor answers, attaches
 * files (straight to storage on a link from /api/link/form/upload) and sends
 * to /api/link/form. In the editor's preview (no handle) it looks the same
 * but doesn't send. The look is the page's card and accent variables.
 */

type Upload = { name: string; progress: number; error?: string };

/** PUT a file to a signed link, reporting progress from 0 to 1. */
function putFile(url: string, file: File, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error('Upload failed. Try again.')));
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    xhr.send(file);
  });
}

/** A question's picture or clip, signed for this page. */
export interface QuestionMediaSrc {
  kind: 'image' | 'video';
  src: string;
  poster?: string;
  width?: number;
  height?: number;
}

/** A question's description and its picture or clip, between the question and its answer. */
function QuestionExtras({ f, media }: { f: FormField; media?: QuestionMediaSrc }) {
  if (!f.help && !media) return null;
  return (
    <>
      {f.help ? <p className="lp-form-help">{f.help}</p> : null}
      {media ? (
        <div className="lp-form-media">
          {media.kind === 'video' ? (
            <video src={media.src} poster={media.poster} controls playsInline preload={media.poster ? 'none' : 'metadata'} aria-label={f.label} />
          ) : media.width && media.height ? (
            <Image src={media.src} alt="" width={media.width} height={media.height} sizes="(max-width: 640px) 100vw, 640px" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media.src} alt="" decoding="async" loading="lazy" />
          )}
        </div>
      ) : null}
    </>
  );
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 1024 * 1024 ? 2 : 1)} MB`;

export default function LinkForm({
  blockId,
  handle,
  title,
  intro,
  cover,
  coverSize,
  fields,
  media = {},
  submit,
  thanks,
  gate = {},
  button,
}: {
  blockId: string;
  /** The live page's handle; null = the editor's preview, which never sends. */
  handle: string | null;
  title?: string;
  intro?: string;
  cover?: string;
  /** The banner's size in pixels, so it keeps its shape and reserves its space. */
  coverSize?: { width: number; height: number };
  fields: FormField[];
  /** Each question's picture or clip by question id (missing = none, or not signed). */
  media?: Record<string, QuestionMediaSrc>;
  submit?: string;
  thanks?: string;
  /** Its response limit and open/close times (p308). */
  gate?: FormGate;
  /** The send button's own colours and corners (formButtonLook); null parts keep the page's. */
  button?: { bg: string | null; fg: string | null; radius: number | null };
}) {
  const uid = useId();
  const sendStyle: CSSProperties | undefined = button && (button.bg || button.fg || button.radius !== null)
    ? {
        ...(button.bg ? { background: button.bg } : {}),
        ...(button.fg ? { color: button.fg } : {}),
        ...(button.radius !== null ? { borderRadius: button.radius } : {}),
      }
    : undefined;
  // The clock starts after the page loads (the page is cached), and ticks while a time is set.
  const [now, setNow] = useState<number | null>(null);
  const timed = !!(gate.opens || gate.closes);
  useEffect(() => {
    setNow(Date.now());
    if (!timed) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [timed]);
  // The limit needs a count only the server has: asked once the page loads, and after each send.
  const [server, setServer] = useState<FormStatus | null>(null);
  const check = useCallback(async () => {
    if (!handle || !gate.limit) return;
    const res = await fetch(`/api/link/form?handle=${encodeURIComponent(handle)}&block=${encodeURIComponent(blockId)}`, { cache: 'no-store' }).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as { status?: FormStatus } | null) : null;
    if (body?.status) setServer(body.status);
  }, [handle, blockId, gate.limit]);
  useEffect(() => void check(), [check]);
  const byTime: FormStatus = now === null ? { state: 'open' } : formStatus(gate, null, now);
  const status: FormStatus = byTime.state === 'open' && server && server.state !== 'open' ? server : byTime;
  const [values, setValues] = useState<Record<string, FormAnswerValue>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [uploads, setUploads] = useState<Record<string, Upload>>({});
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const honey = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const set = (id: string, v: FormAnswerValue | undefined) => {
    setValues((cur) => {
      const next = { ...cur };
      if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete next[id];
      else next[id] = v;
      return next;
    });
    if (errors[id]) setErrors(({ [id]: _gone, ...rest }) => rest);
  };

  const attach = async (f: FormField, file: File | undefined) => {
    if (!file) return set(f.id, undefined);
    if (file.size > FORM_FILE_MAX) {
      setErrors((e) => ({ ...e, [f.id]: `That file is ${mb(file.size)}. The limit is 10 MB.` }));
      return;
    }
    if (!handle) {
      // Preview: pretend, so the creator sees how it looks.
      set(f.id, { key: 'preview', name: file.name, size: file.size });
      return;
    }
    setUploads((u) => ({ ...u, [f.id]: { name: file.name, progress: 0 } }));
    set(f.id, undefined);
    try {
      const res = await fetch('/api/link/form/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle, block: blockId, field: f.id, name: file.name, size: file.size, mime: file.type || null }),
      });
      const body = (await res.json().catch(() => ({}))) as { key?: string; url?: string; error?: string };
      if (!res.ok || !body.key || !body.url) throw new Error(body.error || 'Upload failed. Try again.');
      await putFile(body.url, file, (progress) => setUploads((u) => ({ ...u, [f.id]: { name: file.name, progress } })));
      setUploads(({ [f.id]: _done, ...rest }) => rest);
      set(f.id, { key: body.key, name: file.name, size: file.size } satisfies FormFileAnswer);
    } catch (e) {
      setUploads((u) => ({ ...u, [f.id]: { name: file.name, progress: 0, error: e instanceof Error ? e.message : 'Upload failed. Try again.' } }));
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setProblem(null);
    // Same checks as the server, so mistakes show at once.
    const found: Record<string, string> = {};
    for (const f of fields) {
      const r = checkAnswer(f, values[f.id]);
      if ('error' in r) found[f.id] = r.error;
    }
    if (Object.values(uploads).some((u) => !u.error)) {
      setProblem('Wait for your file to finish uploading.');
      return;
    }
    setErrors(found);
    if (Object.keys(found).length) {
      formRef.current?.querySelector<HTMLElement>(`[data-q="${Object.keys(found)[0]}"] :is(input, textarea, select)`)?.focus();
      return;
    }
    if (!handle) {
      setProblem('This is a preview. Publish your page, then try the form there.');
      return;
    }
    setState('sending');
    try {
      const res = await fetch('/api/link/form', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle, block: blockId, answers: values, hp: honey.current?.value ?? '' }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; errors?: Record<string, string>; status?: FormStatus };
      if (res.ok && body.ok) {
        setState('sent');
        if (gate.limit) void check();
        return;
      }
      // Closed or full since the page loaded: show it instead of the questions.
      if (res.status === 403 && body.status && body.status.state !== 'open') {
        setServer(body.status);
        setState('idle');
        return;
      }
      if (body.errors) setErrors(body.errors);
      setProblem(body.error || 'That didn’t send. Try again in a moment.');
    } catch {
      setProblem('That didn’t send. Check your connection and try again.');
    }
    setState('idle');
  };

  if (state === 'sent') {
    return (
      <section className="lp-card lp-form w-full px-5 py-8 text-center" aria-live="polite">
        <span className="lp-form-done" aria-hidden="true">✓</span>
        <p className="mt-3 whitespace-pre-line font-bold">{thanks || 'Thanks! Your answers were sent.'}</p>
        {status.state === 'open' ? (
          <button
            type="button"
            className="lp-form-again mt-3"
            onClick={() => {
              setValues({});
              setState('idle');
              void check();
            }}
          >
            Send another
          </button>
        ) : null}
      </section>
    );
  }

  if (status.state !== 'open') {
    const t = closedText(status);
    return (
      <section className="lp-card lp-form w-full overflow-hidden" aria-label={title || 'Form'}>
        <div className="flex flex-col gap-3 px-5 py-6">
          {title ? <h2 className="text-[1.125em]/[calc(1.5/1.125)] font-extrabold">{title}</h2> : null}
          <div className="lp-form-closed" role="status">
            <p className="font-bold">{t.head}</p>
            {t.more ? <p className="mt-1 text-[0.875em]/[calc(1.25/0.875)] opacity-75">{t.more}</p> : null}
          </div>
          {!handle ? <p className="text-[0.8125em] opacity-60">Preview: visitors see this until you change the form’s limit or times.</p> : null}
        </div>
      </section>
    );
  }
  const left = status.closes ? timeLeft(status.closes, now ?? Date.now()) : null;

  return (
    <form ref={formRef} onSubmit={send} noValidate className="lp-card lp-form w-full overflow-hidden" aria-label={title || 'Form'}>
      {/* The banner shows whole, in its own shape (not cropped to a strip). */}
      {cover ? (
        coverSize ? (
          <Image src={cover} alt="" width={coverSize.width} height={coverSize.height} sizes="(max-width: 640px) 100vw, 640px" className="block h-auto w-full" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" decoding="async" className="block h-auto w-full" />
        )
      ) : null}
      <div className="flex flex-col gap-4 px-5 py-5">
        {title || intro ? (
          <header>
            {title ? <h2 className="text-[1.125em]/[calc(1.5/1.125)] font-extrabold">{title}</h2> : null}
            {intro ? <p className="mt-1 whitespace-pre-line text-[0.875em]/[calc(1.25/0.875)] opacity-75">{intro}</p> : null}
          </header>
        ) : null}
        {fields.map((f) => {
          const id = `${uid}-${f.id}`;
          const err = errors[f.id];
          const v = values[f.id];
          const described = err ? `${id}-err` : undefined;
          const label = (
            <>
              {f.label}
              {f.required ? <span className="lp-form-req" aria-hidden="true"> *</span> : null}
            </>
          );
          const common = { id, 'aria-invalid': err ? true : undefined, 'aria-describedby': described, 'aria-required': f.required ? true : undefined } as const;
          let control;
          if (f.type === 'consent') {
            // Never ticked at first: they have to agree themselves.
            const on = v === FORM_CONSENT_YES;
            return (
              <div key={f.id} data-q={f.id} className="lp-form-q">
                <QuestionExtras f={f} media={media[f.id]} />
                <label className="lp-form-opt" data-on={on ? '' : undefined}>
                  <input type="checkbox" name={id} checked={on} onChange={(e) => set(f.id, e.target.checked ? FORM_CONSENT_YES : undefined)} />
                  <span className="min-w-0 flex-1">{f.label}</span>
                </label>
              </div>
            );
          }
          if (f.type === 'single' || f.type === 'multi') {
            const many = f.type === 'multi';
            const picked = many ? (Array.isArray(v) ? v : []) : typeof v === 'string' ? v : '';
            return (
              <fieldset key={f.id} data-q={f.id} className="lp-form-q" aria-describedby={described}>
                <legend className="lp-form-label">{label}</legend>
                <QuestionExtras f={f} media={media[f.id]} />
                {many ? <span className="lp-form-hint">Pick any that apply</span> : null}
                <div className="mt-2 flex flex-col gap-2">
                  {(f.options ?? []).map((o, i) => {
                    const on = many ? (picked as string[]).includes(o) : picked === o;
                    return (
                      <label key={i} className="lp-form-opt" data-on={on ? '' : undefined}>
                        <input
                          type={many ? 'checkbox' : 'radio'}
                          name={id}
                          value={o}
                          checked={on}
                          aria-invalid={err ? true : undefined}
                          onChange={(e) => {
                            if (!many) return set(f.id, o);
                            const cur = picked as string[];
                            set(f.id, e.target.checked ? [...cur, o] : cur.filter((x) => x !== o));
                          }}
                        />
                        <span className="min-w-0 flex-1">{o}</span>
                      </label>
                    );
                  })}
                </div>
                {err ? <p id={`${id}-err`} className="lp-form-err">{err}</p> : null}
              </fieldset>
            );
          }
          if (f.type === 'dropdown') {
            control = (
              <select {...common} className="lp-form-input" value={typeof v === 'string' ? v : ''} onChange={(e) => set(f.id, e.target.value)}>
                <option value="">Choose…</option>
                {(f.options ?? []).map((o, i) => (
                  <option key={i} value={o}>{o}</option>
                ))}
              </select>
            );
          } else if (f.type === 'long') {
            control = (
              <textarea {...common} className="lp-form-input" rows={4} maxLength={FORM_LONG_MAX} placeholder={f.placeholder} value={typeof v === 'string' ? v : ''} onChange={(e) => set(f.id, e.target.value)} />
            );
          } else if (f.type === 'file') {
            const up = uploads[f.id];
            const file = v && typeof v === 'object' && !Array.isArray(v) ? v : null;
            control = (
              <div className="lp-form-file">
                <input
                  {...common}
                  type="file"
                  className="sr-only"
                  accept="image/*,video/*,application/pdf,.doc,.docx,.txt,.zip"
                  onChange={(e) => void attach(f, e.target.files?.[0])}
                />
                <label htmlFor={id} className="lp-form-pick">
                  {file ? 'Change file' : 'Choose a file'}
                </label>
                <span className="min-w-0 flex-1 truncate text-[0.875em]/[calc(1.25/0.875)] opacity-80">
                  {up && !up.error ? `${up.name} · ${Math.round(up.progress * 100)}%` : file ? `${file.name} · ${mb(file.size)}` : 'Photo, video or document, up to 10 MB'}
                </span>
                {file ? (
                  <button type="button" className="lp-form-x" aria-label={`Remove ${file.name}`} onClick={() => set(f.id, undefined)}>
                    ×
                  </button>
                ) : null}
                {up?.error ? <p className="lp-form-err w-full">{up.error}</p> : null}
              </div>
            );
          } else {
            const type = f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.type === 'date' ? 'date' : 'text';
            control = (
              <input
                {...common}
                type={type}
                className="lp-form-input"
                inputMode={f.type === 'number' ? 'decimal' : f.type === 'phone' ? 'tel' : f.type === 'email' ? 'email' : undefined}
                autoComplete={f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : /name/i.test(f.label) ? 'name' : undefined}
                maxLength={FORM_SHORT_MAX}
                placeholder={f.placeholder}
                value={typeof v === 'string' ? v : ''}
                onChange={(e) => set(f.id, e.target.value)}
              />
            );
          }
          return (
            <div key={f.id} data-q={f.id} className="lp-form-q">
              <label htmlFor={id} className="lp-form-label">{label}</label>
              <QuestionExtras f={f} media={media[f.id]} />
              <div className="mt-2">{control}</div>
              {err ? <p id={`${id}-err`} className="lp-form-err">{err}</p> : null}
            </div>
          );
        })}
        {/* Left empty by people; bots that fill every box give themselves away. */}
        <input ref={honey} type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="lp-form-hp" />
        {problem ? (
          <p className="lp-form-err" role="alert">{problem}</p>
        ) : null}
        {status.closes && left ? (
          <p className="lp-form-closes">
            Closes {when(status.closes)} · {left} left
          </p>
        ) : null}
        <button type="submit" className="lp-form-send" disabled={state === 'sending'} style={sendStyle}>
          {state === 'sending' ? 'Sending…' : submit || 'Send'}
        </button>
      </div>
    </form>
  );
}
