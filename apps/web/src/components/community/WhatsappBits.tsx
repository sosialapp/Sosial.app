'use client';

/** What only WhatsApp messages have (p364): files, delivery marks, reactions, quotes. */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Camera, Check, CheckCheck, Download, FileText, Headphones, Image as ImageIcon, List, LoaderCircle, Paperclip, Reply, ScrollText, Smartphone, Smile, Video, X } from '@/components/icons';
import SafeImg from '@/components/SafeImg';
import { CHAT_ACCEPT, type PickedFile } from '@/lib/chatFiles';
import { useDismiss } from '@/lib/useDismiss';
import { fileHref, fileKind, sizeText, type ChatFile } from '@/lib/whatsapp';

export interface MessageExtra {
  reaction_in?: string;
  reaction_out?: string;
  /** Why your last reaction did not go out. */
  reaction_error?: string;
  edited?: boolean;
  deleted?: boolean;
  /** The WhatsApp id of the message this one answers. */
  reply_to?: string;
  /** An automatic reply (p372): which one, and the buttons under it. */
  auto?: string;
  /** The template (p375) this was sent with. */
  template?: string;
  choices?: string[];
}

/** A photo over the whole screen, with a way back and a way to keep it. */
function PhotoViewer({ src, save, label, onClose }: { src: string; save: string; label: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Only the photo closes, not the chat behind it.
        e.stopImmediatePropagation();
        close.current();
      } else if (e.key === 'Tab') {
        const all = [...(box.current?.querySelectorAll<HTMLElement>('button, a[href]') ?? [])];
        const at = all.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      before?.focus?.();
    };
  }, []);
  const pill = 'inline-flex h-11 items-center gap-2 rounded-full bg-white/15 px-4 text-sm font-bold text-white transition hover:bg-white/25';
  return createPortal(
    <div ref={box} role="dialog" aria-modal="true" aria-label={label} className="fixed inset-0 z-[80] flex flex-col bg-black/90">
      <div className="flex shrink-0 items-center justify-between gap-3 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:p-4">
        <button type="button" onClick={onClose} className={pill}><ArrowLeft className="h-4 w-4" aria-hidden="true" />Back</button>
        <a href={save} className={pill}><Download className="h-4 w-4" aria-hidden="true" />Download</a>
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-center p-3 pt-0 sm:p-6 sm:pt-0"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <SafeImg src={src} alt={label} fallback={<p className="text-sm text-white">The photo could not be opened. Try again.</p>} className="max-h-full max-w-full rounded-2xl object-contain" />
      </div>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}

/** The message this one answers, in short. Pressing it goes there. */
export function Quote({ from, text, thumb, out, onGo }: { from: string | null; text: string; thumb: string | null; out: boolean; onGo: (() => void) | null }) {
  const look = `mb-1 flex w-full items-center gap-2 overflow-hidden rounded-lg border-l-4 border-[var(--wa-green)] bg-black/[0.06] py-1.5 pl-2 pr-1.5 text-left text-[13px] leading-snug ${out ? 'dark:bg-black/20' : 'dark:bg-white/[0.06]'}`;
  const inside = (
    <>
      <span className="min-w-0 flex-1">
        {from ? <span className="block truncate text-xs font-bold text-[color-mix(in_srgb,var(--wa-green)_70%,var(--wa-text))]">{from}</span> : null}
        <span className="line-clamp-2 break-words text-[var(--wa-quiet)]">{text}</span>
      </span>
      {thumb ? <SafeImg src={thumb} alt="" loading="lazy" className="h-10 w-10 shrink-0 rounded-lg object-cover" /> : null}
    </>
  );
  return onGo
    ? <button type="button" onClick={onGo} aria-label={`Go to the message this answers: ${text}`} className={look}>{inside}</button>
    : <div className={look}>{inside}</div>;
}

