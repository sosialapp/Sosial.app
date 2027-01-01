'use client';

import { useEffect, useState } from 'react';
import { ChartColumn, Check, Copy, ExternalLink, Link2, ListChecks, Loader2, QrCode, Trash2, X } from '@/components/icons';
import { createShortLink, deleteShortLink, listShortLinks, shortUrl, SHORT_LINKS_MAX, type ShortLink } from '@/lib/shortLinks';

const sb = async () => (await import('@/lib/supabase/client')).createClient();

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K` : String(n));

const SOURCE_LABELS: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', google: 'Google', x: 'X', linkedin: 'LinkedIn',
  whatsapp: 'WhatsApp', telegram: 'Telegram', tiktok: 'TikTok', threads: 'Threads', youtube: 'YouTube',
  pinterest: 'Pinterest', reddit: 'Reddit', bing: 'Bing', duckduckgo: 'DuckDuckGo', yahoo: 'Yahoo',
  direct: 'Direct', sosial: 'Sosial',
};
const sourceLabel = (key: string) =>
  SOURCE_LABELS[key] ?? key.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const sourceEntries = (l: ShortLink): [string, number][] =>
  Object.entries(l.source_counts ?? {})
    .filter(([, n]) => typeof n === 'number' && n > 0)
    .map(([k, n]) => [k, Number(n)] as [string, number])
    .sort((a, b) => b[1] - a[1]);

/**
 * The Tools row on the link pages home: four square boxes. The link
 * shortener opens here; the others go to the page editor or start a form.
 */
export default function LinkTools({ workspaceId, siteUrl, onQr, onForm, onInsights }: {
  workspaceId: string;
  siteUrl: string;
  /** Open the QR code settings of a page (null when there's no page yet). */
  onQr: (() => void) | null;
  /** Start a new form page. */
  onForm: () => void;
  /** Open a page's insights (null when there's no page yet). */
  onInsights: (() => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const tiles = [
    { id: 'short', icon: Link2, title: 'Link shortener', text: 'Make any long link short', onClick: () => setOpen((o) => !o), on: open },
    { id: 'qr', icon: QrCode, title: 'QR code', text: 'For your page and its links', onClick: onQr, on: false },
    { id: 'form', icon: ListChecks, title: 'Form', text: 'Questions with answers saved', onClick: onForm, on: false },
    { id: 'insights', icon: ChartColumn, title: 'Insights', text: 'Views, visitors and clicks', onClick: onInsights, on: false },
  ];
  return (
    <section className="mt-6" aria-labelledby="lp-tools">
      <h2 id="lp-tools" className="text-xs font-bold uppercase tracking-[0.08em] text-faint">Tools</h2>
      <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4" data-tour="link-tools">
        {tiles.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={t.onClick ?? undefined}
            disabled={!t.onClick}
            aria-expanded={t.id === 'short' ? open : undefined}
            title={!t.onClick ? 'Make a page first' : undefined}
            className={`flex aspect-square flex-col justify-between rounded-3xl p-4 text-left transition hover:-translate-y-0.5 lg:aspect-auto lg:min-h-28 lg:gap-3 lg:hover:translate-y-0 disabled:pointer-events-none disabled:opacity-40 ${t.on ? 'bg-accent-soft ring-2 ring-bolt' : 'bg-card hover:shadow-[0_2px_14px_rgba(28,26,20,0.1)]'}`}
          >
            <span className={`grid h-11 w-11 place-items-center rounded-2xl ${t.on ? 'bg-ink text-card' : 'bg-surface text-ink'}`}>
              <t.icon className="h-5 w-5" aria-hidden="true" />
            </span>
            <span>
              <span className="block font-display text-[15px] font-extrabold leading-tight tracking-tight text-ink">{t.title}</span>
              <span className="mt-1 block text-xs leading-snug text-soft">{t.text}</span>
            </span>
          </button>
        ))}
      </div>
      {open ? <LinkShortener workspaceId={workspaceId} siteUrl={siteUrl} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

/** Shorten a link, copy it, and see every short link with its clicks. */
export function LinkShortener({ workspaceId, siteUrl, onClose }: { workspaceId: string; siteUrl: string; onClose?: () => void }) {
  const host = siteUrl.replace(/^https?:\/\//, '');
  const [links, setLinks] = useState<ShortLink[] | null>(null);
  const [long, setLong] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        setLinks(await listShortLinks(await sb(), workspaceId));
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Couldn’t load your short links.');
        setLinks([]);
      }
    })();
  }, [workspaceId]);

  const copy = async (l: ShortLink) => {
    await navigator.clipboard.writeText(shortUrl(l.code, siteUrl)).catch(() => {});
    setCopied(l.id);
    setTimeout(() => setCopied((c) => (c === l.id ? null : c)), 1600);
  };
  const create = async () => {
    setErr(null);
    setBusy('new');
    try {
      const l = await createShortLink(await sb(), workspaceId, long, siteUrl);
      setLinks((cur) => [l, ...(cur ?? [])]);
      setLong('');
      setFresh(l.id);
      void copy(l);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t shorten that link. Try again.');
    } finally {
      setBusy(null);
    }
  };
  const remove = async (l: ShortLink) => {
    if (!window.confirm(`Delete ${host}/s/${l.code}? Anyone who opens it after this gets a “not found” page. This can’t be undone.`)) return;
    setErr(null);
    setBusy(l.id);
    try {
      await deleteShortLink(await sb(), workspaceId, l.id);
      setLinks((cur) => (cur ?? []).filter((x) => x.id !== l.id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t delete that short link.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-3 rounded-3xl bg-card p-5" role="region" aria-label="Link shortener">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-extrabold tracking-tight">Link shortener</h3>
          <p className="mt-0.5 text-sm text-soft">Paste a long link and get a short one at {host}/s/. Clicks are counted, bots left out.</p>
        </div>
        {onClose ? (
          <button type="button" onClick={onClose} aria-label="Close the link shortener" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-soft hover:bg-surface hover:text-ink">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }} className="mt-4 flex flex-wrap gap-2">
        <input
          value={long}
          onChange={(e) => { setLong(e.target.value); setErr(null); }}
          placeholder="https://example.com/a/very/long/link"
          aria-label="Link to shorten"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          className="h-11 min-w-0 flex-1 rounded-2xl bg-surface px-3.5 text-sm font-semibold text-ink placeholder:font-normal placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-bolt"
        />
        <button type="submit" disabled={!long.trim() || busy === 'new'} className="btn btn-bolt h-11 !px-5 disabled:opacity-50">
          {busy === 'new' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Shorten
        </button>
      </form>
      {err ? <p className="mt-2 text-xs font-semibold text-[#b42318]" role="alert">{err}</p> : null}

      {links === null ? (
        <Loader2 className="mt-4 h-4 w-4 animate-spin text-faint" aria-hidden="true" />
      ) : links.length ? (
        <>
          <ul className="mt-4 divide-y divide-line/60">
            {links.map((l) => (
              <li key={l.id} className={`flex items-center gap-3 py-2.5 ${fresh === l.id ? 'rounded-2xl bg-accent-soft px-2' : ''}`}>
                <span className="min-w-0 flex-1">
                  <a href={shortUrl(l.code, siteUrl)} target="_blank" rel="noopener noreferrer" className="block truncate text-sm font-extrabold text-ink hover:underline">{host}/s/{l.code}</a>
                  <span className="block truncate text-xs text-muted" title={l.target}>{l.target.replace(/^https?:\/\//, '')}</span>
                  {sourceEntries(l).length ? (
                    <span className="block truncate text-[10px] font-semibold text-faint" title={sourceEntries(l).map(([k, n]) => `${sourceLabel(k)}: ${n}`).join(', ')}>
                      {sourceEntries(l).slice(0, 4).map(([k, n]) => `${sourceLabel(k)} ${compact(n)}`).join(' · ')}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-right text-xs font-semibold tabular-nums text-soft">{compact(l.clicks)} {l.clicks === 1 ? 'click' : 'clicks'}</span>
                <button type="button" onClick={() => void copy(l)} title="Copy short link" aria-label={`Copy ${host}/s/${l.code}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-ink hover:ring-1 hover:ring-line">
                  {copied === l.id ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                </button>
                <a href={l.target} target="_blank" rel="noopener noreferrer" title="Open the long link" aria-label={`Open ${l.target}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-ink hover:ring-1 hover:ring-line max-sm:hidden">
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </a>
                <button type="button" onClick={() => void remove(l)} disabled={busy === l.id} title="Delete short link" aria-label={`Delete ${host}/s/${l.code}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-soft hover:bg-[#fde8e8] hover:text-[#b42318] disabled:opacity-50">
                  {busy === l.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] font-semibold text-faint">{links.length} of {SHORT_LINKS_MAX} short links</p>
        </>
      ) : (
        <p className="mt-4 text-sm text-faint">No short links yet. Your first one shows here, copied and ready to paste.</p>
      )}
    </div>
  );
}
