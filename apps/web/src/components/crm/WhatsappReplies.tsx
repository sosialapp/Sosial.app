'use client';

/** Automatic replies on WhatsApp (p372): welcome, away, words and buttons, with a chat to try them in. */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ArrowLeft, Bot, ChevronDown, Clock, FileText, LoaderCircle, MessageCircle, Moon, Paperclip, Plus, RotateCcw, Send, Trash2, UserRound, X } from '@/components/icons';
import { ChoiceRows } from '@/components/community/WhatsappBits';
import { errorBox } from '@/components/community/parts';
import { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import CrmFrame from '@/components/crm/CrmFrame';
import SegmentedPills from '@/components/ui/segmented-pills';
import { Switch } from '@/components/ui/switch';
import { CHAT_ACCEPT, CHAT_FILE_TYPES, pickFile, uploadChatFile } from '@/lib/chatFiles';
import { createClient } from '@/lib/supabase/client';
import { FREE_REPLIES, sizeText, type WhatsappAuto } from '@/lib/whatsapp';
import {
  AWAY_EVERY_HOURS, MAX_BUTTONS, MAX_CHOICES, MAX_REPLIES, PERSON, STOP_TEXT, TEXT_MAX, TITLE_MAX, WELCOME_AFTER_DAYS,
  choicesOf, configProblem, fileFits, fillText, pickReply, readConfig,
  type AutoConfig, type AutoReply,
} from '@/lib/whatsappRules';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const QUIET: [number, string][] = [[1, '1 hour'], [4, '4 hours'], [12, '12 hours'], [24, '1 day'], [72, '3 days'], [8760, 'Until someone starts them again']];
const newId = () => crypto.randomUUID().slice(0, 8);
const card = 'rounded-3xl bg-card';
/** On phones the usual switch hardly shows on a white card when it is off. */
const Toggle = (p: ComponentProps<typeof Switch>) => <Switch {...p} className="max-lg:aria-[checked=false]:!bg-ink/20" />;
const quietBtn = 'grid h-9 w-9 shrink-0 place-items-center rounded-full text-soft transition hover:bg-surface hover:text-ink disabled:opacity-40';

/** What a reply is called in lists: its first word, or the button that leads to it. */
const replyName = (r: AutoReply, cfg: AutoConfig): string => {
  const name = r.words[0] || [cfg.welcome, cfg.away, ...cfg.replies].flatMap((x) => x.choices).find((c) => c.go === r.id && c.title.trim())?.title || r.text.split('\n')[0] || 'New reply';
  return name.charAt(0).toUpperCase() + name.slice(1);
};

export default function WhatsappReplies({ initial, numbers }: { initial: WhatsappAuto; numbers: { id: string; label: string }[] }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  // The time zone is only known in the browser; stored settings bring their own.
  const [saved, setSaved] = useState<AutoConfig>(() => readConfig(initial.config));
  const [cfg, setCfg] = useState(saved);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ at: string; text: string } | null>(null);
  useEffect(() => {
    if (initial.config) return;
    const fresh = readConfig(null, Intl.DateTimeFormat().resolvedOptions().timeZone);
    setSaved(fresh);
    setCfg(fresh);
  }, [initial.config]);

  const can = data.canManage;
  const dirty = useMemo(() => JSON.stringify(cfg) !== JSON.stringify(saved), [cfg, saved]);
  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [dirty]);

  const total = Object.values(data.sent).reduce((a, b) => a + b, 0);
  const set = (patch: Partial<AutoConfig>) => {
    setErr(null);
    setCfg((c) => ({ ...c, ...patch }));
  };
  const setReply = (id: string, patch: Partial<AutoReply>) => {
    setErr(null);
    setCfg((c) =>
      id === 'welcome' || id === 'away' ? { ...c, [id]: { ...c[id], ...patch } } : { ...c, replies: c.replies.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  };
  const addReply = (word = ''): string => {
    const id = newId();
    setCfg((c) => ({ ...c, replies: [...c.replies, { id, on: true, words: word ? [word] : [], match: 'word', text: '', file: null, choices: [], menu: 'See options' }] }));
    setOpen(id);
    return id;
  };
  const save = async (on = data.on) => {
    if (busy) return;
    const wrong = configProblem(cfg);
    if (wrong && (on || dirty)) {
      setErr(wrong);
      setOpen(wrong.at);
      return;
    }
    setBusy(true);
    setErr(null);
    const clean = readConfig(cfg, cfg.zone);
    const { data: d, error } = await createClient().rpc('whatsapp_auto_save', { p_channel: data.id, p_on: on, p_config: clean });
    setBusy(false);
    if (error) return setErr({ at: '', text: error.message });
    setData(d as WhatsappAuto);
    setSaved(clean);
    setCfg(clean);
  };

  const row = (r: AutoReply, look: { icon: ReactNode; title: string; sub: string }, extra?: ReactNode) => (
    <ReplyCard
      key={r.id}
      reply={r}
      {...look}
      sent={data.sent[r.id] ?? 0}
      open={open === r.id}
      onOpen={() => setOpen(open === r.id ? null : r.id)}
      can={can}
      err={err?.at === r.id ? err.text : null}
      cfg={cfg}
      channelId={data.id}
      onChange={(patch) => setReply(r.id, patch)}
      onNew={addReply}
      onDelete={r.id === 'welcome' || r.id === 'away' ? undefined : () => {
        setCfg((c) => {
          const drop = (x: AutoReply) => ({ ...x, choices: x.choices.filter((k) => k.go !== r.id) });
          return { ...c, welcome: drop(c.welcome), away: drop(c.away), replies: c.replies.filter((x) => x.id !== r.id).map(drop) };
        });
        setOpen(null);
      }}
    >{extra}</ReplyCard>
  );

  const actions = can ? (
    <button type="button" onClick={() => void save()} disabled={busy || !dirty} className="btn btn-bolt h-10 min-w-20 shrink-0">
      {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}{dirty || busy ? 'Save' : 'Saved'}
    </button>
  ) : null;

  return (
    <CrmFrame title="replies" actions={actions}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Link href="/crm/whatsapp" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3.5 text-xs font-bold text-soft transition hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />WhatsApp</Link>
        {numbers.length > 1 ? (
          <select value={data.id} aria-label="Number" onChange={(e) => (!dirty || window.confirm('Leave without saving your changes?')) && router.push(`/crm/whatsapp/replies?number=${e.target.value}`)} className="field h-9 !w-auto !py-0 text-base lg:text-sm">
            {numbers.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select>
        ) : <span className="truncate text-xs text-muted">{data.name || data.phone}</span>}
      </div>
      {err && !err.at ? <p className={`${errorBox} mb-3`} role="alert">{err.text}</p> : null}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-3">
          <section className={`${card} flex items-center gap-3 p-4 sm:p-5`}>
            <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${data.on ? 'bg-[var(--wa-tint)] text-[var(--wa-green)]' : 'bg-surface text-soft'}`}><Bot className="h-5 w-5" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <h2 id="auto-on" className="text-base font-bold">Automatic replies are {data.on ? 'on' : 'off'}</h2>
              <p className="text-xs text-muted">{data.on ? `${total.toLocaleString('en')} sent this month. They pause in a chat when you answer it.` : 'Try them first, then switch them on.'}</p>
            </div>
            <Toggle on={data.on} onChange={(v) => void save(v)} labelledBy="auto-on" disabled={!can || busy} />
          </section>
          {!can ? <p className="px-1 text-xs text-muted">Only an owner or admin of your team can change these.</p> : null}

          {row(cfg.welcome, { icon: <MessageCircle className="h-4 w-4" aria-hidden="true" />, title: 'Welcome', sub: `The first message, or the first after ${WELCOME_AFTER_DAYS} quiet days` })}
          {row(cfg.away, { icon: <Moon className="h-4 w-4" aria-hidden="true" />, title: 'Away', sub: `While you are closed, at most every ${AWAY_EVERY_HOURS} hours` }, <Hours cfg={cfg} can={can} onChange={set} />)}

          <div className="flex items-end justify-between gap-3 px-1 pt-3">
            <div className="min-w-0">
              <h2 className="text-base font-bold">Words and buttons</h2>
              <p className="text-xs text-muted">The first one that fits is sent.</p>
            </div>
            {can && cfg.replies.length < MAX_REPLIES ? <button type="button" onClick={() => addReply()} className="btn btn-ghost btn-sm shrink-0"><Plus className="h-3.5 w-3.5" aria-hidden="true" />Add a reply</button> : null}
          </div>
          {cfg.replies.length === 0 ? <p className={`${card} px-5 py-6 text-center text-sm text-muted`}>For example: when someone writes &quot;price&quot;, send your price list.</p> : null}
          {cfg.replies.map((r) => row(r, {
            icon: r.words.length ? <Quote2 /> : <Hand2 />,
            title: replyName(r, cfg),
            sub: r.words.length ? `Someone writes ${r.words.slice(0, 3).map((w) => `"${w}"`).join(', ')}${r.words.length > 3 ? ` or ${r.words.length - 3} more` : ''}` : 'Only when someone presses its button',
          }))}

          <Person cfg={cfg} can={can} sent={(data.sent.person ?? 0)} onChange={set} />
          <Limits cfg={cfg} can={can} total={total} freeUsed={data.freeUsed} onChange={set} />
          <p className="px-2 text-xs text-muted">Also use greeting or away messages in the WhatsApp Business app? Switch them off there, or customers get two.</p>
        </div>
        <TryIt cfg={cfg} />
      </div>
    </CrmFrame>
  );
}

const Quote2 = () => <span aria-hidden="true" className="text-sm font-extrabold leading-none">Aa</span>;
const Hand2 = () => <span aria-hidden="true" className="h-3 w-5 rounded-full border-2 border-current" />;

/* ---------------------------------- one reply ----------------------------- */

function ReplyCard({ reply: r, icon, title, sub, sent, open, onOpen, can, err, cfg, channelId, onChange, onNew, onDelete, children }: {
  reply: AutoReply;
  icon: ReactNode;
  title: string;
  sub: string;
  sent: number;
  open: boolean;
  onOpen: () => void;
  can: boolean;
  err: string | null;
  cfg: AutoConfig;
  channelId: string;
  onChange: (patch: Partial<AutoReply>) => void;
  onNew: (word: string) => string;
  onDelete?: () => void;
  children?: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open]);
  return (
    <section ref={box} className={`${card} scroll-mt-4`}>
      <div className="flex items-center gap-1 p-2 pr-4 sm:pr-5">
        <button type="button" onClick={onOpen} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2 text-left sm:p-3">
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface max-sm:hidden ${r.on ? 'text-ink' : 'text-faint'}`}>{icon}</span>
          <span className="min-w-0 flex-1">
            <span className={`block truncate text-sm font-bold ${r.on ? '' : 'text-muted'}`}>{title}</span>
            <span className="block text-xs text-muted">{sub}</span>
            {r.on && !open && r.text ? <span className="mt-1 block truncate text-xs text-soft">{r.text}</span> : null}
          </span>
          {sent ? <span className="shrink-0 text-xs text-muted tabular-nums max-sm:hidden">{sent.toLocaleString('en')} sent</span> : null}
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        <Toggle on={r.on} onChange={(on) => onChange({ on })} label={title} disabled={!can} />
      </div>
      {open ? (
        <fieldset disabled={!can} className="min-w-0 space-y-4 px-4 pb-4 sm:px-5 sm:pb-5">
          {children}
          {onDelete ? <Words reply={r} onChange={onChange} /> : null}
          <Message reply={r} channelId={channelId} onChange={onChange} />
          <Buttons reply={r} cfg={cfg} onChange={onChange} onNew={onNew} />
          {err ? <p className={errorBox} role="alert">{err}</p> : null}
          {onDelete && can ? <button type="button" onClick={onDelete} className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold text-[#9F2F2D] transition hover:bg-surface dark:text-[#f2a8a8]"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Delete this reply</button> : null}
        </fieldset>
      ) : null}
    </section>
  );
}

function WordChips({ words, onChange, label }: { words: string[]; onChange: (w: string[]) => void; label: string }) {
  const [text, setText] = useState('');
  const add = () => {
    const more = text.split(',').map((w) => w.trim()).filter((w) => w && !words.some((x) => x.toLowerCase() === w.toLowerCase()));
    if (more.length) onChange([...words, ...new Set(more)]);
    setText('');
  };
  return (
    <div className="field flex min-h-11 flex-wrap items-center gap-1.5 !px-2 !py-1.5">
      {words.map((w) => (
        <span key={w} className="inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-card pl-3 pr-1 text-xs font-bold">
          <span className="truncate">{w}</span>
          <button type="button" onClick={() => onChange(words.filter((x) => x !== w))} aria-label={`Remove ${w}`} className="grid h-5 w-5 place-items-center rounded-full text-muted hover:text-ink"><X className="h-3 w-3" aria-hidden="true" /></button>
        </span>
      ))}
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          } else if (e.key === 'Backspace' && !text && words.length) onChange(words.slice(0, -1));
        }}
        maxLength={60}
        aria-label={label}
        placeholder={words.length ? 'Add another' : 'price, how much'}
        className="h-7 min-w-24 flex-1 bg-transparent px-1.5 text-base outline-none lg:text-sm"
      />
    </div>
  );
}

