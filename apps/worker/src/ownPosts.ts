/**
 * Analytics for posts made directly on the platform (p120 channel_posts).
 *
 * post_stats only covers what Sosial published. This lists each connected
 * account's own recent posts, Sosial's or not, with the same audience-only
 * numbers as stats.ts (our own replies and, where the API says so, our own
 * likes/reposts come off), and upserts the latest snapshot per post. A post
 * Sosial published is matched on its saved remote_id and keeps post_target_id,
 * so analytics counts it once (through post_stats) and only adds the rest.
 *
 * Runs with every full analytics tick (analytics_interval_minutes, p123).
 * Most providers return the numbers with the list, one call for all posts;
 * Threads and Pinterest pay a call per post, so posts not due by age
 * (cadence.ts) keep their last numbers. Never throws: a provider that
 * refuses just leaves the previous rows in place.
 *
 * X, LinkedIn Pages, Google Business, VK, WordPress, Ghost, Dev.to, Hashnode
 * and Discord read through ownPostsMore.ts (p248). X only with the X inbox
 * switch on, because reading an account's own timeline is billed per read.
 *
 * The same rows feed the Posts view (latest 50 per channel, delete on the
 * network). A refresh from that view runs as a sync_channel_posts job.
 */
import { rest } from './db';
import { pinContentApi, pinContentToken } from './pinterest';
import { info, warn } from './logger';
import type { ChannelRow, TokenRow } from './avatars';
import { statsDue } from './cadence';
import { MORE_READERS } from './ownPostsMore';
import { mastodonText } from './adapters/mastodon';
import { igLoginToken } from './remoteDelete';
import { budgetSpent, inBackoff } from './usage';
import { uploadsPlaylist } from './adapters/youtube';
import { businessScopesOf, listBusinessVideosPaged } from './tiktokBusiness';
import {
  DIRECT_REPLY_COUNTS,
  FB_GRAPH,
  IG_GRAPH,
  THREADS_API,
  YT_API,
  accessToken,
  blueskySession,
  bskyApi,
  getChannel,
  jget,
  num,
  statsFor,
  writeStats,
} from './stats';

/** How many recent posts one run reads per account. */
const LIMIT = 50;
/** Providers that pay one extra call per post for numbers only read numbers
 *  for this many; the rest of the 50 are listed with their last numbers. */
const PER_POST_LIMIT = 20;
/** Pinterest trial apps get ~1,000 calls a day; keep its share small. */
const PIN_LIMIT = 10;

export interface OwnPost {
  externalId: string;
  /** Other ids the same post goes by (a Facebook video post's video id). */
  aliases?: string[];
  url: string | null;
  body: string | null;
  thumbnail: string | null;
  mediaKind: string | null;
  postedAt: string | null;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  views: number | null;
  note?: string | null;
  /** Numbers carried over from the last read (not due yet): keep its time. */
  fetchedAt?: string | null;
}

/** The last snapshot of a post, for providers that pay a call per post. */
interface PrevRow {
  external_id: string;
  posted_at: string | null;
  fetched_at: string | null;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  views: number | null;
  note: string | null;
}

type Reader = (c: ChannelRow, t: TokenRow, prev: Map<string, PrevRow>) => Promise<OwnPost[]>;

async function prevRows(channelId: string): Promise<Map<string, PrevRow>> {
  const rows = await rest<PrevRow[]>(
    `/rest/v1/channel_posts?channel_id=eq.${encodeURIComponent(channelId)}` +
      `&select=external_id,posted_at,fetched_at,likes,comments,shares,saves,clicks,views,note&order=posted_at.desc.nullslast&limit=200`,
  ).catch(() => [] as PrevRow[]);
  return new Map((rows ?? []).map((r) => [String(r.external_id), r]));
}

/**
 * Per-post numbers that are not due yet (cadence.ts) come from the last
 * snapshot instead of another platform call; null means "read it now".
 */
function carried(prev: Map<string, PrevRow>, id: string, postedAt: string | null): Pick<OwnPost, 'likes' | 'comments' | 'shares' | 'saves' | 'clicks' | 'views' | 'note' | 'fetchedAt'> | null {
  const old = prev.get(id);
  if (!old) return null;
  if (statsDue(postedAt ?? old.posted_at, old.fetched_at) && !budgetSpent()) return null;
  return {
    likes: old.likes,
    comments: old.comments,
    shares: old.shares,
    saves: old.saves,
    clicks: old.clicks,
    views: old.views,
    note: old.note,
    fetchedAt: old.fetched_at,
  };
}