export function ChatFileView({ messageId, file: f }: { messageId: string; file: ChatFile }) {
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const quiet = 'text-[var(--wa-quiet)]';
  const kind = fileKind(f);
  if (f.type === 'placeholder' || f.state === 'failed' || broken) {
    return (
      <p className={`flex items-start gap-2 py-0.5 text-[13px] ${quiet}`}>
        <Smartphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{f.type === 'placeholder' ? 'A file is in this message. Open it on your phone.' : f.error || `${kind} could not be opened. Check your phone.`}</span>
      </p>
    );
  }
  if (f.state !== 'ready') {
    return <p className={`flex items-center gap-2 py-0.5 text-[13px] ${quiet}`}><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{f.state === 'sending' ? `Sending ${f.name || kind.toLowerCase()}` : `${kind} is loading`}</p>;
  }
  const href = fileHref(messageId, f);
  const save = fileHref(messageId, f, true);
  const saveButton = (
    <a href={save} aria-label={`Download ${kind.toLowerCase()}`} title="Download" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[var(--wa-quiet)] transition hover:bg-black/10 hover:text-[var(--wa-text)]">
      <Download className="h-4 w-4" aria-hidden="true" />
    </a>
  );
  if (f.type === 'image' || f.type === 'sticker') {
    return (
      <>
        <button type="button" onClick={() => setOpen(true)} className="block max-w-full" aria-label={`Open ${kind.toLowerCase()}`}>
          <SafeImg src={href} alt={kind} loading="lazy" onError={() => setBroken(true)} className={f.type === 'sticker' ? 'h-36 w-36 object-contain' : 'max-h-80 min-h-16 min-w-32 max-w-full rounded-[7px] object-cover sm:max-w-[min(100%,330px)]'} />
        </button>
        {open ? <PhotoViewer src={href} save={save} label={kind} onClose={() => setOpen(false)} /> : null}
      </>
    );
  }
  if (f.type === 'video') {
    return (
      <div className="flex items-end gap-1">
        <video src={href} controls preload="metadata" playsInline onError={() => setBroken(true)} className="max-h-80 min-w-0 max-w-full rounded-[7px] bg-black sm:max-w-[min(100%,330px)]" />
        {saveButton}
      </div>
    );
  }
  if (f.type === 'audio') {
    return (
      <div className="my-1 flex items-center gap-1">
        <audio src={href} controls preload="none" onError={() => setBroken(true)} aria-label={kind} className="h-10 w-60 min-w-0 max-w-full" />
        {saveButton}
      </div>
    );
  }
  return (
    <a href={save} aria-label={`Download ${f.name || kind}`} className="flex w-64 min-w-0 max-w-full items-center gap-2.5 rounded-lg bg-black/[0.06] px-2.5 py-2 dark:bg-black/20">
      <FileText className="h-6 w-6 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-bold">{f.name || kind}</span>
        <span className={`block text-[11px] ${quiet}`}>{sizeText(f.size)}</span>
      </span>
      <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
    </a>
  );
}

/**
 * What a customer can press under a message. Up to three are buttons; more
 * are a list behind one button, as WhatsApp shows them. Without onPick they
 * are only shown.
 */