function Words({ reply: r, onChange }: { reply: AutoReply; onChange: (patch: Partial<AutoReply>) => void }) {
  return (
    <div>
      <p className={fieldLabel}>When someone writes</p>
      <WordChips words={r.words} onChange={(words) => onChange({ words })} label="Words" />
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedPills
          ariaLabel="How the words must fit"
          size="sm"
          value={r.match}
          onChange={(match) => onChange({ match })}
          options={[
            { value: 'word' as const, label: 'Whole word', title: '"price" fits "what is the price?", not "prices"' },
            { value: 'contains' as const, label: 'Part', title: '"price" also fits "prices"' },
            { value: 'exact' as const, label: 'Only this', title: 'The message is only this word' },
          ]}
        />
        {r.words.length === 0 ? <span className="text-xs text-muted">No words: it only comes from a button.</span> : null}
      </div>
    </div>
  );
}

function Message({ reply: r, channelId, onChange }: { reply: AutoReply; channelId: string; onChange: (patch: Partial<AutoReply>) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const addName = () => {
    const el = area.current;
    const at = el?.selectionStart ?? r.text.length;
    const text = `${r.text.slice(0, at)}{{name}}${r.text.slice(el?.selectionEnd ?? at)}`;
    if (text.length > TEXT_MAX) return;
    onChange({ text });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + 8, at + 8);
    });
  };
  const addFile = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    setBusy(true);
    try {
      const picked = await pickFile(f);
      URL.revokeObjectURL(picked.url);
      const up = await uploadChatFile({ channelId }, picked);
      onChange({ file: { ...up, type: CHAT_FILE_TYPES[up.mime].type, media_id: /out-([\w-]+)\./.exec(up.path)?.[1] ?? '', state: 'ready' } });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The file could not be uploaded. Try again.');
    }
    setBusy(false);
  };
  const pill = 'inline-flex h-8 items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-bold text-soft transition hover:text-ink disabled:opacity-50';
  return (
    <div>
      <label className="block">
        <span className={fieldLabel}>Send this</span>
        <textarea ref={area} value={r.text} onChange={(e) => onChange({ text: e.target.value })} maxLength={TEXT_MAX} rows={3} className={`${fieldText} field-sizing-content max-h-72 min-h-20 resize-y`} />
      </label>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={addName} title="Their first name goes here" className={pill}>Customer&apos;s name</button>
        {r.file ? (
          <span className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-surface pl-3 pr-1 text-xs font-bold">
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{r.file.name}</span><span className="shrink-0 font-normal text-muted">{sizeText(r.file.size)}</span>
            <button type="button" onClick={() => onChange({ file: null })} aria-label="Remove the file" className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted hover:text-ink"><X className="h-3 w-3" aria-hidden="true" /></button>
          </span>
        ) : (
          <button type="button" disabled={busy} onClick={() => input.current?.click()} className={pill}>
            {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />}{busy ? 'Adding' : 'Photo or file'}
          </button>
        )}
        <span className="ml-auto text-xs text-muted tabular-nums">{r.text.length} / {TEXT_MAX.toLocaleString('en')}</span>
        <input
          ref={input}
          type="file"
          className="hidden"
          aria-label="Photo or file to send"
          accept={[CHAT_ACCEPT.photos, CHAT_ACCEPT.document, CHAT_ACCEPT.audio].join(',')}
          onChange={(e) => {
            void addFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {err ? <p className={`${errorBox} mt-2`} role="alert">{err}</p> : null}
    </div>
  );
}

function Buttons({ reply: r, cfg, onChange, onNew }: { reply: AutoReply; cfg: AutoConfig; onChange: (patch: Partial<AutoReply>) => void; onNew: (word: string) => string }) {
  const set = (id: string, patch: { title?: string; go?: string }) => onChange({ choices: r.choices.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const list = r.choices.length + 1 > MAX_BUTTONS;
  const targets = cfg.replies.filter((x) => x.id !== r.id);
  return (
    <div>
      <p className={fieldLabel}>Buttons to press</p>
      {r.choices.length ? (
        <ul className="space-y-2">
          {r.choices.map((c, i) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2">
              <input value={c.title} onChange={(e) => set(c.id, { title: e.target.value })} maxLength={TITLE_MAX} placeholder="Prices" aria-label={`Button ${i + 1}`} className={`${fieldText} min-w-0 flex-1 basis-32`} />
              <span className="flex min-w-0 flex-1 basis-44 items-center gap-1">
                <select
                  value={targets.some((t) => t.id === c.go) ? c.go : ''}
                  aria-label={`What ${c.title || `button ${i + 1}`} answers`}
                  onChange={(e) => set(c.id, { go: e.target.value === '+' ? onNew(c.title.trim()) : e.target.value })}
                  className={`${fieldText} min-w-0 flex-1`}
                >
                  <option value="" disabled>Pick the answer</option>
                  {targets.map((t) => <option key={t.id} value={t.id}>{replyName(t, cfg)}{t.on ? '' : ' (off)'}</option>)}
                  <option value="+">New answer...</option>
                </select>
                <button type="button" onClick={() => onChange({ choices: r.choices.filter((x) => x.id !== c.id) })} aria-label={`Remove ${c.title || 'button'}`} className={quietBtn}><X className="h-4 w-4" aria-hidden="true" /></button>
              </span>
            </li>
          ))}
          <li className="flex items-center gap-2 rounded-full bg-surface px-3.5 py-2.5 text-xs text-muted"><UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span><b className="text-soft">{cfg.person.label}</b> is always the last one.</span></li>
        </ul>
      ) : null}
      {r.choices.length < MAX_CHOICES ? (
        <button type="button" onClick={() => onChange({ choices: [...r.choices, { id: newId(), title: '', go: '' }] })} className={`btn btn-ghost btn-sm ${r.choices.length ? 'mt-2' : ''}`}><Plus className="h-3.5 w-3.5" aria-hidden="true" />Add a button</button>
      ) : null}
      {list ? (
        <label className="mt-3 block max-w-xs">
          <span className={fieldLabel}>WhatsApp shows this many as a list. It opens with</span>
          <input value={r.menu} onChange={(e) => onChange({ menu: e.target.value })} maxLength={TITLE_MAX} className={fieldText} />
        </label>
      ) : null}
    </div>
  );
}

/* ------------------------------- hours, person, limits -------------------- */

function Hours({ cfg, can, onChange }: { cfg: AutoConfig; can: boolean; onChange: (patch: Partial<AutoConfig>) => void }) {
  const set = (i: number, h: [string, string] | null) => onChange({ hours: cfg.hours.map((x, k) => (k === i ? h : x)) });
  const zones = useMemo(() => {
    const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    return all.includes(cfg.zone) ? all : [cfg.zone, ...all];
  }, [cfg.zone]);
  const time = 'field h-9 !w-auto min-w-0 max-sm:flex-1 max-sm:[&::-webkit-calendar-picker-indicator]:hidden !px-2.5 !py-0 text-base tabular-nums lg:text-sm';
  return (
    <div>
      <p className={fieldLabel}>You are open</p>
      <ul className="space-y-1.5">
        {DAY_NAMES.map((d, i) => {
          const h = cfg.hours[i];
          return (
            <li key={d} className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1.5">
              <Toggle on={!!h} onChange={(on) => set(i, on ? cfg.hours.find((x) => x) ?? ['09:00', '18:00'] : null)} label={`Open on ${d}`} disabled={!can} />
              <span className={`w-12 shrink-0 text-sm sm:w-24 ${h ? 'font-bold' : 'text-muted'}`}><span className="sm:hidden">{d.slice(0, 3)}</span><span className="max-sm:hidden">{d}</span></span>
              {h ? (
                <span className="flex min-w-0 items-center gap-1.5 max-sm:w-full max-sm:pb-1">
                  <input type="time" value={h[0]} onChange={(e) => e.target.value && set(i, [e.target.value, h[1]])} aria-label={`${d}, from`} className={time} />
                  <span className="text-xs text-muted">to</span>
                  <input type="time" value={h[1]} onChange={(e) => e.target.value && set(i, [h[0], e.target.value])} aria-label={`${d}, to`} className={time} />
                </span>
              ) : <span className="text-sm text-muted">Closed</span>}
            </li>
          );
        })}
      </ul>
      <label className="mt-3 block max-w-xs">
        <span className={fieldLabel}>Time zone</span>
        <select value={cfg.zone} onChange={(e) => onChange({ zone: e.target.value })} className={fieldText}>{zones.map((z) => <option key={z} value={z}>{z.replaceAll('_', ' ')}</option>)}</select>
      </label>
    </div>
  );
}

function Person({ cfg, can, sent, onChange }: { cfg: AutoConfig; can: boolean; sent: number; onChange: (patch: Partial<AutoConfig>) => void }) {
  const set = (patch: Partial<AutoConfig['person']>) => onChange({ person: { ...cfg.person, ...patch } });
  return (
    <fieldset disabled={!can} className={`${card} !mt-6 min-w-0 p-4 sm:p-5`}>
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface"><UserRound className="h-4 w-4" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold">When someone wants a person</h2>
          <p className="text-xs text-muted">You get an alert and automatic replies stop in that chat. This is always on{sent ? `, ${sent.toLocaleString('en')} this month` : ''}.</p>
        </div>
      </div>
      <p className={`${fieldLabel} mt-4`}>They write</p>
      <WordChips words={cfg.person.words} onChange={(words) => set({ words })} label="Words for a person" />
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_200px]">
        <label className="block min-w-0"><span className={fieldLabel}>They get</span><input value={cfg.person.text} onChange={(e) => set({ text: e.target.value })} maxLength={TEXT_MAX} className={fieldText} /></label>
        <label className="block min-w-0"><span className={fieldLabel}>Its button says</span><input value={cfg.person.label} onChange={(e) => set({ label: e.target.value })} maxLength={TITLE_MAX} className={fieldText} /></label>
      </div>
      <p className="mt-3 text-xs text-muted">Someone who writes only &quot;stop&quot; gets no more automatic replies at all.</p>
    </fieldset>
  );
}

function Limits({ cfg, can, total, freeUsed, onChange }: { cfg: AutoConfig; can: boolean; total: number; freeUsed: number; onChange: (patch: Partial<AutoConfig>) => void }) {
  return (
    <fieldset disabled={!can} className={`${card} min-w-0 p-4 sm:p-5`}>
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface"><Clock className="h-4 w-4" aria-hidden="true" /></span>
        <h2 className="text-sm font-bold">When to stay quiet</h2>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className={fieldLabel}>After a person answers, no automatic replies for</span>
          <select value={cfg.quiet} onChange={(e) => onChange({ quiet: Number(e.target.value) })} className={fieldText}>
            {(QUIET.some(([v]) => v === cfg.quiet) ? QUIET : [[cfg.quiet, `${cfg.quiet} hours`] as [number, string], ...QUIET]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="block min-w-0">
          <span className={fieldLabel}>Most automatic replies in a month</span>
          <input
            inputMode="numeric"
            value={cfg.limit || ''}
            placeholder="0"
            onChange={(e) => onChange({ limit: Math.min(999_999, Number(e.target.value.replace(/\D/g, '')) || 0) })}
            className={`${fieldText} tabular-nums`}
          />
          <span className="mt-1 block text-xs text-muted">{total.toLocaleString('en')} sent this month.</span>
        </label>
      </div>
      <div className="mt-4 flex items-center gap-3 border-t border-line-soft pt-4">
        <div className="min-w-0 flex-1">
          <p id="auto-paid" className="text-sm font-bold">Go on after the free replies</p>
          <p className="text-xs text-muted">Meta gives {FREE_REPLIES.toLocaleString('en')} free replies a month, yours and automatic ones together. {freeUsed.toLocaleString('en')} used. {cfg.paid ? 'After that, Meta charges your card for each one.' : 'After that, automatic replies stop until next month.'}</p>
        </div>
        <Toggle on={cfg.paid} onChange={(paid) => onChange({ paid })} labelledBy="auto-paid" disabled={!can} />
      </div>
    </fieldset>
  );
}

/* ----------------------------------- try it ------------------------------- */

type Line = { me: boolean; text: string; reply?: AutoReply; choices?: { id: string; title: string }[]; file?: string; note?: string };

function TryIt({ cfg }: { cfg: AutoConfig }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [when, setWhen] = useState<'open' | 'closed'>('open');
  const [ended, setEnded] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [lines]);
  const again = () => {
    setLines([]);
    setEnded(false);
  };
  const say = (words: string, press?: string) => {
    const mine: Line = { me: true, text: words };
    if (ended) return setLines((l) => [...l, mine, { me: false, text: '', note: 'No automatic reply: this chat waits for a person.' }]);
    // The page tries both, whatever the time is now.
    const test = { ...readConfig(cfg, cfg.zone), hours: Array.from({ length: 7 }, () => (when === 'open' ? (['00:00', '00:00'] as [string, string]) : null)) };
    const pick = pickReply(test, { text: words, press, isNew: !lines.length, awaySent: lines.some((l) => l.reply?.id === 'away'), now: new Date() });
    let back: Line;
    if (pick.do === 'nothing') back = { me: false, text: '', note: 'No automatic reply fits. It waits for you.' };
    else if (pick.do === 'reply') {
      const choices = choicesOf(test, pick.reply);
      back = { me: false, text: fillText(pick.reply.text, 'Aina'), reply: pick.reply, choices, file: pick.reply.file && fileFits(pick.reply.file, choices.length) ? pick.reply.file.name : undefined };
    } else {
      back = { me: false, text: pick.do === 'person' ? test.person.text : STOP_TEXT };
      setEnded(true);
    }
    setLines((l) => [...l, mine, back]);
  };
  return (
    <section aria-label="Try it" className={`${card} flex h-[560px] max-h-[calc(100dvh-7rem)] min-w-0 flex-col overflow-hidden lg:sticky lg:top-4`}>
      <header className="flex items-center gap-2 border-b border-line-soft px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold">Try it</h2>
          <p className="truncate text-xs text-muted">Nothing is sent.</p>
        </div>
        {cfg.away.on ? <SegmentedPills ariaLabel="Try while" size="sm" value={when} onChange={(v) => { setWhen(v); again(); }} options={[{ value: 'open' as const, label: 'Open' }, { value: 'closed' as const, label: 'Closed' }]} /> : null}
        <button type="button" onClick={again} disabled={!lines.length} aria-label="Start over" title="Start over" className={quietBtn}><RotateCcw className="h-4 w-4" aria-hidden="true" /></button>
      </header>
      <div ref={box} aria-live="polite" className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain bg-paper px-4 py-4">
        {lines.length === 0 ? <p className="px-4 pt-16 text-center text-sm text-muted">Say hello to see your welcome message.</p> : null}
        {lines.map((l, i) => l.note ? (
          <p key={i} className="py-1 text-center text-xs text-muted">{l.note}</p>
        ) : (
          <div key={i} className={`flex ${l.me ? 'justify-end' : 'justify-start'}`}>
            <div className={`${l.me ? 'wa-out' : 'wa-in'} wa-first min-w-0 max-w-[86%] px-2.5 py-1.5 text-[14.5px] leading-[1.35]`}>
              {l.file ? <span className="mb-1 flex min-w-0 items-center gap-2 rounded-lg bg-black/[0.06] px-2 py-1.5 text-[13px] font-bold dark:bg-black/20"><FileText className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate">{l.file}</span></span> : null}
              <p className="whitespace-pre-wrap break-words">{l.text}</p>
              {l.choices?.length ? <ChoiceRows titles={l.choices.map((c) => c.title)} menu={l.reply?.menu} onPick={i === lines.length - 1 ? (k) => say(l.choices![k].title, l.choices![k].id) : undefined} /> : null}
            </div>
          </div>
        ))}
      </div>
      <form
        className="flex items-center gap-2 border-t border-line-soft p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          say(text.trim());
          setText('');
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} placeholder="Hello" aria-label="Message as a customer" className="field h-10 min-w-0 flex-1 text-base lg:text-sm" />
        <button type="submit" disabled={!text.trim()} aria-label="Send" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--wa-green)] text-white transition disabled:opacity-40"><Send className="h-4 w-4" aria-hidden="true" /></button>
      </form>
    </section>
  );
}