/** Over the per-post call cap: keep the last numbers, or zeros for a post
 *  never read before (filled in on a later run). The old fetched time is kept,
 *  so the row still reads as not fresh. */
function lastKnown(prev: Map<string, PrevRow>, id: string): Pick<OwnPost, 'likes' | 'comments' | 'shares' | 'saves' | 'clicks' | 'views' | 'note' | 'fetchedAt'> {
  const old = prev.get(id);
  if (old) {
    return {
      likes: old.likes, comments: old.comments, shares: old.shares, saves: old.saves,
      clicks: old.clicks, views: old.views, note: old.note, fetchedAt: old.fetched_at,
    };
  }
  return { likes: 0, comments: 0, shares: 0, saves: 0, clicks: 0, views: null, note: 'Numbers come with the next refresh.', fetchedAt: new Date(0).toISOString() };
}

/** The post's whole text, line breaks kept (the cards fold it with Read
 *  more). The cap only guards against a runaway field. */
const text = (v: unknown, max = 10_000): string | null => {
  const s =
    typeof v === 'string'
      ? v.replace(/\r\n?/g, '\n').replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      : '';
  return s ? s.slice(0, max) : null;
};
const iso = (v: unknown): string | null => {
  if (typeof v === 'number') return new Date(v * 1000).toISOString();
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const kind = (v: unknown): string | null => {
  const s = String(v ?? '').toLowerCase();
  if (!s) return null;
  if (s.includes('video') || s.includes('reel')) return 'video';
  if (s.includes('carousel') || s.includes('album')) return 'carousel';
  if (s.includes('image') || s.includes('photo')) return 'image';
  return 'text';
};

/* ------------------------------ per provider ------------------------------ */

async function facebookPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const tok = encodeURIComponent(await accessToken(c, t));
  const fields = [
    'id',
    'message',
    'permalink_url',
    'created_time',
    'full_picture',
    'shares',
    // viewer_reaction is the Page's own reaction (we read with its token).
    'reactions.summary(total_count,viewer_reaction).limit(0)',
    // filter=stream counts replies too, matching the comment sync.
    'comments.filter(stream).summary(total_count).limit(0)',
    'attachments{media_type,target{id}}',
  ].join(',');
  const j = await jget(
    `${FB_GRAPH}/${encodeURIComponent(c.external_id)}/posts?fields=${encodeURIComponent(fields)}&limit=${LIMIT}&access_token=${tok}`,
  );
  if (j?.error) throw new Error(j.error.message ?? 'facebook posts read failed');
  return (Array.isArray(j?.data) ? j.data : []).map((p: any): OwnPost => {
    const att = p?.attachments?.data?.[0];
    const mine = String(p?.reactions?.summary?.viewer_reaction ?? 'NONE').toUpperCase() !== 'NONE' ? 1 : 0;
    // Sosial saves a video post under the video's id; the attachment target
    // is that id, so the match still finds it.
    const targetId = att?.target?.id ? String(att.target.id) : null;
    return {
      externalId: String(p.id),
      aliases: targetId ? [targetId] : [],
      url: p?.permalink_url ?? null,
      body: text(p?.message),
      thumbnail: p?.full_picture ?? null,
      mediaKind: kind(att?.media_type) ?? (p?.full_picture ? 'image' : 'text'),
      postedAt: iso(p?.created_time),
      likes: Math.max(0, num(p?.reactions?.summary?.total_count) - mine),
      comments: num(p?.comments?.summary?.total_count),
      shares: num(p?.shares?.count),
      saves: 0,
      clicks: 0,
      views: null,
    };
  });
}

/** Tell the Posts view (web, mobile, MCP) up front when this account's
 *  posts can only be deleted in the network's app. Written only on change. */
