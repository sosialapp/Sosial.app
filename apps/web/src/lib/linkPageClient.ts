import { emptyForm, fieldsProblem, gateProblem } from './linkForms';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BLOCKS, cleanBlockData, slidesProblem, type BlockFields, type BlockRow } from './linkBlocks';
import { cleanBlockLayout, type BlockLayout } from './linkLayout';
import { alignAndMotion, cleanBlockStyle, isAlignable, isStylable, motionOnly, type BlockStyle } from './linkBlockStyle';
import { isShortSoundcloud } from './linkUrls';
import { linkWriteError, normalizeUrl, randomFormHandle, type LinkBlock, type LinkBlockData, type LinkBlockKind, type LinkPage } from './linkPage';
import { readDoc, type DocContent } from './linkPageDoc';

/**
 * Link page reads and writes for signed-in members (browser and server
 * components), under RLS. The public page uses lib/linkPageServer.ts.
 */

const PAGE_COLUMNS = 'id,handle,title,bio,avatar_media_id,theme,appearance,published,show_branding,show_latest_posts,layout,profile,form_code';
const BLOCK_COLUMNS = 'id,page_id,position,kind,title,subtitle,url,price,media_id,media2_id,data,visible,layout,style';

/** Before p242 is applied there's no form_code column: the same query again without it. */
const PAGE_COLUMNS_NO_CODE = PAGE_COLUMNS.replace(',form_code', '');
async function pageQuery(run: (columns: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<{ data: unknown; error: { message: string } | null }> {
  const first = await run(PAGE_COLUMNS);
  return first.error && /form_code/.test(first.error.message) ? run(PAGE_COLUMNS_NO_CODE) : first;
}

export async function listPages(sb: SupabaseClient, workspaceId: string): Promise<LinkPage[]> {
  const { data, error } = await pageQuery((cols) => sb.from('link_pages').select(cols).eq('workspace_id', workspaceId).order('created_at'));
  if (error) throw new Error('Couldn’t load your link pages.');
  return (data ?? []) as LinkPage[];
}

export async function listBlocks(sb: SupabaseClient, workspaceId: string, pageId: string): Promise<LinkBlock[]> {
  const { data, error } = await sb
    .from('link_blocks')
    .select(BLOCK_COLUMNS)
    .eq('workspace_id', workspaceId)
    .eq('page_id', pageId)
    .is('deleted_at', null)
    .order('position');
  if (error) throw new Error('Couldn’t load the page’s buttons.');
  return (data ?? []) as LinkBlock[];
}

export async function createPage(sb: SupabaseClient, workspaceId: string, handle: string, title: string, pageLimit: number | null, profile?: Record<string, unknown>, formCode?: string): Promise<LinkPage> {
  const insert = (withCode: boolean) => pageQuery((cols) => sb
    .from('link_pages')
    .insert({
      workspace_id: workspaceId,
      handle,
      title: title.slice(0, 80),
      ...(profile ? { profile } : {}),
      // The link the create dialog showed (p245 keeps it when it's free).
      ...(withCode && formCode ? { form_code: formCode } : {}),
    })
    .select(cols)
    .single());
  let { data, error } = await insert(true);
  // Before p242 there is no form_code column: the database names it, try without.
  if (error && formCode && /form_code/.test(error.message)) ({ data, error } = await insert(false));
  if (error) throw new Error(linkWriteError(error.message, pageLimit));
  return data as LinkPage;
}

/**
 * A new form page (profile.kind 'form'): the page and its one form, name and
 * email to start. `formCode` is the link the create dialog showed.
 */
export async function createFormPage(sb: SupabaseClient, workspaceId: string, handle: string | null, pageLimit: number | null, formCode?: string): Promise<LinkPage> {
  // No handle given: a random one nobody sees (the form is shared at /f/<code>, p242); a clash tries another.
  let page: LinkPage | null = null;
  for (let tries = 0; !page; tries++) {
    try {
      page = await createPage(sb, workspaceId, handle ?? randomFormHandle(), '', pageLimit, { kind: 'form' }, formCode);
    } catch (e) {
      if (handle || tries >= 2) throw e;
    }
  }
  // The page exists either way: without its form, the editor offers to add one.
  await addBlock(sb, workspaceId, page.id, 0, { kind: 'form', title: 'Untitled form', data: emptyForm() }).catch(() => null);
  return page;
}

export async function updatePage(sb: SupabaseClient, workspaceId: string, id: string, patch: Partial<Omit<LinkPage, 'id'>>): Promise<LinkPage> {
  const { data, error } = await pageQuery((cols) => sb.from('link_pages').update(patch).eq('id', id).eq('workspace_id', workspaceId).select(cols).single());
  if (error) throw new Error(linkWriteError(error.message));
  return data as LinkPage;
}

export async function deletePage(sb: SupabaseClient, workspaceId: string, id: string): Promise<void> {
  const { error } = await sb.from('link_pages').delete().eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t delete that page.');
}

export interface BlockDraft {
  kind: LinkBlockKind;
  title: string;
  subtitle?: string;
  url?: string | null;
  price?: string;
  media_id?: string | null;
  media2_id?: string | null;
  data?: LinkBlockData;
  /** Size in a bento grid (lib/linkLayout). */
  layout?: BlockLayout;
  /** Icon, alignment and a look of its own (lib/linkBlockStyle); kept only for kinds that take one. */
  style?: BlockStyle;
  visible?: boolean;
}

/**
 * Validate a draft: a cleaned row, or an error message. The shared checks
 * (a web address, a title) and each kind's own come from the block registry.
 */
export function cleanBlock(d: BlockDraft): { row: Record<string, unknown> } | { error: string } {
  const def = BLOCKS[d.kind];
  if (!def) return { error: 'Unknown block.' };
  const url = d.url ? normalizeUrl(d.url) : null;
  if (def.url === true && !url) return { error: 'Add a link that starts with https://' };
  // An optional link that's there must be a real one.
  if (def.url === 'optional' && d.url?.trim() && !url) return { error: 'Add a link that starts with https://, or leave it empty.' };
  if (def.titleError && !d.title.trim()) return { error: def.titleError };
  const fields: BlockFields = { title: d.title, subtitle: d.subtitle ?? '', media_id: d.media_id ?? null, media2_id: d.media2_id ?? null };
  const data = cleanBlockData(d.kind, d.data);
  if (d.kind === 'social' && !url && !data.email) return { error: 'Add a profile link or an email.' };
  // Selling switched on, but the price didn't pass: say so rather than "add a link".
  if (d.kind === 'product' && d.data?.sell && !data.sell) return { error: 'Check the price buyers pay: the note under it says what’s wrong.' };
  if (d.kind === 'product' && !url && !data.sell) return { error: 'Add your buy link, or turn on Sell on this page.' };
  // A half-written question is pointed out rather than dropped without a word.
  if (d.kind === 'form') {
    const p = fieldsProblem(d.data?.fields) ?? gateProblem(d.data);
    if (p) return { error: p };
  }
  // So is a slide's link that isn't one.
  if (d.kind === 'banner') {
    const p = slidesProblem(d.data);
    if (p) return { error: p };
  }
  const problem = def.check?.(fields, data);
  if (problem) return { error: problem };
  let row: BlockRow = {
    kind: d.kind,
    title: d.title.trim().slice(0, 120),
    subtitle: fields.subtitle.trim().slice(0, 300),
    url: def.url ? url : null,
    price: (d.price ?? '').trim().slice(0, 40),
    media_id: fields.media_id,
    media2_id: null,
    data,
    layout: cleanBlockLayout(d.layout),
    // Social icons keep the logo colour; an FAQ keeps its alignment; other non-stylable kinds only move.
    style: isStylable(d.kind) || d.kind === 'social' ? cleanBlockStyle(d.style) : isAlignable(d.kind) ? alignAndMotion(d.style) : motionOnly(d.style),
  };
  if (def.finish) row = def.finish(row, fields, data);
  return { row: { ...row, ...(d.visible !== undefined ? { visible: d.visible } : {}) } };
}

/**
 * A short SoundCloud share link (on.soundcloud.com/…) saves as the page it
 * stands for, so it plays as a player. Looked up by the server (a browser
 * can't follow the redirect); left as typed when that isn't possible.
 */
const resolved = new Map<string, string | null>();
async function withFullUrl(d: BlockDraft): Promise<BlockDraft> {
  const url = typeof d.url === 'string' ? d.url.trim() : '';
  if (typeof window === 'undefined' || !isShortSoundcloud(url)) return d;
  if (!resolved.has(url)) {
    try {
      const res = await fetch(`/api/link/resolve?url=${encodeURIComponent(url)}`);
      const body = res.ok ? ((await res.json()) as { url?: string | null }) : null;
      resolved.set(url, body?.url ?? null);
    } catch {
      return d;
    }
  }
  const full = resolved.get(url);
  return full ? { ...d, url: full } : d;
}

export async function addBlock(sb: SupabaseClient, workspaceId: string, pageId: string, position: number, d: BlockDraft): Promise<LinkBlock> {
  d = await withFullUrl(d);
  const c = cleanBlock(d);
  if ('error' in c) throw new Error(c.error);
  const { data, error } = await sb
    .from('link_blocks')
    .insert({ ...c.row, page_id: pageId, workspace_id: workspaceId, position })
    .select(BLOCK_COLUMNS)
    .single();
  if (error) throw new Error(linkWriteError(error.message));
  return data as LinkBlock;
}

export async function updateBlock(sb: SupabaseClient, workspaceId: string, id: string, d: BlockDraft): Promise<LinkBlock> {
  d = await withFullUrl(d);
  const c = cleanBlock(d);
  if ('error' in c) throw new Error(c.error);
  const { data, error } = await sb.from('link_blocks').update(c.row).eq('id', id).eq('workspace_id', workspaceId).select(BLOCK_COLUMNS).single();
  if (error) throw new Error(linkWriteError(error.message));
  return data as LinkBlock;
}

export async function setBlockVisible(sb: SupabaseClient, workspaceId: string, id: string, visible: boolean): Promise<void> {
  const { error } = await sb.from('link_blocks').update({ visible }).eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t update that button.');
}

/**
 * Remove a block from the draft. Only marked (p186): the live page may still
 * show it until the next publish, which purges it; discarding brings it back.
 */
export async function deleteBlock(sb: SupabaseClient, workspaceId: string, id: string): Promise<void> {
  const { error } = await sb.from('link_blocks').update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t delete that button.');
}

/** Bring back a block deleted from the draft (undo). */
export async function restoreBlock(sb: SupabaseClient, workspaceId: string, id: string): Promise<LinkBlock> {
  const { data, error } = await sb.from('link_blocks').update({ deleted_at: null }).eq('id', id).eq('workspace_id', workspaceId).select(BLOCK_COLUMNS).single();
  if (error) throw new Error('Couldn’t bring that back.');
  return data as LinkBlock;
}

/* --------------------------------------------------------- releases --- */

export interface ReleaseInfo {
  version: number;
  created_at: string;
}

/** What visitors see now: the latest release, validated (null before the first). */
export async function liveRelease(sb: SupabaseClient, pageId: string): Promise<DocContent | null> {
  const { data } = await sb.from('link_page_releases').select('version,doc').eq('page_id', pageId).order('version', { ascending: false }).limit(1).maybeSingle();
  const rel = data as { version: number; doc: unknown } | null;
  return rel ? readDoc(rel.doc, pageId, rel.version) : null;
}

/** Recent versions, newest first. */
export async function listReleases(sb: SupabaseClient, pageId: string, limit = 20): Promise<ReleaseInfo[]> {
  const { data } = await sb.from('link_page_releases').select('version,created_at').eq('page_id', pageId).order('version', { ascending: false }).limit(limit);
  return (data ?? []) as ReleaseInfo[];
}

/** Publish the draft, put the draft back to live, or bring back an older version (see /api/link/release). */
export async function releaseAction(pageId: string, action: 'publish' | 'discard' | 'restore', version?: number): Promise<number> {
  const r = await fetch('/api/link/release', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pageId, action, version }),
  });
  const out = (await r.json().catch(() => ({}))) as { version?: number; error?: string };
  if (!r.ok || typeof out.version !== 'number') throw new Error(out.error ?? 'Couldn’t update the page. Try again.');
  return out.version;
}

