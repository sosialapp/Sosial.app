'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ChartColumn, Check, Copy, ExternalLink, ImagePlus, Inbox, Link2, ListChecks, Loader2, Lock, Pencil, Plus, RefreshCw, Trash2, X } from '@/components/icons';
import { PLANS, type PlanKey } from '@/lib/billing/plans';
import { handleProblem, LINK_PAGE_COOKIE, normalizeHandle, randomFormCode } from '@/lib/linkPage';
import { signPaths } from '@/lib/contentBank';
import { createFormPage, createPage, deletePage } from '@/lib/linkPageClient';
import LinkTools from '@/components/LinkTools';

export interface DashboardPage {
  id: string;
  handle: string;
  title: string;
  published: boolean;
  /** The profile picture set on the page, if any. */
  avatarId: string | null;
  /** Its signed URL, or null when there is none (or it couldn't be signed on the server). */
  avatar: string | null;
  /** A form page (profile.kind 'form'), not a link in bio. */
  form?: boolean;
  /** Where it's shared: /@handle, or /f/<code> for a form page (lib/linkProfile pagePath). */
  path: string;
}

/** Pages shown before "Show all", so the tools stay within reach. */
const FIRST_PAGES = 4;

/** What a new page is: the two kinds, picked before its address. */
const KINDS = [
  { id: 'links', icon: Link2, title: 'Link in bio', text: 'Your links, shop, socials and more on one page.' },
  { id: 'form', icon: ListChecks, title: 'Form page', text: 'One form, like Google Forms: a banner, your questions, answers in Insights.' },
] as const;

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K` : String(n));

/**
 * Profile link home (/link-page): the workspace's pages with their links come
 * first, then the tools, last week's numbers and the plan's page allowance.
 */
export default function LinkPagesDashboard({ workspaceId, pages: initial, stats, responses = {}, plan, pageLimit, siteUrl }: {
  workspaceId: string;
  pages: DashboardPage[];
  stats: Record<string, { views: number; clicks: number }>;
  /** Form responses per page (pages with none are left out). */
  responses?: Record<string, number>;
  plan: PlanKey;
  pageLimit: number | null;
  siteUrl: string;
}) {
  const router = useRouter();
  const host = siteUrl.replace(/^https?:\/\//, '');
  const [pages, setPages] = useState(initial);
  const [claiming, setClaiming] = useState(initial.length === 0);
  const [claim, setClaim] = useState('');
  const [kind, setKind] = useState<'links' | 'form'>('links');
  // The new form's link, made here so the dialog shows the real address
  // (after mount: a server-rendered code would not match the browser's).
  const [formCode, setFormCode] = useState('');
  useEffect(() => setFormCode(randomFormCode()), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const sb = async () => (await import('@/lib/supabase/client')).createClient();

  // Profile pictures by media id. One the server couldn't sign, or whose link has expired, is signed again here, once.
  const [pics, setPics] = useState<Record<string, string>>(() => Object.fromEntries(initial.flatMap((p) => (p.avatarId && p.avatar ? [[p.avatarId, p.avatar]] : []))));
  const signedAgain = useRef(new Set<string>());
  const signPics = async (ids: string[]) => {
    const want = ids.filter((id) => !signedAgain.current.has(id));
    if (!want.length) return;
    want.forEach((id) => signedAgain.current.add(id));
    try {
      const c = await sb();
      const { data } = await c.from('media_assets').select('id,thumb_path,storage_path').eq('workspace_id', workspaceId).in('id', want);
      const rows = (data ?? []) as { id: string; thumb_path: string | null; storage_path: string }[];
      const urls = await signPaths(c, rows.map((r) => r.thumb_path || r.storage_path));
      setPics((cur) => ({ ...cur, ...Object.fromEntries(rows.flatMap((r) => { const u = urls.get(r.thumb_path || r.storage_path); return u ? [[r.id, u]] : []; })) }));
    } catch {
      // The initial stays; the page itself is not affected.
    }
  };
  useEffect(() => {
    void signPics(initial.flatMap((p) => (p.avatarId && !p.avatar ? [p.avatarId] : [])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const picFailed = (id: string) => {
    setPics(({ [id]: _gone, ...rest }) => rest);
    void signPics([id]);
  };

  const used = pages.length;
  const shown = showAll ? pages : pages.slice(0, FIRST_PAGES);
  /** The first link-in-bio page (QR codes and insights open on it), else none. */
  const firstLinks = pages.find((p) => !p.form) ?? null;
  const full = pageLimit != null && used >= pageLimit;
  const totals = pages.reduce((a, p) => ({ views: a.views + (stats[p.id]?.views ?? 0), clicks: a.clicks + (stats[p.id]?.clicks ?? 0) }), { views: 0, clicks: 0 });
  const claimHandle = normalizeHandle(claim);
  // A form page needs no address: it's shared at /f/<code> (p242).
  const claimProblem = kind === 'links' && claim ? handleProblem(claimHandle, plan) : null;

  /** The form and errors sit above the pages; the tools that open them sit below. */
  const toTop = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));

  const edit = (id: string, at = '') => {
    document.cookie = `${LINK_PAGE_COOKIE}=${id}; path=/; max-age=31536000; samesite=lax`;
    router.push(`/link-page/edit?page=${id}${at}`);
  };
  const create = async () => {
    const problem = kind === 'links' ? handleProblem(claimHandle, plan) : null;
    if (problem) return setErr(problem);
    setErr(null);
    setBusy('new');
    try {
      const p = kind === 'form'
        ? await createFormPage(await sb(), workspaceId, null, pageLimit, formCode || undefined)
        : await createPage(await sb(), workspaceId, claimHandle, '', pageLimit);
      edit(p.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong. Try again.');
      setBusy(null);
    }
  };
  const copy = async (p: DashboardPage) => {
    await navigator.clipboard.writeText(`${siteUrl}${p.path}`).catch(() => {});
    setCopied(p.id);
    setTimeout(() => setCopied((c) => (c === p.id ? null : c)), 1600);
  };
  const remove = async (p: DashboardPage) => {
    const what = p.form ? `the form ${host}${p.path}` : `@${p.handle}`;
    if (!window.confirm(`Delete ${what}? The page, its ${p.form ? 'questions' : 'links'}, versions and stats are deleted${p.form ? ' and the address stops working' : ', and the address is free for anyone'}. This can’t be undone.`)) return;
    if (!window.confirm(`Last check: permanently delete ${what}? This cannot be undone.`)) return;
    setErr(null);
    setBusy(p.id);
    try {
      const c = await sb();
      await deletePage(c, workspaceId, p.id);
      setPages((l) => l.filter((x) => x.id !== p.id));
      // Clear the public page's cache so the address stops showing it now.
      const token = (await c.auth.getSession()).data.session?.access_token;
      if (token) {
        void fetch('/api/link/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ pageId: p.id, previousHandle: p.handle }),
        }).catch(() => {});
      }
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t delete that page.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-24 pt-4 sm:px-6 sm:pt-6 lg:mx-0 lg:max-w-none lg:px-0 lg:pt-8">
      <div className="flex items-end justify-between gap-3 lg:items-center">
        <div className="min-w-0">
          <p className="eyebrow lg:hidden">Link in bio</p>
          <h1 className="page-title mt-1 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">Your link pages</h1>
        </div>
        <button
          type="button"
          onClick={() => (full ? undefined : setClaiming(true))}
          disabled={full}
          data-tour="link-new"
          className="btn btn-bolt h-10 shrink-0 !px-5 disabled:opacity-50 max-sm:w-10 max-sm:!px-0"
          title={full ? `${PLANS[plan].label} includes ${pageLimit} pages` : undefined}
        >
          {full ? <Lock className="h-4 w-4" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}<span className="max-sm:sr-only">New page</span>
        </button>
      </div>

      {err ? <p id="lp-err" className="mt-4 rounded-2xl bg-[#fde8e8] px-4 py-2.5 text-sm font-semibold text-[#9b1c1c]" role="alert">{err}</p> : null}

      {claiming && !full ? (
        <form
          id="lp-claim"
          onSubmit={(e) => { e.preventDefault(); void create(); }}
          className="mt-5 rounded-3xl bg-card p-5"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-extrabold tracking-tight">{pages.length ? 'A new page' : 'Claim your link'}</h2>
              <p className="mt-0.5 text-sm text-soft">{kind === 'form' ? 'Your form gets its own private link, made for you. Nothing goes live until you publish.' : 'Pick what it is and its address. Nothing goes live until you publish.'}</p>
            </div>
            {pages.length ? (
              <button type="button" onClick={() => { setClaiming(false); setClaim(''); setErr(null); }} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-full text-soft hover:bg-surface hover:text-ink">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div role="radiogroup" aria-label="What this page is" className="mt-4 grid gap-2 sm:grid-cols-2">
            {KINDS.map((k) => {
              const on = kind === k.id;
              return (
                <button
                  key={k.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setKind(k.id)}
                  className={`flex items-start gap-3 rounded-2xl p-3.5 text-left transition ${on ? 'bg-accent-soft ring-2 ring-bolt' : 'bg-surface hover:ring-1 hover:ring-line'}`}
                >
                  <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${on ? 'bg-ink text-card' : 'bg-card text-ink'}`}>
                    <k.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-extrabold text-ink">{k.title}</span>
                    <span className="mt-0.5 block text-xs text-soft">{k.text}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {kind === 'form' ? (
              <div className="flex h-11 min-w-0 flex-1 items-center gap-1 rounded-2xl max-sm:basis-full bg-surface pl-3.5 pr-1.5">
                <p className="min-w-0 flex-1 truncate text-sm font-semibold text-muted" aria-label="Your form's link">
                  {host}/f/{formCode ? <span className="font-bold text-ink">{formCode}</span> : <span className="inline-block h-3.5 w-20 animate-pulse rounded bg-line align-middle" />}
                </p>
                <button type="button" onClick={() => setFormCode(randomFormCode())} title="Make another link" aria-label="Make another link" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-soft hover:bg-card hover:text-ink">
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ) : (
            <label className="flex min-w-0 flex-1 items-center rounded-2xl max-sm:basis-full bg-surface px-3.5 focus-within:ring-2 focus-within:ring-bolt">
              <span className="shrink-0 text-sm font-semibold text-muted">{host}/@</span>
              <input
                value={claim}
                onChange={(e) => { setClaim(e.target.value); setErr(null); }}
                placeholder="yourname"
                autoFocus
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={31}
                aria-label="Page address"
                aria-invalid={!!claimProblem}
                className="h-11 min-w-0 flex-1 bg-transparent text-sm font-bold text-ink focus:outline-none"
              />
            </label>
            )}
            <button type="submit" disabled={(kind === 'links' && !claim) || !!claimProblem || busy === 'new'} className="btn btn-bolt h-11 !px-5 disabled:opacity-50 max-sm:w-full">
              {busy === 'new' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}{kind === 'form' ? 'Create form' : 'Create page'}
            </button>
          </div>
          {claimProblem ? <p className="mt-2 text-xs font-semibold text-[#b42318]">{claimProblem}</p> : null}
        </form>
      ) : null}

      {pages.length ? (
        <ul className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {shown.map((p, i) => {
            const st = stats[p.id];
            const pic = p.avatarId ? pics[p.avatarId] : undefined;
            const name = p.form ? p.title || 'Untitled form' : `@${p.handle}`;
            return (
              <li key={p.id} data-tour={i === 0 ? 'link-page' : undefined} className="group flex flex-col rounded-3xl bg-card p-4 ring-1 ring-ink/[0.04] transition hover:shadow-[0_2px_14px_rgba(28,26,20,0.1)]">
                <div className="flex min-w-0 items-center gap-3">
                <button
                  type="button"
                  onClick={() => edit(p.id, '&picture=1')}
                  title={p.avatarId ? 'Change the picture' : 'Add a picture'}
                  aria-label={`${p.avatarId ? 'Change the picture of' : 'Add a picture to'} ${name}`}
                  className="relative h-14 w-14 shrink-0 rounded-full transition hover:ring-2 hover:ring-bolt"
                >
                  <span className="grid h-full w-full place-items-center overflow-hidden rounded-full bg-surface">
                    {p.avatarId && pic ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={pic} alt="" onError={() => picFailed(p.avatarId as string)} className="h-full w-full object-cover" />
                    ) : (
                      p.form ? <ListChecks className="h-5 w-5 text-ink" aria-hidden="true" /> : <span className="text-base font-extrabold text-ink">{p.handle.charAt(0).toUpperCase()}</span>
                    )}
                  </span>
                  {p.avatarId ? null : (
                    <span className="absolute -bottom-0.5 -right-0.5 grid h-6 w-6 place-items-center rounded-full bg-bolt text-[#1C1A14] ring-2 ring-card">
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  )}
                </button>
                <button type="button" onClick={() => edit(p.id)} className="min-w-0 flex-1 text-left" aria-label={`Edit ${name}`}>
                  <span className="block min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-display text-base font-extrabold tracking-tight">{name}</span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${p.published ? 'bg-[#e3f5ea] text-[#1f7a45]' : 'bg-surface text-muted'}`}>
                        {p.published ? 'Live' : 'Draft'}
                      </span>
                    </span>
                    <span className="block truncate text-xs font-semibold text-muted">{p.form ? 'Form page' : p.title || 'Link in bio'}</span>
                  </span>
                </button>
                </div>
                <button
                  type="button"
                  onClick={() => void copy(p)}
                  title="Copy link"
                  aria-label={`Copy link to ${host}${p.path}`}
                  className="mt-3 flex h-11 w-full min-w-0 items-center gap-2 rounded-full bg-surface pl-3.5 pr-1.5 text-left sm:pl-4 transition hover:ring-1 hover:ring-line"
                >
                  <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-ink sm:text-sm">{host}{p.path}</span>
                  <span className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-card px-2 text-xs font-bold text-ink sm:px-3" aria-live="polite">
                    {copied === p.id ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span className="max-sm:sr-only">{copied === p.id ? 'Copied' : 'Copy'}</span>
                  </span>
                </button>
                <p className="mt-3 flex items-center gap-1.5 text-xs font-semibold text-soft">
                  <ChartColumn className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
                  {st ? `${compact(st.views)} views · ${compact(st.clicks)} clicks` : 'No visits yet'}
                  <span className="text-faint">· 7 days</span>
                </p>
                {responses[p.id] ? (
                  <button type="button" onClick={() => edit(p.id, '&view=insights#responses')} className="mt-1.5 flex items-center gap-1.5 text-left text-xs font-bold text-ink underline-offset-2 hover:underline">
                    <Inbox className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
                    {compact(responses[p.id])} form {responses[p.id] === 1 ? 'response' : 'responses'}
                  </button>
                ) : null}
                <div className="mt-auto flex items-center gap-1.5 pt-4">
                  <button type="button" onClick={() => edit(p.id)} className="btn btn-bolt btn-sm h-9 flex-1 justify-center">
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />Edit
                  </button>
                  <a href={`${siteUrl}${p.path}`} target="_blank" rel="noopener noreferrer" title={p.published ? 'Open the live page' : 'Not live yet'} aria-label={`Open ${host}${p.path}`} className="grid h-9 w-9 place-items-center rounded-full bg-surface text-ink hover:ring-1 hover:ring-line">
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </a>
                  <button type="button" onClick={() => void remove(p)} disabled={busy === p.id} title="Delete page" aria-label={p.form ? `Delete the form ${host}${p.path}` : `Delete @${p.handle}`} className="grid h-9 w-9 place-items-center rounded-full bg-surface text-soft hover:bg-[#fde8e8] hover:text-[#b42318] disabled:opacity-50">
                    {busy === p.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                  </button>
                </div>
              </li>
            );
          })}
          {/* Fills the empty half of the last row; phones have the button on top. */}
          {!full && !claiming && shown.length % 2 === 1 ? (
            <li className="max-sm:hidden">
              <button type="button" onClick={() => setClaiming(true)} className="grid h-full min-h-[9.5rem] w-full place-items-center rounded-3xl border-2 border-dashed border-line text-sm font-bold text-soft transition hover:border-bolt hover:text-ink">
                <span className="flex flex-col items-center gap-1.5"><Plus className="h-5 w-5" aria-hidden="true" />New page</span>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {pages.length > FIRST_PAGES && !showAll ? (
        <div className="mt-3 flex justify-center">
          <button type="button" onClick={() => setShowAll(true)} className="btn btn-sm h-9 bg-card !px-4 text-ink hover:ring-1 hover:ring-line">
            Show all {pages.length} pages
          </button>
        </div>
      ) : null}

      {/* Four square tools: the link shortener opens here, the rest open a page or start a form. */}
      <LinkTools
        workspaceId={workspaceId}
        siteUrl={siteUrl}
        onQr={firstLinks ? () => edit(firstLinks.id, '&view=qr') : null}
        onForm={() => {
          if (full) {
            setErr(`${PLANS[plan].label} includes ${pageLimit} pages. Upgrade or delete one to make a form.`);
            toTop('lp-err');
            return;
          }
          setKind('form');
          setClaiming(true);
          setErr(null);
          toTop('lp-claim');
        }}
        onInsights={pages[0] ? () => edit((firstLinks ?? pages[0]).id, '&view=insights') : null}
      />

      {/* The plan's allowance and the week's numbers, all pages together. */}
      <section className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-3xl bg-card p-4">
          <p className="text-xs font-bold text-muted">{PLANS[plan].label} plan</p>
          <p className="mt-1 font-display text-2xl font-extrabold tracking-tight">
            {used}
            <span className="text-base font-bold text-faint"> / {pageLimit == null ? '∞' : pageLimit}</span>
          </p>
          {pageLimit != null ? (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface" aria-hidden="true">
              <div className={`h-full rounded-full ${full ? 'bg-[#dc2626]' : 'bg-bolt'}`} style={{ width: `${Math.min(100, (used / Math.max(1, pageLimit)) * 100)}%` }} />
            </div>
          ) : null}
          <p className="mt-2 text-[11px] font-semibold text-faint">
            {full ? <Link href="/billing" className="text-ink underline">Upgrade for more pages</Link> : pageLimit == null ? 'Unlimited pages' : `${pageLimit - used} more ${pageLimit - used === 1 ? 'page' : 'pages'} on your plan`}
          </p>
        </div>
        {[
          ['Views', compact(totals.views)],
          ['Clicks', compact(totals.clicks)],
          ['Click rate', totals.views ? `${Math.round((totals.clicks / totals.views) * 100)}%` : '–'],
        ].map(([k, v]) => (
          <div key={k} className="rounded-3xl bg-card p-4">
            <p className="text-xs font-bold text-muted">{k}</p>
            <p className="mt-1 font-display text-2xl font-extrabold tracking-tight">{v}</p>
            <p className="mt-2 text-[11px] font-semibold text-faint">Last 7 days, all pages</p>
          </div>
        ))}
      </section>
    </div>
  );
}