async function noteDeleteInApp(c: ChannelRow, inApp: boolean): Promise<void> {
  if (!!c.metadata?.deleteInApp === inApp) return;
  // Fresh copy: other jobs (mentions, inbox) write this column too.
  const cur = await rest<{ metadata: Record<string, unknown> | null }[]>(
    `/rest/v1/connected_channels?id=eq.${encodeURIComponent(c.id)}&select=metadata`,
  ).catch(() => null);
  if (!cur?.[0]) return;
  const next: Record<string, unknown> = { ...(cur[0].metadata ?? {}) };
  if (inApp) next.deleteInApp = true;
  else delete next.deleteInApp;
  await rest(`/rest/v1/connected_channels?id=eq.${encodeURIComponent(c.id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ metadata: next }),
  }).catch((e: any) => warn(`own posts ${c.provider}/${c.external_id}: could not note deleteInApp (${String(e?.message ?? e).slice(0, 120)})`));
  c.metadata = next;
}

async function instagramPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const raw = await accessToken(c, t);
  await noteDeleteInApp(c, igLoginToken(raw));
  const tok = encodeURIComponent(raw);
  const fields = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count';
  const j = await jget(`${IG_GRAPH}/me/media?fields=${fields}&limit=${LIMIT}&access_token=${tok}`);
  if (j?.error) throw new Error(j.error.message ?? 'instagram media read failed');
  return (Array.isArray(j?.data) ? j.data : []).map((m: any): OwnPost => ({
    externalId: String(m.id),
    url: m?.permalink ?? null,
    body: text(m?.caption),
    thumbnail: m?.thumbnail_url ?? m?.media_url ?? null,
    mediaKind: kind(m?.media_type),
    postedAt: iso(m?.timestamp),
    // Saves and shares need the insights permission we deliberately skip.
    likes: num(m?.like_count),
    comments: num(m?.comments_count),
    shares: 0,
    saves: 0,
    clicks: 0,
    views: null,
  }));
}

async function threadsPosts(c: ChannelRow, t: TokenRow, prev: Map<string, PrevRow>): Promise<OwnPost[]> {
  const tok = await accessToken(c, t);
  const fields = 'id,text,permalink,timestamp,media_type,media_url,thumbnail_url';
  const j = await jget(
    `${THREADS_API}/v1.0/me/threads?fields=${fields}&limit=${LIMIT}&access_token=${encodeURIComponent(tok)}`,
    { Authorization: `Bearer ${tok}` },
  );
  if (j?.error) throw new Error(j.error.message ?? 'threads posts read failed');
  const out: OwnPost[] = [];
  let calls = 0;
  for (const p of Array.isArray(j?.data) ? j.data : []) {
    // A repost of someone else's thread is listed here with no text or
    // media of its own: it is not the account's post, so leave it out.
    if (String(p?.media_type ?? '').toUpperCase() === 'REPOST_FACADE') continue;
    const base = {
      externalId: String(p.id),
      url: p?.permalink ?? null,
      body: text(p?.text),
      thumbnail: p?.thumbnail_url ?? p?.media_url ?? null,
      mediaKind: kind(p?.media_type),
      postedAt: iso(p?.timestamp),
    };
    // Numbers live on the per-post insights edge (one call per post), so
    // posts that are not due keep their last numbers.
    const kept = carried(prev, base.externalId, base.postedAt);
    if (kept) {
      out.push({ ...base, ...kept });
      continue;
    }
    if (budgetSpent() || calls >= PER_POST_LIMIT) {
      out.push({ ...base, ...lastKnown(prev, base.externalId) });
      continue;
    }
    calls += 1;
    const s = await statsFor(c, t, String(p.id)).catch(() => null);
    out.push({
      ...base,
      likes: s?.likes ?? 0,
      comments: s?.comments ?? 0,
      shares: s?.shares ?? 0,
      saves: 0,
      clicks: 0,
      views: s?.views ?? null,
      note: s ? null : 'Threads did not return insights for this post.',
    });
  }
  return out;
}

async function blueskyPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const { token, pdsHost } = await blueskySession(c, t);
  const j = await jget(
    `${bskyApi(pdsHost)}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(c.external_id)}&filter=posts_no_replies&limit=${LIMIT}`,
    { Authorization: `Bearer ${token}` },
  );
  if (!Array.isArray(j?.feed)) throw new Error(j?.message ?? 'bluesky feed read failed');
  return j.feed
    .filter((it: any) => it?.post?.uri && !it?.reason)
    .map((it: any): OwnPost => {
      const p = it.post;
      const embed = p?.embed ?? null;
      const thumb =
        embed?.images?.[0]?.thumb ?? embed?.media?.images?.[0]?.thumb ?? embed?.thumbnail ?? embed?.external?.thumb ?? null;
      const handle = String(p?.author?.handle ?? '');
      const rkey = String(p.uri).split('/').pop() ?? '';
      return {
        externalId: String(p.uri),
        url: handle && rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : null,
        body: text(p?.record?.text),
        thumbnail: thumb,
        mediaKind: embed?.playlist || embed?.media?.playlist ? 'video' : thumb ? 'image' : 'text',
        postedAt: iso(p?.record?.createdAt ?? p?.indexedAt),
        // viewer.like / viewer.repost are set when WE liked or reposted it.
        likes: Math.max(0, num(p.likeCount) - (p.viewer?.like ? 1 : 0)),
        comments: num(p.replyCount),
        shares: Math.max(0, num(p.repostCount) - (p.viewer?.repost ? 1 : 0)) + num(p.quoteCount),
        saves: 0,
        clicks: 0,
        views: null,
      };
    });
}

async function mastodonPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const token = await accessToken(c, t);
  const raw = String(c.instance_url ?? '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('mastodon instance missing');
  const base = /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
  const j = await jget(
    `${base}/api/v1/accounts/${encodeURIComponent(c.external_id)}/statuses?limit=40&exclude_replies=true&exclude_reblogs=true`,
    { Authorization: `Bearer ${token}` },
  );
  if (!Array.isArray(j)) throw new Error(j?.error ?? 'mastodon statuses read failed');
  return mapMastodonStatuses(j);
}

/** The account's own statuses as posts. Direct-visibility statuses are DMs
 *  (Sosial's own sends included), not posts, so they never show here. */
export function mapMastodonStatuses(j: any[]): OwnPost[] {
  return j
    .filter((s: any) => s?.id && !s?.reblog && s?.visibility !== 'direct')
    .map((s: any): OwnPost => {
      const media = Array.isArray(s?.media_attachments) ? s.media_attachments : [];
      const first = media.find((m: any) => m?.preview_url || m?.url);
      return {
        externalId: String(s.id),
        url: s?.url ?? null,
        body: text(mastodonText(String(s?.content ?? ''))),
        thumbnail: first?.preview_url ?? first?.url ?? null,
        mediaKind: first ? kind(first?.type) : 'text',
        postedAt: iso(s?.created_at),
        // favourited / reblogged describe the authenticated account, i.e. us.
        likes: Math.max(0, num(s.favourites_count) - (s.favourited ? 1 : 0)),
        comments: num(s.replies_count),
        shares: Math.max(0, num(s.reblogs_count) - (s.reblogged ? 1 : 0)) + num(s.quotes_count),
        saves: 0,
        clicks: 0,
        views: null,
      };
    });
}

async function youtubePosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const token = await accessToken(c, t);
  const auth = { Authorization: `Bearer ${token}` };
  let uploads = uploadsPlaylist(c.external_id);
  if (!uploads) {
    const ch = await jget(`${YT_API}/channels?part=contentDetails&mine=true`, auth);
    uploads = String(ch?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads ?? '');
    if (!uploads) throw new Error(ch?.error?.message ?? 'youtube uploads playlist not found');
  }
  const pl = await jget(
    `${YT_API}/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(uploads)}&maxResults=${LIMIT}`,
    auth,
  );
  // 404: a channel without a single video has no uploads list yet.
  if (pl?.error && Number(pl.error.code) !== 404) throw new Error(pl.error.message ?? 'youtube uploads read failed');
  const items = Array.isArray(pl?.items) ? pl.items : [];
  const ids = items.map((it: any) => String(it?.contentDetails?.videoId ?? '')).filter(Boolean);
  if (!ids.length) return [];
  const idList = encodeURIComponent(ids.join(','));
  const vs = await jget(`${YT_API}/videos?part=statistics&id=${idList}`, auth);
  const stats = new Map<string, any>((vs?.items ?? []).map((v: any) => [String(v.id), v.statistics]));
  return items
    .filter((it: any) => it?.contentDetails?.videoId)
    .map((it: any): OwnPost => {
      const id = String(it.contentDetails.videoId);
      const s = stats.get(id) ?? {};
      const sn = it?.snippet ?? {};
      return {
        externalId: id,
        url: `https://www.youtube.com/watch?v=${id}`,
        body: text(sn?.title),
        thumbnail: sn?.thumbnails?.medium?.url ?? sn?.thumbnails?.default?.url ?? null,
        mediaKind: 'video',
        postedAt: iso(it?.contentDetails?.videoPublishedAt ?? sn?.publishedAt),
        likes: num(s.likeCount), // exactly YouTube's number (its rules)
        comments: num(s.commentCount),
        shares: 0,
        saves: 0,
        clicks: 0,
        views: s.viewCount == null ? null : num(s.viewCount),
      };
    });
}

