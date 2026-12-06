'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, CloudUpload, Link2, Loader2, Plus, Search, X } from '@/components/icons';
import { MoreHorizontal } from 'lucide-react';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { BLOCK_ICONS } from '@/components/linkBlocks/editors';
import { CATALOG, CATALOG_CATEGORIES, catalogFor, looksLikeUrl, QUICK_TILES, type CatalogCategory, type CatalogItem } from '@/lib/linkCatalog';
import { detectLink, LINK_BLOCK_LIMIT } from '@/lib/linkPage';

/**
 * The link page editor's building blocks (the shell is in LinkPageEditor):
 * a switch, the drill-in header, menu rows, a small menu, the Add sheet and
 * the "Added" toast. Sosial's own surfaces and the bolt yellow throughout.
 */

/** An on/off switch (role=switch), green when on. */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className={`relative h-6 w-10 shrink-0 rounded-full transition disabled:opacity-40 ${on ? 'bg-[#2E9E5B]' : 'bg-line'}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[1.125rem]' : 'left-0.5'}`} />
    </button>
  );
}

/** The top of a panel: a back arrow when it's a drill-in, its title, and actions on the right. */
export function PanelHead({ title, onBack, aside, sub }: { title: ReactNode; onBack?: () => void; aside?: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-6 flex items-start gap-2.5">
      {onBack ? (
        <button type="button" onClick={onBack} aria-label="Back" className="-ml-2 mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-soft transition hover:bg-paper-dim hover:text-ink">
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
      ) : null}
      <div className="min-w-0 flex-1">
        <h2 className="truncate font-display text-[22px] font-extrabold leading-tight tracking-[-0.02em] text-ink">{title}</h2>
        {sub ? <p className="mt-1 text-[12.5px] leading-snug text-muted">{sub}</p> : null}
      </div>
      {aside ? <div className="flex shrink-0 items-center gap-1">{aside}</div> : null}
    </div>
  );
}

/** A small heading over a group of rows ("Customise"). */
export function GroupLabel({ children }: { children: ReactNode }) {
  return <p className="mb-2.5 mt-7 px-1 text-[10px] font-bold uppercase tracking-[0.14em] text-muted first:mt-0">{children}</p>;
}

/** A menu row that opens a page: an icon tile, a name, its current value and a chevron. */
export function NavRow({ icon, label, value, onClick, preview }: { icon: ReactNode; label: string; value?: ReactNode; onClick: () => void; preview?: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="group flex w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition hover:bg-surface">
      <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface text-ink transition group-hover:bg-card">{preview ?? icon}</span>
      {/* The name keeps its room; the current value gives way on a narrow panel. */}
      <span className="shrink-0 text-sm font-semibold text-ink">{label}</span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-faint">{value}</span>
      <ChevronRight className="h-4 w-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden="true" />
    </button>
  );
}

/** A setting on one line: words on the left, a control on the right. */
export function SettingRow({ title, hint, children, id }: { title: ReactNode; hint?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1">
      <span id={id} className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{title}</span>
        {hint ? <span className="mt-0.5 block text-xs text-muted">{hint}</span> : null}
      </span>
      {children}
    </div>
  );
}

