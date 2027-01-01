'use client';

/**
 * Shared pieces of the Community inbox (Comments + Messages): the two-pane
 * shell, the person face with its platform badge, the channel filter strip
 * and the relative timestamp. Both tabs render the same layout — a list on
 * the left and the open item on the right at lg+, one or the other below.
 */

import { Fragment, useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, User, MessageCircle } from '@/components/icons';
import SafeImg from '@/components/SafeImg';
import SegmentedPills from '@/components/ui/segmented-pills';
import ChannelAvatar from '@/components/ChannelAvatar';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { channelAvatar } from '@/lib/channelAvatar';
import { providerMeta } from '@/lib/providers';
import { splitMatches } from '@/lib/communitySearch';
import type { ConnectedChannel } from '@/lib/types';

export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const days = Math.floor(h / 24);
  if (days < 7) return `${days}d`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Day label for chat separators: Today, Yesterday, or the date. */
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: days < 7 ? 'long' : undefined,
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

/** The time beside a chat in the list: today's clock, Yesterday, the weekday, or the date. */
export function chatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const day = dayLabel(iso);
  if (day === 'Today') return clock(iso);
  const days = (Date.now() - new Date(iso).getTime()) / 86_400_000;
  return day === 'Yesterday' ? day : new Date(iso).toLocaleDateString(undefined, days < 6 ? { weekday: 'long' } : { day: 'numeric', month: 'numeric', year: 'numeric' });
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * A person on the other side: platform avatar when known, initial bubble when
 * not, with the network's logo riding in the corner so a mixed list reads at
 * a glance.
 */
/** Meta only shares most commenters' identity with apps it has approved for
 *  it, and LinkedIn may send no names at all, so the worker stores these
 *  placeholders when no name came back. */
const PLACEHOLDERS = new Set(['page visitor', 'instagram user', 'facebook user', 'linkedin member']);
export function isAnonymous(name: string | null | undefined): boolean {
  const n = (name ?? '').trim().toLowerCase();
  return !n || PLACEHOLDERS.has(n);
}

/** A readable label for a commenter: their name, else "<Network> user". */
export function commenterName(name: string | null | undefined, platform?: string): string {
  if (!isAnonymous(name)) return String(name).trim();
  const label = platform === 'instagram' ? 'Instagram user' : platform === 'facebook' ? 'Facebook user' : platform === 'linkedin' ? 'LinkedIn member' : 'Someone';
  return label;
}

/** WhatsApp never gives a customer's picture to anyone, so their initial gets a colour of its own. */
const TINTS = ['#2f8bf0', '#8b5cf6', '#d9467f', '#e0752d', '#1f9d57', '#0f97a8'];
const tintOf = (name: string): string => TINTS[[...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length];

export function Face({
  name,
  avatar,
  size = 40,
  platform,
  tint = false,
}: {
  name: string | null;
  avatar: string | null | undefined;
  size?: number;
  platform?: string;
  tint?: boolean;
}) {
  const color = tint && !avatar ? tintOf(name ?? '') : null;
  const letter = isAnonymous(name) ? '' : (name ?? '').trim().replace('@', '').charAt(0).toUpperCase();
  const badge = Math.max(14, Math.round(size * 0.42));
  const initial = letter ? (
    <span className="font-display font-extrabold" style={{ fontSize: Math.round(size * 0.4) }}>
      {letter}
    </span>
  ) : (
    <User style={{ width: size * 0.5, height: size * 0.5 }} />
  );
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      <span
        className={`flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-surface text-soft ${
          avatar || color ? '' : 'border border-line'
        }`}
        style={color ? { background: `color-mix(in srgb, ${color} 24%, var(--color-card))`, color: `color-mix(in srgb, ${color} 62%, var(--color-ink))` } : undefined}
      >
        {avatar ? (
          <SafeImg
            src={avatar}
            alt=""
            width={size}
            height={size}
            fallback={initial}
            className="h-full w-full object-cover"
          />
        ) : (
          initial
        )}
      </span>
      {platform ? (
        <span
          className="absolute -right-1 -bottom-1 flex rounded-full bg-[var(--face-ring,var(--color-card))] p-0.5"
          style={{ width: badge + 4, height: badge + 4 }}
        >
          {platform === 'link' ? (
            // Not a network: met on the link page (p380). Disc and mark in one drawing.
            <svg viewBox="0 0 24 24" className="block h-full w-full" fill="#fff">
              <circle cx="12" cy="12" r="12" fill="#8A5A00" />
              <path transform="translate(4.2 4.2) scale(.65)" d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z" />
            </svg>
          ) : platform === 'shop' ? (
            <svg viewBox="0 0 24 24" className="block h-full w-full" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="12" fill="#7F54B3" stroke="none" />
              <path transform="translate(5.4 5) scale(.55)" d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0" />
            </svg>
          ) : <BrandIcon provider={platform as BrandProvider} mark={(badge - 6) / badge} className="h-full w-full" />}
        </span>
      ) : null}
    </span>
  );
}