/** TikTok: the video list carries the numbers. Sosial saves TikTok's
 *  publish_id, not the video id, so these never match a Sosial post; Sosial
 *  has no post_stats for TikTok either, so nothing is counted twice. */
async function tiktokPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const token = await accessToken(c, t);
  const fields = 'id,title,video_description,create_time,cover_image_url,share_url,like_count,comment_count,share_count,view_count';
  const out: OwnPost[] = [];
  let cursor: number | undefined;
  for (let page = 0; page < 2; page++) {
    const r = await fetch(`https://open.tiktokapis.com/v2/video/list/?fields=${fields}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cursor ? { max_count: 20, cursor } : { max_count: 20 }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (j?.error?.code && j.error.code !== 'ok') throw new Error(j.error.message ?? 'tiktok video list failed');
    for (const v of j?.data?.videos ?? []) {
      out.push({
        externalId: String(v.id),
        url: v?.share_url ?? null,
        body: text(v?.title || v?.video_description),
        thumbnail: v?.cover_image_url ?? null,
        mediaKind: 'video',
        postedAt: iso(v?.create_time),
        likes: num(v?.like_count),
        comments: num(v?.comment_count),
        shares: num(v?.share_count),
        saves: 0,
        clicks: 0,
        views: num(v?.view_count) || null,
      });
    }
    if (!j?.data?.has_more || !j?.data?.cursor) break;
    cursor = Number(j.data.cursor);
  }
  return out;
}

async function pinterestPosts(c: ChannelRow, t: TokenRow, prev: Map<string, PrevRow>): Promise<OwnPost[]> {
  const token = pinContentToken(await accessToken(c, t));
  const j = await jget(`${pinContentApi()}/pins?page_size=${LIMIT}`, { Authorization: `Bearer ${token}` });
  if (!Array.isArray(j?.items)) throw new Error(j?.message ?? 'pinterest pins read failed');
  const out: OwnPost[] = [];
  let calls = 0;
  for (const p of j.items) {
    const images = p?.media?.images ?? {};
    const base = {
      externalId: String(p.id),
      url: p?.id ? `https://www.pinterest.com/pin/${p.id}/` : null,
      body: text(p?.title || p?.description),
      thumbnail: images['400x300']?.url ?? images['150x150']?.url ?? null,
      mediaKind: kind(p?.media?.media_type) ?? 'image',
      postedAt: iso(p?.created_at),
    };
    // One analytics call per pin: pins that are not due keep their numbers.
    const kept = carried(prev, base.externalId, base.postedAt);
    if (kept) {
      out.push({ ...base, ...kept });
      continue;
    }
    if (budgetSpent() || calls >= PIN_LIMIT) {
      out.push({ ...base, ...lastKnown(prev, base.externalId) });
      continue;
    }
    calls += 1;
    // Same 30-day pin analytics read as stats.ts (saves, clicks, impressions).
    const s = await statsFor(c, t, String(p.id)).catch(() => null);
    out.push({
      ...base,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: s?.saves ?? 0,
      clicks: s?.clicks ?? 0,
      views: s?.views ?? null,
      note: s?.note ?? null,
    });
  }
  return out;
}