/** A ⋯ button with a few actions; closes on a pick, outside click or Esc. */
export function Kebab({ label, items }: { label: string; items: { label: string; icon?: ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener('mousedown', close);
    addEventListener('keydown', close);
    return () => {
      removeEventListener('mousedown', close);
      removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className="grid h-8 w-8 place-items-center rounded-full text-faint hover:bg-card hover:text-ink"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 top-9 z-30 min-w-[10rem] overflow-hidden rounded-2xl bg-card p-1 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.35)] ring-1 ring-line">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                it.onClick();
              }}
              className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold disabled:opacity-40 ${it.danger ? 'text-[#B3261E] hover:bg-[#FDF1F0]' : 'text-ink hover:bg-surface'}`}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** An entry's icon: its brand mark, else its kind's icon on its tint. */
export function CatalogIcon({ item, size = 'md' }: { item: CatalogItem; size?: 'md' | 'lg' }) {
  const Icon = BLOCK_ICONS[item.kind] ?? Link2;
  const box = size === 'lg' ? 'h-11 w-11 rounded-2xl' : 'h-9 w-9 rounded-xl';
  return (
    <span className={`grid shrink-0 place-items-center ${box}`} style={{ background: item.brand ? 'var(--color-surface)' : item.tint ?? 'var(--color-surface)' }}>
      {item.brand ? <BrandIcon provider={item.brand as BrandProvider} className="h-[18px] w-[18px]" /> : <Icon className="h-[18px] w-[18px] text-[#1C1A14]" aria-hidden="true" />}
    </span>
  );
}

/**
 * The Add panel: paste a link (Sosial picks the right block for it) or browse
 * what a page can hold by what you want to do. It replaces the panel content
 * in place, so the live preview stays visible while you pick.
 */
export function AddPanel({
  initialCat = 'suggested',
  atCap,
  busy,
  onClose,
  onPick,
  onPaste,
  onUpload,
}: {
  initialCat?: CatalogCategory | 'all';
  atCap: boolean;
  busy: boolean;
  onClose: () => void;
  onPick: (item: CatalogItem) => void;
  /** Add the pasted address as the block it's detected as. */
  onPaste: (url: string) => Promise<boolean>;
  /** Open the device's photo picker and add the chosen picture as a block. */
  onUpload: () => void;
}) {
  const [cat, setCat] = useState<CatalogCategory | 'all'>(initialCat);
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const url = looksLikeUrl(q) ? detectLink(q) : null;
  const items = catalogFor(cat, url ? '' : q);
  const tiles = QUICK_TILES.map((id) => CATALOG.find((c) => c.id === id)!).filter(Boolean);
  const kindWord = url ? (url.kind === 'embed' ? 'a player' : url.kind === 'social' ? 'a social icon' : 'a link button') : '';
  const paste = async () => {
    if (!url || busy || atCap) return;
    if (await onPaste(q)) onClose();
  };

  return (
    <>
      <PanelHead
        onBack={onClose}
        title="Add to your page"
        sub="Paste a link, or pick what you want to add"
      />
      <label className="mt-1 flex h-12 items-center gap-2 rounded-full bg-surface px-4 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-add-q">
        <Search className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
        <input
          ref={input}
          id="lp-add-q"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (url) void paste();
              else if (items[0] && !atCap) onPick(items[0]);
            }
          }}
          placeholder="Paste a link, or search: shop, TikTok, FAQ…"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
        />
        {q ? (
          <button type="button" onClick={() => setQ('')} aria-label="Clear" className="grid h-6 w-6 place-items-center rounded-full text-faint hover:text-ink">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </label>
      {atCap ? (
        <p className="mt-3 rounded-2xl bg-accent-soft px-4 py-2.5 text-xs font-semibold text-[#1C1A14]">
          Your page holds {LINK_BLOCK_LIMIT} layers, the most a page can. Delete one to add another.
        </p>
      ) : null}

      {!url ? (
        <button
          type="button"
          onClick={onUpload}
          disabled={busy || atCap}
          className="mt-3 flex w-full items-center gap-3 rounded-2xl bg-surface p-3 text-left transition hover:bg-accent-soft disabled:opacity-50"
        >
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-bolt text-[#1C1A14]">
            {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <CloudUpload className="h-5 w-5" aria-hidden="true" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-ink">Upload a photo from your device</span>
            <span className="block text-xs text-muted">JPG, PNG or WebP. It joins the page right away.</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
        </button>
      ) : null}

      {url ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => void paste()}
            disabled={busy || atCap}
            className="flex w-full items-center gap-3 rounded-2xl bg-surface p-3 text-left ring-2 ring-accent transition hover:bg-accent-soft disabled:opacity-50"
          >
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-bolt text-[#1C1A14]">
              {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Plus className="h-5 w-5" aria-hidden="true" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold text-ink">Add “{url.title}”</span>
              <span className="block truncate text-xs text-muted">As {kindWord} · {url.url.replace(/^https?:\/\//, '')}</span>
            </span>
            <kbd className="hidden rounded-md bg-card px-2 py-1 text-[11px] font-semibold text-soft sm:inline">Enter</kbd>
          </button>
          <p className="mt-3 px-1 text-xs text-muted">Sosial reads the address: YouTube, Spotify and TikTok videos become players, profiles become icons, the rest a button.</p>
        </div>
      ) : (
        <div className="mt-4">
          {!q ? (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {CATALOG_CATEGORIES.map((c) => (
                <button key={c.id} type="button" onClick={() => setCat(c.id)} aria-current={cat === c.id ? 'true' : undefined} className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${cat === c.id ? 'bg-ink text-card' : 'bg-surface text-soft hover:text-ink'}`}>
                  {c.label}
                </button>
              ))}
            </div>
          ) : null}
          {cat === 'suggested' && !q ? (
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {tiles.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onPick(t)}
                  disabled={atCap}
                  className="group flex flex-col items-start gap-3 rounded-2xl bg-surface p-3 text-left transition hover:-translate-y-0.5 hover:bg-accent-soft disabled:pointer-events-none disabled:opacity-40"
                >
                  <CatalogIcon item={t} />
                  <span className="text-sm font-bold text-ink">{t.label}</span>
                </button>
              ))}
            </div>
          ) : null}
          {!q ? <p className="mb-1 px-2 text-[11px] font-bold uppercase tracking-[0.08em] text-faint">{CATALOG_CATEGORIES.find((c) => c.id === cat)?.label}</p> : null}
          {items.length ? (
            <ul>
              {items.map((it) => (
                <li key={it.id}>
                  <button
                    type="button"
                    onClick={() => onPick(it)}
                    disabled={atCap}
                    className="group flex w-full items-center gap-3 rounded-2xl px-2 py-2.5 text-left transition hover:bg-surface disabled:pointer-events-none disabled:opacity-40"
                  >
                    <CatalogIcon item={it} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{it.label}</span>
                      <span className="block truncate text-xs text-muted">{it.desc}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2 py-6 text-sm text-muted">Nothing called “{q}”. Paste its link instead and Sosial makes the right block for it.</p>
          )}
          <p className="mt-4 px-2 text-xs text-faint">Not here? Paste any link above: it works with every site.</p>
        </div>
      )}
    </>
  );
}

/** A note that slides in at the top and leaves by itself ("Added · Copy link"). */
export function Toast({ text, action, onAction, onDone }: { text: string; action?: string; onAction?: () => void; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 4200);
    return () => clearTimeout(t);
  }, [text, onDone]);
  return (
    <div role="status" aria-live="polite" className="lp-toast fixed left-1/2 top-4 z-[70] flex -translate-x-1/2 items-center gap-3 rounded-full bg-[#1C1A14] py-1.5 pl-4 pr-1.5 text-sm font-semibold text-white shadow-[0_18px_40px_-14px_rgba(0,0,0,0.6)]">
      <span className="grid h-5 w-5 place-items-center rounded-full bg-bolt text-[11px] text-[#1C1A14]" aria-hidden="true">✓</span>
      <span>{text}</span>
      {action && onAction ? (
        <button type="button" onClick={onAction} className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold hover:bg-white/20">
          {action}
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