export function ChoiceRows({ titles, menu, onPick, className = '-mx-2.5 -mb-1.5' }: { titles: string[]; menu?: string; onPick?: (i: number) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const look = 'flex min-h-9 w-full items-center justify-center gap-1.5 border-t border-black/10 px-2 py-1.5 text-center text-[13.5px] font-bold text-[color-mix(in_srgb,var(--wa-green)_78%,var(--wa-text))] dark:border-white/10';
  const list = titles.length > 3 && !!onPick;
  return (
    <div className={`mt-1.5 ${className}`}>
      {list ? <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={look}><List className="h-4 w-4 shrink-0" aria-hidden="true" />{menu}</button> : null}
      {list && !open ? null : titles.map((t, i) =>
        onPick ? <button key={t} type="button" onClick={() => onPick(i)} className={`${look} transition last:rounded-b-[10px] hover:bg-black/[0.05] dark:hover:bg-white/[0.06]`}>{t}</button>
          : <span key={t} className={look}>{t}</span>)}
    </div>
  );
}

/** One grey tick sent, two delivered, two blue ones read. */
export function DeliveryMark({ delivery }: { delivery: string | null | undefined }) {
  if (delivery === 'read') return <span title="Read" className="inline-flex align-[-3px] text-[var(--wa-tick)]"><CheckCheck className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Read</span></span>;
  if (delivery === 'delivered') return <span title="Delivered" className="inline-flex align-[-3px]"><CheckCheck className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Delivered</span></span>;
  return <span title="Sent" className="inline-flex align-[-3px]"><Check className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Sent</span></span>;
}

export function Reactions({ extra, out }: { extra: MessageExtra | null | undefined; out: boolean }) {
  const all = [extra?.reaction_in, extra?.reaction_out].filter(Boolean);
  if (!all.length) return null;
  return <span className={`relative z-[1] -mt-1.5 flex ${out ? 'justify-end pr-2' : 'justify-start pl-2'}`}><span className="rounded-full border border-line bg-card px-1.5 text-sm leading-6" aria-label={`Reaction: ${all.join(' ')}`}>{all.join(' ')}</span></span>;
}

/** What the next message answers, above the text box (p379). */
export function ReplyRow({ from, text, thumb, busy, onRemove }: { from: string | null; text: string; thumb: string | null; busy: boolean; onRemove: () => void }) {
  return (
    <div className="mb-1.5 flex items-center gap-1 rounded-2xl bg-[var(--wa-field)] p-1.5 pr-2 text-[var(--wa-text)] [&>div]:mb-0 [&>div]:min-w-0 [&>div]:flex-1">
      <Quote from={from === 'You' ? 'Reply to yourself' : `Reply to ${from}`} text={text} thumb={thumb} out={false} onGo={null} />
      <button type="button" disabled={busy} onClick={onRemove} aria-label="Do not quote this message" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[var(--wa-quiet)] transition hover:text-[var(--wa-text)] disabled:opacity-40">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** WhatsApp's own six. */
const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/**
 * Reply and the smile, beside a message. On computers they show when you point
 * at the message, on phones beside the newest one (tapping any other works too).
 */
export function MessageActions({ open, newest, onReply, onReact }: { open: boolean; newest: boolean; onReply?: () => void; onReact?: () => void }) {
  const look = 'grid h-9 w-8 place-items-center rounded-full transition hover:text-[var(--wa-text)]';
  return (
    <div className={`shrink-0 self-center text-[var(--wa-quiet)] transition focus-within:opacity-100 lg:flex ${newest || open ? 'flex' : 'hidden'} ${open ? '' : 'lg:opacity-0 lg:group-hover:opacity-100'}`}>
      {onReply ? (
        <button type="button" onClick={onReply} aria-label="Reply to this message" title="Reply" className={look}>
          <Reply className="h-[18px] w-[18px]" aria-hidden="true" />
        </button>
      ) : null}
      {onReact ? (
        <button type="button" onClick={onReact} aria-expanded={open} aria-label="React to this message" title="React" className={`${look} ${open ? 'text-[var(--wa-text)]' : ''}`}>
          <Smile className="h-[18px] w-[18px]" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/** What a tap on a message offers: a reaction to theirs, a reply to any. */
export function MessageMenu({ now, out, onPick, onReply, onClose }: { now: string | undefined; out: boolean; onPick?: (emoji: string) => void; onReply?: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
    box.current?.querySelector('button')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div ref={box} role="group" aria-label={onPick ? 'React or reply' : 'Reply'} className={`mt-1.5 flex w-fit max-w-full flex-wrap gap-0.5 rounded-3xl border border-line bg-card p-1 ${out ? 'ml-auto' : ''}`}>
      {onPick ? EMOJI.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => onPick(e === now ? '' : e)}
          aria-pressed={e === now}
          aria-label={e === now ? `Take back ${e}` : `React with ${e}`}
          className={`grid h-10 w-10 min-w-0 shrink place-items-center rounded-full text-xl transition hover:bg-surface ${e === now ? 'bg-[var(--wa-tint)]' : ''}`}
        >
          {e}
        </button>
      )) : null}
      {onReply ? (
        <button type="button" onClick={onReply} className="flex h-10 items-center gap-2 rounded-full px-3.5 text-sm font-bold text-ink transition hover:bg-surface">
          <Reply className="h-4 w-4" aria-hidden="true" />Reply
        </button>
      ) : null}
    </div>
  );
}

/** Photo, Video, Voice message... with a small drawing, for the list. */
export function KindIcon({ type }: { type: string | undefined }) {
  const Icon = type === 'image' || type === 'sticker' ? Camera : type === 'video' ? Video : type === 'audio' ? Headphones : FileText;
  return <Icon className="mr-1 inline-block h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />;
}

const ATTACH: { key: keyof typeof CHAT_ACCEPT; label: string; icon: ReactNode }[] = [
  { key: 'document', label: 'Document', icon: <FileText className="h-5 w-5 text-[#8b5cf6]" aria-hidden="true" /> },
  { key: 'photos', label: 'Photos and videos', icon: <ImageIcon className="h-5 w-5 text-[#2f8bf0]" aria-hidden="true" /> },
  { key: 'audio', label: 'Audio', icon: <Headphones className="h-5 w-5 text-[#f0702f]" aria-hidden="true" /> },
];

/** The paperclip and what it offers. */
export function AttachMenu({ disabled, onPick, onTemplate }: { disabled: boolean; onPick: (f: File | undefined) => void; onTemplate?: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useDismiss(box, open, () => {
    setOpen(false);
    if (box.current?.contains(document.activeElement)) opener.current?.focus();
  });
  return (
    <div ref={box} className="relative shrink-0">
      <input
        ref={input}
        type="file"
        className="hidden"
        aria-label="File to send"
        onChange={(e) => {
          onPick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <button
        ref={opener}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Add a photo or file"
        title="Add a photo or file"
        className={`grid h-10 w-10 place-items-center rounded-full text-[var(--wa-quiet)] transition hover:bg-black/[0.06] hover:text-[var(--wa-text)] disabled:opacity-40 dark:hover:bg-white/10 ${open ? 'bg-black/[0.06] dark:bg-white/10' : ''}`}
      >
        <Paperclip className="h-5 w-5" aria-hidden="true" />
      </button>
      {open ? (
        <div className="absolute bottom-full left-0 z-20 mb-2 w-56 rounded-3xl bg-[var(--wa-field)] p-1.5 text-[var(--wa-text)] shadow-[0_8px_30px_rgb(0_0_0/0.22)]">
          {ATTACH.map((a) => (
            <button
              key={a.key}
              type="button"
              onClick={() => {
                setOpen(false);
                if (!input.current) return;
                input.current.accept = CHAT_ACCEPT[a.key];
                input.current.click();
              }}
              className="flex h-11 w-full items-center gap-3 rounded-full px-3.5 text-left text-[15px] transition hover:bg-black/[0.06] dark:hover:bg-white/10"
            >
              {a.icon}
              {a.label}
            </button>
          ))}
          {onTemplate ? (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onTemplate();
              }}
              className="flex h-11 w-full items-center gap-3 rounded-full px-3.5 text-left text-[15px] transition hover:bg-black/[0.06] dark:hover:bg-white/10"
            >
              <ScrollText className="h-5 w-5 text-[var(--wa-green)]" aria-hidden="true" />
              Template
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The file waiting above the text box. */
export function PickedFileRow({ file, busy, onRemove }: { file: PickedFile; busy: boolean; onRemove: () => void }) {
  return (
    <div className="mb-1.5 flex items-center gap-2.5 rounded-2xl bg-[var(--wa-field)] p-1.5 pr-2 text-[var(--wa-text)]">
      {file.kind === 'image'
        ? <SafeImg src={file.url} alt="" className="h-11 w-11 shrink-0 rounded-xl object-cover" />
        : <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-black/[0.06] dark:bg-white/10"><FileText className="h-5 w-5" aria-hidden="true" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-bold">{file.name}</span>
        <span className="block text-[11px] text-[var(--wa-quiet)]">{sizeText(file.blob.size)}</span>
      </span>
      <button type="button" disabled={busy} onClick={onRemove} aria-label="Remove this file" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[var(--wa-quiet)] transition hover:bg-black/[0.06] hover:text-[var(--wa-text)] disabled:opacity-40 dark:hover:bg-white/10">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
