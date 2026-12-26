import 'server-only';
import { resolveShortLink } from './linkResolve';
import { isShortSoundcloud } from './linkUrls';
import { getEntitlement } from '@/lib/billing/entitlement';
import { bannerSlides, blockTab } from '@/lib/linkBlocks';
import { createHash } from 'node:crypto';
import { deviceOf, type Device } from '@/lib/linkAnalytics';
import { countryFromHeader } from '@/lib/signinCountry';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { resolveLook, type LinkBlock, type LinkLatestPost, type LinkPage } from '@/lib/linkPage';
import { readDoc, type DocContent } from '@/lib/linkPageDoc';
import { cleanProfile, isBigHeader } from '@/lib/linkProfile';
import { verifiedAccounts, type Identity } from '@/lib/linkVerify';
import { publicSell } from '@/lib/linkSelling';
import { fieldMediaIds } from '@/lib/linkForms';

/**
 * Server side of link pages (p184). Reads with the service role, so every
 * query filters to published pages or to one page id it was given.
 */

const PAGE_COLUMNS = 'id,workspace_id,created_by,handle,title,bio,avatar_media_id,theme,appearance,published,show_branding,show_latest_posts,layout,profile,form_code';
const BLOCK_COLUMNS = 'id,page_id,position,kind,title,subtitle,url,price,media_id,media2_id,data,visible,layout,style';

export interface PublicPage {
  page: LinkPage & { workspace_id: string; created_by: string | null };
  blocks: LinkBlock[];
  images: Record<string, string>;
  /** Intrinsic sizes for photo-block media (so the page reserves their space). */
  dims: Record<string, { width: number; height: number }>;
  latest: LinkLatestPost[];
  /** Checked accounts the page shows the verified-owner badge for (lib/linkVerify); empty = no badge. */
  verified: Identity[];
}

/**
 * The verified-owner badge: only when the page turned it on, and only for
 * accounts link_page_identities() (p193) vouches for that match the page.
 */
async function verifiedFor(admin: SupabaseClient, page: { id: string; handle: string; profile?: unknown }, blocks: LinkBlock[]): Promise<Identity[]> {
  if (!cleanProfile(page.profile).badge) return [];
  const { data, error } = await admin.rpc('link_page_identities', { p_page_id: page.id });
  if (error || !Array.isArray(data)) return [];
  return verifiedAccounts(page.handle, blocks, data as Identity[]);
}

/** A member who can sign this workspace's media (the media function wants an acting user). */
async function actingUser(admin: SupabaseClient, workspaceId: string, preferred: string | null): Promise<string | null> {
  if (preferred) return preferred;
  const { data } = await admin
    .from('workspace_members')
    .select('user_id')
    .eq('workspace_id', workspaceId)
    .eq('role', 'owner')
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();
  return (data as { user_id: string } | null)?.user_id ?? null;
}

/**
 * Signed URLs for media ids, valid for 2 days: the thumbnail when there is one
 * ('thumb'), the original ('full'), or only a stored thumbnail ('poster', a
 * video's still frame; videos without one are left out, never the clip itself).
 */
export async function signMediaForPage(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string | null,
  mediaIds: string[],
  size: 'thumb' | 'full' | 'poster' = 'thumb',
): Promise<Record<string, string>> {
  const ids = [...new Set(mediaIds.filter(Boolean))];
  if (!ids.length) return {};
  const { data } = await admin
    .from('media_assets')
    .select('id,thumb_path,storage_path,storage_backend')
    .eq('workspace_id', workspaceId)
    .in('id', ids);
  const rows = ((data ?? []) as { id: string; thumb_path: string | null; storage_path: string; storage_backend: string | null }[])
    .filter((r) => (r.storage_backend ?? 'r2') === 'r2' && (size !== 'poster' || r.thumb_path));
  if (!rows.length) return {};
  const uid = await actingUser(admin, workspaceId, userId);
  if (!uid) return {};
  const paths = rows.map((r) => (size === 'full' ? r.storage_path : r.thumb_path || r.storage_path));
  const { data: signed, error } = await admin.functions.invoke('media', {
    body: { action: 'sign', items: paths.map((path) => ({ path, bucket: 'post-media' })), expiresIn: 2 * 24 * 3600, userId: uid },
  });
  const urls = (signed as { urls?: string[] } | null)?.urls;
  if (error || !urls) return {};
  const out: Record<string, string> = {};
  rows.forEach((r, i) => {
    if (urls[i]) out[r.id] = urls[i];
  });
  return out;
}