/** TikTok API for Business: the account video list carries counters and,
 *  when video.insights is granted, saves, reach and click metrics. This
 *  channel is inbox + analytics only, so the posts never match post_targets. */
async function tiktokBusinessPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const token = await accessToken(c, t);
  const data = await listBusinessVideosPaged(token, c.external_id, businessScopesOf(c.metadata), LIMIT);
  return (Array.isArray(data?.videos) ? data.videos : []).map((v: any): OwnPost => {
    const clicks =
      num(v?.website_clicks) + num(v?.email_clicks) + num(v?.phone_number_clicks) +
      num(v?.address_clicks) + num(v?.app_download_clicks);
    const created = Number(v?.create_time);
    return {
      externalId: String(v?.item_id ?? ''),
      url: v?.share_url ? String(v.share_url) : null,
      body: text(v?.caption),
      thumbnail: v?.thumbnail_url ? String(v.thumbnail_url) : null,
      mediaKind: String(v?.media_type ?? '').toUpperCase() === 'PHOTO' ? 'image' : 'video',
      postedAt: iso(Number.isFinite(created) && created > 0 ? created : v?.create_time),
      likes: num(v?.likes),
      comments: num(v?.comments),
      shares: num(v?.shares),
      saves: num(v?.favorites),
      clicks,
      views: num(v?.video_views) || num(v?.reach) || null,
      note: null,
    };
  }).filter((p) => p.externalId);
}

