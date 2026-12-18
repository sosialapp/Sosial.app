import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeUrl } from './linkUrls';

/**
 * The link shortener (p243): <site>/s/<code> sends visitors on to a long
 * link. The database makes the code (7 random letters and digits) and counts
 * the clicks; members make, list and delete their workspace's links.
 */

export const SHORT_CODE_RE = /^[A-Za-z0-9]{7}$/;
export const SHORT_TARGET_MAX = 2048;
/** Mirrors the cap in short_link_check (p243). */
export const SHORT_LINKS_MAX = 500;

export interface ShortLink {
  id: string;
  code: string;
  target: string;
  clicks: number;
  source_counts?: Record<string, number> | null;
  created_at: string;
  last_clicked_at: string | null;
}

const COLUMNS = 'id,code,target,clicks,source_counts,created_at,last_clicked_at';

/** The short address for a code, on this site. */
export const shortUrl = (code: string, site: string) => `${site.replace(/\/$/, '')}/s/${code}`;

/**
 * The long link to shorten, ready to save, or why it can't be. `site` is
 * this instance's public origin: a link to its own /s/ page would loop.
 */
export function cleanTarget(raw: string, site?: string): { url: string } | { error: string } {
  const s = raw.trim();
  if (!s) return { error: 'Paste the link to shorten.' };
  const url = normalizeUrl(s);
  if (!url) return { error: 'That doesn’t look like a web address. Try one like example.com/page.' };
  if (url.length > SHORT_TARGET_MAX) return { error: 'That link is too long to shorten (2,048 characters at most).' };
  if (site && isOwnShortLink(url, site)) return { error: 'That’s already a short link.' };
  return { url };
}

function isOwnShortLink(url: string, site: string): boolean {
  try {
    const u = new URL(url);
    const host = new URL(site).hostname.replace(/^www\./i, '').toLowerCase();
    return u.hostname.replace(/^www\./i, '').toLowerCase() === host && u.pathname.startsWith('/s/');
  } catch {
    return false;
  }
}

/** The workspace's short links, newest first. */
export async function listShortLinks(sb: SupabaseClient, workspaceId: string): Promise<ShortLink[]> {
  const { data, error } = await sb.from('short_links').select(COLUMNS).eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(SHORT_LINKS_MAX);
  if (error) throw new Error('Couldn’t load your short links.');
  return (data ?? []) as ShortLink[];
}

/** Shorten a link: the database picks the code. */
export async function createShortLink(sb: SupabaseClient, workspaceId: string, raw: string, site?: string): Promise<ShortLink> {
  const t = cleanTarget(raw, site);
  if ('error' in t) throw new Error(t.error);
  const { data, error } = await sb.from('short_links').insert({ workspace_id: workspaceId, target: t.url }).select(COLUMNS).single();
  if (error) {
    if (/short_link_limit/.test(error.message)) throw new Error(`A workspace keeps up to ${SHORT_LINKS_MAX} short links. Delete one to make another.`);
    if (/short_link_loop/.test(error.message)) throw new Error('That’s already a short link.');
    throw new Error('Couldn’t shorten that link. Try again.');
  }
  return data as ShortLink;
}

export async function deleteShortLink(sb: SupabaseClient, workspaceId: string, id: string): Promise<void> {
  const { error } = await sb.from('short_links').delete().eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t delete that short link.');
}