/** The workspace's most recent published posts that have a public link. */
export async function latestPosts(sb: SupabaseClient, workspaceId: string, limit = 5): Promise<LinkLatestPost[]> {
  const { data } = await sb
    .from('post_targets')
    .select('id,provider,caption,remote_url,sent_at,posts!inner(workspace_id,body)')
    .eq('posts.workspace_id', workspaceId)
    .eq('status', 'sent')
    .not('remote_url', 'is', null)
    .order('sent_at', { ascending: false })
    .limit(limit * 3);
  const seen = new Set<string>();
  const out: LinkLatestPost[] = [];
  for (const r of (data ?? []) as unknown as { id: string; provider: string; caption: string | null; remote_url: string; posts: { body: string } | { body: string }[] }[]) {
    const post = Array.isArray(r.posts) ? r.posts[0] : r.posts;
    const text = (r.caption?.trim() || post?.body || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!text || seen.has(text) || !/^https:\/\//.test(r.remote_url)) continue;
    seen.add(text);
    out.push({ id: r.id, provider: r.provider, text, url: r.remote_url });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The live content of a page: its latest release (p186), validated. Falls back
 * to the draft rows only when there is no readable release (a page created by
 * an app version from before releases, during a deploy), so a visitor never
 * gets a broken page.
 */
export async function liveContent(admin: SupabaseClient, pageId: string): Promise<DocContent | null> {
  const { data } = await admin
    .from('link_page_releases')
    .select('version,doc')
    .eq('page_id', pageId)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle();
  const rel = data as { version: number; doc: unknown } | null;
  return rel ? readDoc(rel.doc, pageId, rel.version) : null;
}

/** Everything the public page needs, or null when there's no published page. */
/** The handle of the published form page shared as /f/<code> (p242), or null. */
export async function formHandleByCode(code: string): Promise<string | null> {
  const { data } = await supabaseAdmin().from('link_pages').select('handle,profile').eq('form_code', code).eq('published', true).maybeSingle();
  const row = data as { handle: string; profile: unknown } | null;
  return row && cleanProfile(row.profile).kind === 'form' ? row.handle : null;
}

/** The cache tag for one public page's data (app/u/[handle]); publishing revalidates it. */
export const linkPageTag = (handle: string) => `link-page:${handle.toLowerCase()}`;

export async function loadPublicPage(handle: string): Promise<PublicPage | null> {
  const admin = supabaseAdmin();
  let { data, error } = await admin.from('link_pages').select(PAGE_COLUMNS).eq('handle', handle.toLowerCase()).eq('published', true).maybeSingle();
  // Before p242 is applied there's no form_code column: read the page without it.
  if (error && /form_code/.test(error.message)) {
    ({ data, error } = await admin.from('link_pages').select(PAGE_COLUMNS.replace(',form_code', '')).eq('handle', handle.toLowerCase()).eq('published', true).maybeSingle());
  }
  if (!data) return null;
  const row = data as PublicPage['page'];
  // Content and look come from the release; handle, workspace and the
  // branding footer (a plan entitlement) from the live row.
  const live = await liveContent(admin, row.id);
  let blocks: LinkBlock[];
  let page: PublicPage['page'];
  if (live) {
    page = { ...row, ...live.page };
    blocks = live.blocks.filter((x) => x.visible);
  } else {
    page = row;
    const { data: b } = await admin.from('link_blocks').select(BLOCK_COLUMNS).eq('page_id', row.id).eq('visible', true).is('deleted_at', null).order('position');
    blocks = (b ?? []) as LinkBlock[];
  }
  // Short SoundCloud share links (saved before they were swapped on save, or
  // by an older app) become the page they stand for here, so they still play.
  blocks = await Promise.all(blocks.map(async (x) => {
    if (x.kind !== 'embed' || !isShortSoundcloud(x.url)) return x;
    const full = await resolveShortLink(x.url!);
    return full ? { ...x, url: full } : x;
  }));
  // A digital product's delivery link is for buyers only (api/sell/order), never the page.
  blocks = blocks.map((x) => (x.kind === 'product' && x.data?.sell ? { ...x, data: { ...x.data, sell: publicSell(x.data.sell) } } : x));
  // Free sells single products, shown with the links; collections and the
  // Shop page are paid, so on Free (or a plan that lapsed) those stay hidden.
  const ent = await getEntitlement(row.workspace_id).catch(() => null);
  if (ent && ent.plan === 'free') {
    blocks = blocks.filter((b) => b.kind === 'product' || blockTab(b) !== 'shop');
    if (page.layout && typeof page.layout === 'object') page = { ...page, layout: { ...page.layout, tabs: undefined } };
  }
  const look = resolveLook(page.theme, page.appearance);
  const bgId = look.bgImageId ?? look.bgVideoId;
  const deskId = look.bgDesktop?.kind === 'image' ? look.bgDesktop.media_id ?? null : null;
  // The cover (lib/linkProfile) is wide, so it's signed full size too; a clip's still frame as poster:<id>.
  const prof = cleanProfile(page.profile);
  // A hero, poster or blob header shows no cover and the picture large (signed full size, as avatar:<id>).
  const big = isBigHeader(prof.header);
  const cover = big ? null : prof.cover ?? null;
  const coverId = cover?.media_id ?? null;
  const bigAvatarId = big ? page.avatar_media_id ?? null : null;
  // The share preview's picture (p229), full size, as og:<id> for the page's metadata.
  const shareId = prof.share?.media_id ?? null;
  // Video blocks: the clip full size (clip:<id>) and its still frame.
  // Form questions can show a picture or a clip of their own (signed like photo and video blocks).
  const qMedia = blocks.filter((x) => x.kind === 'form').map((x) => fieldMediaIds(x.data?.fields));
  const qImageIds = qMedia.flatMap((m) => m.images);
  const videoIds = [...blocks.filter((x) => x.kind === 'video' && x.media_id).map((x) => x.media_id!), ...qMedia.flatMap((m) => m.videos)];
  const clipIds = [look.bgVideoId ?? '', cover?.kind === 'video' ? cover.media_id : '', ...videoIds].filter(Boolean);
  // Flip cards, banners, photos and form covers fill the page's width, so their pictures are signed full size too.
  const flips = blocks.filter((x) => x.kind === 'flip' || x.kind === 'banner' || x.kind === 'image' || x.kind === 'form');
  const fullIds = [...flips.flatMap((x) => [x.media_id ?? '', x.media2_id ?? '']), ...qImageIds, ...blocks.flatMap((x) => bannerSlides(x).map((sl) => sl.media_id))];
  const iconIds = blocks.flatMap((x) => [
    ...(x.style?.icon?.kind === 'image' && x.style.icon.media_id ? [x.style.icon.media_id] : []),
    ...(x.kind === 'social' && x.data?.icon === 'custom' && x.data?.icon_media_id ? [x.data.icon_media_id] : []),
  ]);
  // A collection's product photos (thumbnails: they're small tiles).
  const shopIds = blocks.flatMap((x) => (x.kind === 'collection' ? (x.data?.items ?? []).map((it) => it.media_id ?? '') : []));
  const thumbIds = [page.avatar_media_id ?? '', ...blocks.filter((x) => x.kind !== 'flip' && x.kind !== 'banner' && x.kind !== 'video' && x.kind !== 'image' && x.kind !== 'form').map((x) => x.media_id ?? ''), ...iconIds, ...shopIds];
  // Photos and form banners keep their own shape, so their sizes come along.
  const photoIds = [...blocks.filter((x) => (x.kind === 'image' || x.kind === 'form') && x.media_id).map((x) => x.media_id!), ...qImageIds];
  const [images, fullImages, posters, latest, verified, photoRows] = await Promise.all([
    signMediaForPage(admin, page.workspace_id, page.created_by, thumbIds),
    bgId || deskId || coverId || bigAvatarId || shareId || fullIds.some(Boolean) || videoIds.length
      ? signMediaForPage(admin, page.workspace_id, page.created_by, [bgId ?? '', deskId ?? '', coverId ?? '', bigAvatarId ?? '', shareId ?? '', ...fullIds, ...videoIds], 'full')
      : Promise.resolve({} as Record<string, string>),
    clipIds.length ? signMediaForPage(admin, page.workspace_id, page.created_by, clipIds, 'poster') : Promise.resolve({} as Record<string, string>),
    page.show_latest_posts ? latestPosts(admin, page.workspace_id) : Promise.resolve([]),
    verifiedFor(admin, page, blocks).catch(() => []),
    photoIds.length
      ? admin.from('media_assets').select('id,width,height').eq('workspace_id', page.workspace_id).in('id', photoIds)
      : Promise.resolve({ data: [] as { id: string; width: number | null; height: number | null }[] }),
  ]);
  const dims: Record<string, { width: number; height: number }> = {};
  for (const row of photoRows.data ?? []) {
    if (row.width && row.height) dims[row.id] = { width: row.width, height: row.height };
  }
  // The background picture or clip is signed full size, under its own key (bg:<id>); a clip's still frame as poster:<id>.
  for (const [id, url] of Object.entries(fullImages)) {
    if (id === bgId) images[`bg:${id}`] = url;
    if (id === deskId) images[`bgd:${id}`] = url;
    if (id === coverId) images[`cover:${id}`] = url;
    if (id === bigAvatarId) images[`avatar:${id}`] = url;
    if (id === shareId) images[`og:${id}`] = url;
    if (fullIds.includes(id)) images[id] = url;
    if (videoIds.includes(id)) images[`clip:${id}`] = url;
  }
  for (const [id, url] of Object.entries(posters)) images[`poster:${id}`] = url;
  return { page, blocks, images, dims, latest, verified };
}

/** Bots and link previewers shouldn't count as views or clicks. */
export function isBot(userAgent: string | null): boolean {
  if (!userAgent) return true;
  return /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|embedly|curl|wget|python|headless/i.test(userAgent);
}

/** The referring site's host, for stats ("instagram.com"). */
export function refHost(referrer: string | null): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).hostname.replace(/^www\./, '').slice(0, 120);
  } catch {
    return null;
  }
}