const READERS: Record<string, Reader> = {
  facebook: facebookPosts,
  instagram: instagramPosts,
  threads: threadsPosts,
  bluesky: blueskyPosts,
  mastodon: mastodonPosts,
  youtube: youtubePosts,
  tiktok: tiktokPosts,
  tiktok_business: tiktokBusinessPosts,
  pinterest: pinterestPosts,
  ...MORE_READERS,
};

/** Providers Sosial can list latest posts for. */
export function canListPosts(provider: string): boolean {
  return provider in READERS;
}

/* ------------------------------ the job ------------------------------ */

interface SosialTarget {
  id: string;
  post_id: string;
}

/** remote_id (and each comma-joined part) → the Sosial target that owns it. */
async function sosialTargets(channelId: string): Promise<Map<string, SosialTarget>> {
  const rows = await rest<{ id: string; post_id: string; remote_id: string | null }[]>(
    `/rest/v1/post_targets?channel_id=eq.${encodeURIComponent(channelId)}&remote_id=not.is.null&select=id,post_id,remote_id&limit=1000`,
  ).catch(() => []);
  const map = new Map<string, SosialTarget>();
  for (const r of rows ?? []) {
    const full = String(r.remote_id ?? '').trim();
    if (!full) continue;
    const target = { id: r.id, post_id: r.post_id };
    map.set(full, target);
    for (const part of full.split(',')) if (part.trim()) map.set(part.trim(), target);
  }
  return map;
}

/**
 * TikTok posts Sosial sent before it kept the video id carry only TikTok's
 * publish id, which the video list never shows, so they were counted twice
 * (once as a Sosial post with no stats, once as a post made on TikTok). Pair
 * those by time instead: TikTok stamps the video when the publish completes,
 * the moment Sosial marks the target sent. Closest within 20 minutes wins,
 * each target at most once.
 */
async function pairByTime(channelId: string, posts: OwnPost[], byId: Map<string, SosialTarget>): Promise<Map<string, SosialTarget>> {
  const out = new Map<string, SosialTarget>();
  const unmatched = posts.filter((p) => p.postedAt && ![p.externalId, ...(p.aliases ?? [])].some((id) => byId.has(id)));
  if (!unmatched.length) return out;
  const rows = await rest<{ id: string; post_id: string; sent_at: string }[]>(
    `/rest/v1/post_targets?channel_id=eq.${encodeURIComponent(channelId)}&status=eq.sent&sent_at=not.is.null` +
      '&select=id,post_id,sent_at&order=sent_at.desc&limit=200',
  ).catch(() => []);
  const taken = new Set([...byId.values()].map((tg) => tg.id));
  const free = (rows ?? []).filter((r) => !taken.has(r.id));
  const pairs: { post: string; target: (typeof free)[number]; gap: number }[] = [];
  for (const p of unmatched) {
    const at = Date.parse(p.postedAt as string);
    for (const r of free) {
      const gap = Math.abs(Date.parse(r.sent_at) - at);
      if (gap <= 20 * 60_000) pairs.push({ post: p.externalId, target: r, gap });
    }
  }
  pairs.sort((a, b) => a.gap - b.gap);
  const used = new Set<string>();
  for (const { post, target } of pairs) {
    if (out.has(post) || used.has(target.id)) continue;
    out.set(post, { id: target.id, post_id: target.post_id });
    used.add(target.id);
  }
  return out;
}

