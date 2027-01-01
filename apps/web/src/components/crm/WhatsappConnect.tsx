'use client';

/**
 * Connecting a WhatsApp number (p364). The plan and the limit are checked
 * before anything else; then what changes is said in plain words; then Meta's
 * own window opens, and whatsapp-connect finishes the rest. Facebook's script
 * loads only while this is open.
 */

import { useEffect, useRef, useState } from 'react';
import { Check, LoaderCircle } from '@/components/icons';
import { errorBox } from '@/components/community/parts';
import CrmDialog, { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import { edgeErrorMessage } from '@/lib/functions';
import { createClient } from '@/lib/supabase/client';
import { readSignup, whenReady, type SignupEvent, type WhatsappNumber } from '@/lib/whatsapp';

interface FacebookSdk {
  init: (o: Record<string, unknown>) => void;
  login: (cb: (r: { authResponse?: { code?: string } | null }) => void, o: Record<string, unknown>) => void;
  /** Only on the stand-in that is there until the real script takes its place. */
  __buffer?: unknown;
}
type Win = Window & { FB?: FacebookSdk };

const KNOW: { title: string; text: string }[] = [
  { title: 'Replies', text: '1,000 free a month from Meta. After that Meta charges your card for each one, so add a card at Meta.' },
  { title: 'On your phone', text: 'Use the WhatsApp Business app, not the normal one. Keep it on your phone and open it at least every two weeks.' },
  { title: 'What stops', text: 'Broadcast lists on the phone, disappearing and view once messages, and live location.' },
  { title: 'Older chats', text: 'You can share up to 6 months of them. You can answer those people here once they write again.' },
];

/** Settings given to the stand-in can be lost, and then Meta's window never opens. */
const realSdk = (): FacebookSdk | null => {
  const fb = (window as Win).FB;
  return fb && !fb.__buffer && typeof fb.login === 'function' ? fb : null;
};

function loadSdk(): Promise<FacebookSdk> {
  const w = window as Win;
  const now = realSdk();
  if (now) return Promise.resolve(now);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    const fail = () => {
      s.remove();
      reject(new Error("Facebook's sign-in could not load. Turn off your ad blocker for this page and try again."));
    };
    const wait = () => void whenReady(realSdk).then((fb) => (fb ? resolve(fb) : fail()));
    if (w.FB) return wait();
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onload = wait;
    s.onerror = fail;
    document.body.appendChild(s);
  });
}

type Stage = 'loading' | 'ready' | 'key' | 'meta' | 'saving' | 'choose' | 'done' | 'stuck';
interface Choice { id: string; phone: string; name: string }
interface Finished { ok?: boolean; error?: string; name?: string; phone?: string; choose?: Choice[]; ticket?: string }