/** Horizontal, swipeable channel filter: never wraps, so it stays one row on a phone. */
export function ChannelStrip({
  channels,
  value,
  onChange,
}: {
  channels: ConnectedChannel[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (channels.length < 2) return null;
  return (
    <SegmentedPills
      ariaLabel="Filter by channel"
      value={value}
      onChange={(id) => onChange(id === value ? 'all' : id)}
      className="w-full"
      buttonClassName="!py-1"
      options={[
        { value: 'all', label: 'All' },
        ...channels.map((c) => {
          const name = c.display_name || providerMeta(c.provider).label;
          return {
            value: c.id,
            title: `${name} · ${providerMeta(c.provider).label}`,
            label: (
              <>
                <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={22} />
                <span className="max-w-32 truncate">{name}</span>
              </>
            ),
          };
        }),
      ]}
    />
  );
}

/**
 * "Last opened" stamps per post / conversation, kept on this device. An item
 * is new when something arrived after you last opened it; opening it clears
 * that. (The comment `status` column means "not replied yet", not unread.)
 */
export function useSeen(workspaceId: string, section: 'comments' | 'messages') {
  const key = `sosial:seen:${section}:${workspaceId}`;
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      setSeen(JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, string>);
    } catch {
      setSeen({});
    }
    setReady(true);
  }, [key]);
  const markSeen = useCallback(
    (item: string, at: string = new Date().toISOString()) => {
      setSeen((prev) => {
        if (prev[item] && prev[item] >= at) return prev;
        const next = { ...prev, [item]: at };
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          /* private mode / blocked storage: stays in memory for this visit */
        }
        return next;
      });
    },
    [key],
  );
  return { seen, markSeen, ready };
}

/** Small single-choice switch used for sort and status filters. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return <SegmentedPills ariaLabel={label} value={value} onChange={onChange} options={options} size="sm" />;
}

/** A small menu that looks like the other pills. */
export function PillSelect<T extends string>({
  label, value, options, onChange, active = false,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  active?: boolean;
}) {
  return (
    <span className="relative shrink-0">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={`appearance-none rounded-full border bg-card py-1 pr-6 pl-2.5 text-[11px] font-bold outline-none transition hover:border-ink focus-visible:ring-2 focus-visible:ring-accent/40 ${active ? 'border-ink text-ink' : 'border-line text-soft'}`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 h-3 w-3 -translate-y-1/2 text-faint" aria-hidden="true" />
    </span>
  );
}

/**
 * Phone chat sizing. On iOS the keyboard shrinks only the *visual* viewport
 * (100dvh stays put), so a pane sized in dvh runs under the keyboard and the
 * page scrolls behind it. Track visualViewport instead, and lock the page
 * underneath while the full-screen pane is up.
 */
function usePhonePane(active: boolean): CSSProperties | undefined {
  const [box, setBox] = useState<{ h: number; top: number } | null>(null);
  useEffect(() => {
    if (!active || isWide()) {
      setBox(null);
      return;
    }
    const vv = window.visualViewport;
    const sync = () => setBox({ h: vv?.height ?? window.innerHeight, top: vv?.offsetTop ?? 0 });
    sync();
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);
    window.addEventListener('resize', sync);
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = 'hidden';
    return () => {
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      html.style.overflow = prev;
    };
  }, [active]);
  return box ? ({ '--pane-h': `${box.h}px`, '--pane-top': `${box.top}px` } as CSSProperties) : undefined;
}