/** Our own replies per post, from the comment sync (is_own rows). Direct-reply
 *  platforms only count replies to the post itself. */
async function ownRepliesByPost(c: ChannelRow): Promise<Map<string, number>> {
  const rows = await rest<{ external_post_id: string | null; parent_external_id: string | null }[]>(
    `/rest/v1/comments?channel_id=eq.${encodeURIComponent(c.id)}&is_own=is.true&status=neq.deleted` +
      `&select=external_post_id,parent_external_id&limit=5000`,
  ).catch(() => []);
  const direct = DIRECT_REPLY_COUNTS.has(c.provider);
  const out = new Map<string, number>();
  for (const r of rows ?? []) {
    const post = String(r.external_post_id ?? '');
    if (!post) continue;
    if (direct && r.parent_external_id && r.parent_external_id !== post) continue;
    out.set(post, (out.get(post) ?? 0) + 1);
  }
  return out;
}

/** PostgREST in.(...) list with every value quoted (ids can hold , / : ). */
export function quotedIn(ids: string[]): string {
  return `(${ids.map((id) => `"${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')})`;
}

/**
 * A post that is no longer in the list, but is newer than the oldest post the
 * list returned, was deleted on the network (in its app, or by Sosial). Mark
 * it so the Posts view and analytics stop showing it. Older rows are left
 * alone: they fell off the end of the list, they were not deleted.
 */
/** A post Sosial deleted that the network still lists, well after the delete,
 *  did not really go: say so, so the Posts view shows a failure and the
 *  user can try again or delete it in the app, instead of "Deleting" forever. */
export const STILL_LISTED_ERROR =
  'The network still shows this post, so the delete did not go through. Try again, or delete it in the network\'s own app.';
const STILL_LISTED_AFTER_MS = 10 * 60_000;

async function markStillListed(channelId: string, posts: OwnPost[]): Promise<void> {
  const ids = posts.map((p) => p.externalId);
  if (!ids.length) return;
  const before = new Date(Date.now() - STILL_LISTED_AFTER_MS).toISOString();
  await rest(
    `/rest/v1/channel_posts?channel_id=eq.${encodeURIComponent(channelId)}&delete_outcome=not.is.null` +
      `&delete_requested_at=lt.${encodeURIComponent(before)}&external_id=in.${encodeURIComponent(quotedIn(ids))}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ delete_outcome: null, delete_error: STILL_LISTED_ERROR }),
    },
  );
}

async function markGone(channelId: string, posts: OwnPost[]): Promise<void> {
  const times = posts.map((p) => p.postedAt).filter((v): v is string => !!v).sort();
  if (!times.length) return;
  const ids = posts.map((p) => p.externalId);
  await rest(
    `/rest/v1/channel_posts?channel_id=eq.${encodeURIComponent(channelId)}&deleted_at=is.null` +
      `&posted_at=gte.${encodeURIComponent(times[0])}&external_id=not.in.${encodeURIComponent(quotedIn(ids))}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ deleted_at: new Date().toISOString() }),
    },
  );
}