/** Save a new order: position = index. */
export async function saveOrder(sb: SupabaseClient, workspaceId: string, ids: string[]): Promise<void> {
  const results = await Promise.all(
    ids.map((id, i) => sb.from('link_blocks').update({ position: i }).eq('id', id).eq('workspace_id', workspaceId)),
  );
  if (results.some((r) => r.error)) throw new Error('Couldn’t save the new order.');
}

/** Move one item up or down in a list (pure). */
export function moved<T>(list: T[], index: number, dir: -1 | 1): T[] {
  const j = index + dir;
  if (j < 0 || j >= list.length) return list;
  const out = list.slice();
  [out[index], out[j]] = [out[j], out[index]];
  return out;
}

export interface PageStats {
  views: number;
  clicks: number;
  perBlock: Record<string, number>;
  days: { day: string; views: number; clicks: number }[];
}

export async function pageStats(sb: SupabaseClient, pageId: string, days: number): Promise<PageStats> {
  const { data, error } = await sb.rpc('link_page_stats', { p_page_id: pageId, p_days: days });
  const out: PageStats = { views: 0, clicks: 0, perBlock: {}, days: [] };
  if (error || !Array.isArray(data)) return out;
  for (const r of data as { views: number | null; clicks: number | null; block_id: string | null; block_clicks: number | null; day: string | null; day_views: number | null; day_clicks: number | null }[]) {
    if (r.views !== null) {
      out.views = Number(r.views);
      out.clicks = Number(r.clicks ?? 0);
    } else if (r.block_id) out.perBlock[r.block_id] = Number(r.block_clicks ?? 0);
    else if (r.day) out.days.push({ day: r.day, views: Number(r.day_views ?? 0), clicks: Number(r.day_clicks ?? 0) });
  }
  out.days.sort((a, b) => a.day.localeCompare(b.day));
  return out;
}

/**
 * Every page's views and clicks over the last `days`, keyed by page id, in
 * one call (link_pages_overview, p225). Before that function exists it falls
 * back to one link_page_stats call per page.
 */
export async function pagesOverview(sb: SupabaseClient, workspaceId: string, pageIds: string[], days: number): Promise<Record<string, { views: number; clicks: number }>> {
  const out: Record<string, { views: number; clicks: number }> = {};
  const { data, error } = await sb.rpc('link_pages_overview', { p_workspace_id: workspaceId, p_days: days });
  if (!error && Array.isArray(data)) {
    for (const r of data as { page_id: string; views: number | null; clicks: number | null }[]) {
      out[r.page_id] = { views: Number(r.views ?? 0), clicks: Number(r.clicks ?? 0) };
    }
    return out;
  }
  const each = await Promise.all(pageIds.map((id) => pageStats(sb, id, days).catch(() => null)));
  pageIds.forEach((id, i) => {
    const s = each[i];
    if (s) out[id] = { views: s.views, clicks: s.clicks };
  });
  return out;
}