export default function WhatsappConnect({ workspaceId, again, onClose, onDone }: {
  workspaceId: string;
  /** Connect this number again: another one is refused. */
  again: WhatsappNumber | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [stage, setStage] = useState<Stage>('loading');
  const [err, setErr] = useState<string | null>(null);
  const [choice, setChoice] = useState<{ list: Choice[]; ticket: string; pick: string } | null>(null);
  const [result, setResult] = useState<{ name: string; phone: string } | null>(null);
  /** Only for us: a number in the business that owns our Meta app, which Meta's window refuses. */
  const [own, setOwn] = useState(false);
  const [key, setKey] = useState('');
  const [waba, setWaba] = useState('');
  const configId = useRef('');
  const signup = useRef<SignupEvent | null>(null);
  const alive = useRef(true);
  // Which opening of Meta's window counts: an older one that ends late is ignored.
  const turn = useRef(0);

  const call = async <T,>(body: Record<string, unknown>): Promise<T> => {
    const { data, error } = await createClient().functions.invoke('whatsapp-connect', { body: { workspace_id: workspaceId, ...(again ? { channel_id: again.id } : {}), ...body } });
    if (error) throw new Error((await edgeErrorMessage(error)) ?? 'Could not reach Sosial. Try again.');
    return data as T;
  };

  useEffect(() => {
    alive.current = true;
    const listen = (e: MessageEvent) => {
      const got = readSignup(e.origin, e.data);
      if (got) signup.current = got;
    };
    window.addEventListener('message', listen);
    void (async () => {
      try {
        const [s, fb] = await Promise.all([
          call<{ ok?: boolean; error?: string; app_id?: string; config_id?: string; version?: string; own?: boolean }>({ action: 'start' }),
          loadSdk().catch((e: Error) => e),
        ]);
        if (!s.ok || !s.app_id || !s.config_id) throw new Error(s.error ?? 'Could not start. Try again.');
        if (alive.current) setOwn(!!s.own);
        if (fb instanceof Error) throw fb;
        fb.init({ appId: s.app_id, version: s.version, xfbml: false, autoLogAppEvents: false });
        configId.current = s.config_id;
        if (alive.current) setStage('ready');
      } catch (e) {
        if (!alive.current) return;
        setErr(e instanceof Error ? e.message : 'Could not start. Try again.');
        setStage('stuck');
      }
    })();
    return () => {
      alive.current = false;
      window.removeEventListener('message', listen);
    };
    // Once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = async (body: Record<string, unknown>) => {
    setStage('saving');
    setErr(null);
    try {
      const r = await call<Finished>({ action: 'finish', zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...body });
      if (r.choose?.length && r.ticket) {
        setChoice({ list: r.choose, ticket: r.ticket, pick: r.choose[0].id });
        return setStage('choose');
      }
      if (!r.ok) throw new Error(r.error ?? 'Could not connect. Try again.');
      setKey('');
      setResult({ name: r.name ?? 'WhatsApp', phone: r.phone ?? '' });
      setStage('done');
      await onDone();
    } catch (e) {
      setChoice(null);
      setErr(e instanceof Error ? e.message : 'Could not connect. Try again.');
      setStage(body.key ? 'key' : 'ready');
      await onDone();
    }
  };

  // Straight from the click, or the browser blocks Meta's window.
  const openMeta = () => {
    const fb = realSdk();
    if (!fb) return setErr("Facebook's sign-in is not ready. Close this and try again.");
    signup.current = null;
    setErr(null);
    setStage('meta');
    const mine = ++turn.current;
    // Facebook's script says nothing when the browser blocks its window.
    const open = window.open;
    let blocked = false;
    window.open = (...a) => {
      const w = open.apply(window, a);
      if (!w) blocked = true;
      return w;
    };
    try {
      fb.login(
        (r) => {
          const code = r.authResponse?.code;
          if (mine !== turn.current && !code) return;
          turn.current = mine;
          // Meta's note about which account it was can land just after this.
          window.setTimeout(() => {
            if (mine !== turn.current) return;
            const s = signup.current;
            if (code) return void finish({ code, waba_id: s?.wabaId, phone_number_id: s?.phoneId });
            setErr(s?.kind === 'error' ? s.error ?? null : 'Meta\'s window was closed before the end. Nothing changed.');
            setStage('ready');
          }, signup.current ? 0 : 800);
        },
        {
          config_id: configId.current,
          response_type: 'code',
          override_default_response_type: true,
          extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
        },
      );
    } catch (e) {
      console.error('Meta sign-in did not start', e);
      turn.current++;
      setErr("Meta's window could not open. Reload this page and try again.");
      setStage('ready');
    } finally {
      window.open = open;
    }
    if (blocked) {
      turn.current++;
      setErr("Your browser blocked Meta's window. Allow pop-ups for this site, then try again.");
      setStage('ready');
    }
  };

  const busy = stage === 'saving';
  const title = stage === 'done' ? 'Connected' : stage === 'choose' ? 'Which number?' : stage === 'key' ? 'Connect with a key' : again ? 'Connect again' : 'Connect WhatsApp';
  const submit = () => {
    if (stage === 'ready' || stage === 'meta') openMeta();
    else if (stage === 'key') void finish({ key: key.trim(), waba_id: waba.trim() });
    else if (stage === 'choose' && choice) void finish({ ticket: choice.ticket, phone_number_id: choice.pick });
    else if (stage === 'done' || stage === 'stuck') onClose();
  };

  return (
    <CrmDialog
      title={title}
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
      foot={
        <button type="submit" data-first disabled={stage === 'loading' || busy || (stage === 'key' && (!key.trim() || !waba.trim()))} className="btn btn-bolt ml-auto min-w-28">
          {stage === 'loading' || busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          {stage === 'done' || stage === 'stuck' ? 'Close' : stage === 'choose' ? 'Use this number' : stage === 'key' ? 'Connect' : stage === 'meta' ? 'Open it again' : busy ? 'Connecting' : 'Continue with Meta'}
        </button>
      }
    >
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
      {stage === 'done' && result ? (
        <div className="mt-4 text-center">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[#25D366] text-[#0b1220]"><Check className="h-6 w-6" aria-hidden="true" /></span>
          <p className="mt-3 text-base font-bold">{result.name}</p>
          <p className="text-sm text-muted">{result.phone}</p>
          <p className="mx-auto mt-3 max-w-xs text-sm text-soft">Send it a message from another phone to see it land in Chats. Then finish the short list on this page.</p>
        </div>
      ) : stage === 'choose' && choice ? (
        <fieldset className="mt-4 space-y-2">
          <legend className="mb-2 text-sm text-muted">Your WhatsApp account has more than one number.</legend>
          {choice.list.map((c) => (
            <label key={c.id} className="flex cursor-pointer items-center gap-3 rounded-2xl border border-line px-4 py-3 has-[:checked]:border-ink">
              <input type="radio" name="wa-number" checked={choice.pick === c.id} onChange={() => setChoice({ ...choice, pick: c.id })} className="accent-[#25D366]" />
              <span className="min-w-0"><span className="block truncate text-sm font-bold">{c.name || 'WhatsApp'}</span><span className="block text-xs text-muted">{c.phone}</span></span>
            </label>
          ))}
        </fieldset>
      ) : stage === 'key' ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-soft">For a number in the business that owns your Meta app. Meta&apos;s own window does not allow that business.</p>
          <label className="block">
            <span className={fieldLabel}>WhatsApp account ID</span>
            <input data-first inputMode="numeric" autoComplete="off" value={waba} onChange={(e) => setWaba(e.target.value.replace(/\D/g, ''))} maxLength={25} className={fieldText} />
          </label>
          <label className="block">
            <span className={fieldLabel}>System user key</span>
            <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} maxLength={1000} className={fieldText} />
          </label>
          <p className="text-xs text-muted">The key is stored encrypted and is never shown again. Do not send it to anyone.</p>
        </div>
      ) : stage === 'stuck' ? null : stage === 'meta' ? (
        <div className="mt-4 flex gap-3" role="status">
          <LoaderCircle className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-muted" aria-hidden="true" />
          <div>
            <p className="text-sm font-bold">Go on in Meta&apos;s window</p>
            <p className="mt-1 text-sm text-soft">It opened as a separate window and may be behind this one. This page moves on by itself when you finish there.</p>
          </div>
        </div>
      ) : again ? (
        <p className="mt-3 text-sm text-soft">Choose <span className="font-bold text-ink">{again.phone || again.name}</span> in Meta&apos;s window. Your chats, customers and deals stay as they are.</p>
      ) : (
        <>
          <p className="mt-2 text-sm text-muted">Good to know first:</p>
          <dl className="mt-3 space-y-3">
            {KNOW.map((k) => (
              <div key={k.title}><dt className="text-sm font-bold">{k.title}</dt><dd className="text-sm text-soft">{k.text}</dd></div>
            ))}
          </dl>
        </>
      )}
      {own && (stage === 'ready' || stage === 'key') ? (
        <button type="button" onClick={() => { setErr(null); setStage(stage === 'key' ? 'ready' : 'key'); }} className="mt-4 text-xs font-bold text-soft underline underline-offset-2 transition hover:text-ink">
          {stage === 'key' ? "Use Meta's window" : 'My number is in the business that owns the app'}
        </button>
      ) : null}
    </CrmDialog>
  );
}