async function snapshotOwnPostsInner(
  channelId: string,
): Promise<{ saved: number; skipped: string | null; fresh: Set<string> }> {
  const fresh = new Set<string>();
  try {
    const got = await getChannel(channelId);
    if (!got) return { saved: 0, skipped: 'channel gone', fresh };
    const { c, t } = got;
    if (c.status !== 'connected') return { saved: 0, skipped: `channel ${c.status}`, fresh };
    if (inBackoff(c.api_backoff_until)) return { saved: 0, skipped: `API backoff until ${c.api_backoff_until}`, fresh };
    const read = READERS[c.provider];
    if (!read) return { saved: 0, skipped: `${c.provider} has no own-posts read`, fresh };

    const prev = c.provider === 'threads' || c.provider === 'pinterest' ? await prevRows(c.id) : new Map<string, PrevRow>();
    const [posts, targets, own] = await Promise.all([read(c, t, prev), sosialTargets(c.id), ownRepliesByPost(c)]);
    if (!posts.length) return { saved: 0, skipped: 'no posts', fresh };
    const byTime = c.provider === 'tiktok' || c.provider === 'tiktok_business' ? await pairByTime(c.id, posts, targets) : new Map<string, SosialTarget>();

    const now = new Date().toISOString();
    const rows = posts.map((p) => {
      const ids = [p.externalId, ...(p.aliases ?? [])];
      const target = ids.map((id) => targets.get(id)).find(Boolean) ?? byTime.get(p.externalId) ?? null;
      return {
        workspace_id: c.workspace_id,
        channel_id: c.id,
        provider: c.provider,
        external_id: p.externalId,
        post_target_id: target?.id ?? null,
        post_id: target?.post_id ?? null,
        url: p.url,
        body: p.body,
        thumbnail: p.thumbnail,
        media_kind: p.mediaKind,
        posted_at: p.postedAt,
        likes: p.likes,
        comments: Math.max(0, p.comments - (own.get(p.externalId) ?? 0)),
        shares: p.shares,
        saves: p.saves,
        clicks: p.clicks,
        views: p.views,
        note: p.note ?? null,
        fetched_at: p.fetchedAt ?? now,
        carried: !!p.fetchedAt,
      };
    });
    await rest('/rest/v1/channel_posts?on_conflict=channel_id,external_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      // deleted_at: null brings back a post that is listed again.
      body: JSON.stringify(rows.map(({ post_id: _postId, carried: _carried, ...row }) => ({ ...row, deleted_at: null }))),
    });

    await markStillListed(c.id, posts).catch((e: any) =>
      warn(`own posts ${c.provider}/${c.external_id}: could not flag undeleted posts (${String(e?.message ?? e).slice(0, 120)})`),
    );
    await markGone(c.id, posts).catch((e: any) =>
      warn(`own posts ${c.provider}/${c.external_id}: could not mark deleted posts (${String(e?.message ?? e).slice(0, 120)})`),
    );

    // Posts Sosial published: this list reaches the latest 50 in one call,
    // while the per-post refresh only re-reads the 30 most recent targets. A
    // post that went out a while ago and then took off (an 890-like Facebook
    // post) never refreshed. Save the fresh numbers as its post_stats too;
    // the per-post read still runs after this for the newest ones.
    let refreshed = 0;
    for (const r of rows) {
      if (!r.post_target_id || !r.post_id) continue;
      // Not due yet: its post_stats row already holds these numbers, and the
      // per-post pass must not spend a call on it either.
      if (r.carried) {
        fresh.add(r.post_target_id);
        continue;
      }
      try {
        await writeStats({
          post_target_id: r.post_target_id,
          workspace_id: r.workspace_id,
          post_id: r.post_id,
          channel_id: r.channel_id,
          provider: r.provider,
          likes: r.likes,
          comments: r.comments,
          shares: r.shares,
          saves: r.saves,
          clicks: r.clicks,
          views: r.views,
          note: r.note,
          fetched_at: r.fetched_at,
        });
        refreshed += 1;
        fresh.add(r.post_target_id);
      } catch (e: any) {
        warn(`own posts ${c.provider}/${c.external_id} target ${r.post_target_id}: ${String(e?.message ?? e).slice(0, 120)}`);
      }
    }
    info(`own posts ${c.provider}/${c.external_id}: ${rows.length} saved, ${refreshed} Sosial posts refreshed`);
    return { saved: rows.length, skipped: null, fresh };
  } catch (e: any) {
    // Before migration p120 the table is missing; a provider may refuse. Either
    // way the regular per-post snapshot carries on.
    warn(`own posts ${channelId}: ${String(e?.message ?? e).slice(0, 160)}`);
    return { saved: 0, skipped: `failed: ${String(e?.message ?? e).slice(0, 300)}`, fresh };
  }
}

/** Read the latest posts and note the outcome for the Posts view (p248:
 *  channel_post_syncs), so a refused read shows its reason instead of an
 *  empty list. Never throws. */
export async function snapshotOwnPosts(
  channelId: string,
): Promise<{ saved: number; skipped: string | null; fresh: Set<string> }> {
  const out = await snapshotOwnPostsInner(channelId);
  if (out.skipped === 'channel gone') return out;
  const error = out.skipped && out.skipped !== 'no posts' ? out.skipped.replace(/^failed: /, '') : null;
  await rest('/rest/v1/channel_post_syncs?on_conflict=channel_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ channel_id: channelId, synced_at: new Date().toISOString(), error, saved: out.saved }),
  }).catch(() => undefined);
  return out;
}