/**
 * Who a visit is, without cookies or keeping the IP (p196): a hash of a
 * secret salt, today's UTC date, the IP and the browser, cut to 16 hex. It
 * changes every day, so it counts unique visitors per day and can't follow
 * anyone across days. The salt is LINK_STATS_SALT, else derived from the
 * service key (stable, never public).
 */
export function visitorId(ip: string | null, userAgent: string | null, now = new Date()): string | null {
  if (!ip) return null;
  const salt = process.env.LINK_STATS_SALT || createHash('sha256').update(`link-stats:${process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''}`).digest('hex');
  return createHash('sha256').update(`${salt}|${now.toISOString().slice(0, 10)}|${ip}|${userAgent ?? ''}`).digest('hex').slice(0, 16);
}

/** The visitor's IP as Cloudflare or the proxy passed it (used only for visitorId, never stored). */
export function clientIp(headers: Headers): string | null {
  const ip = headers.get('cf-connecting-ip') || headers.get('x-real-ip') || (headers.get('x-forwarded-for') ?? '').split(',')[0];
  return ip?.trim() || null;
}

/** What a request says about the visit: hashed visitor, device and country (p196). */
export function visitOf(headers: Headers): { visitor: string | null; device: Device | null; country: string | null } {
  const ua = headers.get('user-agent');
  return { visitor: visitorId(clientIp(headers), ua), device: deviceOf(ua), country: countryFromHeader(headers.get('cf-ipcountry')) };
}