/**
 * The inbox frame: list + detail side by side at lg+, a single pane below.
 * `detailOpen` decides which pane a phone sees; the desktop always sees both.
 * Fixed height so the list and the thread scroll on their own and the reply
 * box stays pinned to the bottom. On a phone the open item leaves the page
 * chrome behind and takes the whole screen, messenger-style, sized to the
 * visible viewport so the composer sits right on top of the keyboard.
 */
export function InboxShell({
  list,
  detail,
  detailOpen,
  aside,
  tall = false,
}: {
  list: ReactNode;
  detail: ReactNode;
  detailOpen: boolean;
  /** Third column at xl+ (the customer card). Below xl the caller shows it another way. */
  aside?: ReactNode;
  /** Nothing sits between the page title and this frame (the CRM's Chats). */
  tall?: boolean;
}) {
  const phone = usePhonePane(detailOpen);
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] ${tall ? 'h-[calc(100dvh-10.25rem)] lg:h-[calc(100dvh-8.25rem)]' : 'h-[calc(100dvh-13.5rem)] lg:h-[calc(100dvh-12.5rem)]'} min-h-[420px] overflow-hidden rounded-[var(--radius-card)] border border-line bg-card lg:min-h-[460px] lg:grid-cols-[minmax(320px,400px)_1fr] ${aside ? 'xl:grid-cols-[320px_minmax(0,1fr)_280px]' : ''}`}>
      <section
        aria-label="List"
        className={`min-h-0 flex-col border-line lg:flex lg:border-r ${detailOpen ? 'hidden' : 'flex'}`}
      >
        {list}
      </section>
      <section
        aria-label="Detail"
        style={phone}
        className={`min-h-0 min-w-0 flex-col lg:flex ${
          detailOpen
            ? 'fixed inset-x-0 top-[var(--pane-top,0px)] z-50 flex h-[var(--pane-h,100dvh)] bg-card lg:static lg:z-auto lg:h-auto'
            : 'hidden'
        }`}
      >
        {detail}
      </section>
      {aside ? (
        <section aria-label="Customer" className="hidden min-h-0 min-w-0 flex-col border-l border-line xl:flex">
          {aside}
        </section>
      ) : null}
    </div>
  );
}

/** Pane header padding: clears the notch / status bar when the pane is full-screen on a phone. */
export const paneHead =
  'flex items-center gap-2 border-b border-line px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-4 lg:gap-2.5 lg:py-2.5';

/** Composer padding: clears the home indicator on a phone. */
export const paneFoot =
  'border-t border-line bg-card px-2.5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4 lg:py-3';

/** Composer text: 16px below lg, or iOS zooms the page in on focus. */
export const composerText =
  'block min-w-0 flex-1 resize-none bg-transparent py-1 text-base leading-snug text-ink outline-none placeholder:text-faint lg:text-sm lg:leading-relaxed';

/** Centered placeholder used for empty lists and the unopened detail pane. */
export function PaneEmpty({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-surface text-faint">{icon}</span>
      <p className="mt-3 font-display text-base font-extrabold">{title}</p>
      {children ? <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-muted">{children}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** Grow a textarea with its content, up to a comfortable cap. */
export function grow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}

/** True at the desktop breakpoint, where both panes show and the first item opens by default. */
export function isWide(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
}

export const errorBox =
  'rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]';

/** A line with the search words marked (lib/communitySearch). */
export function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  return (
    <>
      {splitMatches(text, term).map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-[3px] bg-accent/45 px-px text-inherit">
            {p.text}
          </mark>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}