export async function recordEvent(
  admin: SupabaseClient,
  ev: {
    page_id: string;
    workspace_id: string;
    kind: 'view' | 'click';
    block_id?: string | null;
    referrer?: string | null;
    /** Which link of a dropdown or product of a collection. */
    item?: number | null;
    visitor?: string | null;
    device?: Device | null;
    country?: string | null;
  },
): Promise<void> {
  const row = {
    page_id: ev.page_id,
    workspace_id: ev.workspace_id,
    kind: ev.kind,
    block_id: ev.block_id ?? null,
    referrer: ev.referrer ?? null,
    ...(ev.item !== undefined && ev.item !== null && Number.isInteger(ev.item) && ev.item >= 0 && ev.item <= 99 ? { item: ev.item } : {}),
    ...(ev.visitor ? { visitor: ev.visitor } : {}),
    ...(ev.device ? { device: ev.device } : {}),
    ...(ev.country ? { country: ev.country } : {}),
  };
  let { error } = await admin.from('link_events').insert(row);
  // Before p196 is applied the new columns don't exist yet: keep the event, without them.
  if (error && (error.code === 'PGRST204' || /column/i.test(error.message)) && ('visitor' in row || 'device' in row || 'country' in row || 'item' in row)) {
    ({ error } = await admin.from('link_events').insert({ page_id: row.page_id, workspace_id: row.workspace_id, kind: row.kind, block_id: row.block_id, referrer: row.referrer }));
  }
  // A block deleted since the page was published (or rolled back) is gone
  // from link_blocks: keep the click, without the block.
  if (error && error.code === '23503' && row.block_id) await admin.from('link_events').insert({ ...row, block_id: null });
}
