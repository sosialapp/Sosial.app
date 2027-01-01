/**
 * Latest-posts readers for the channels ownPosts.ts did not cover (p248).
 *
 * Same contract as the readers there: list the account's own recent posts,
 * newest first, at most 50, with whatever numbers the list call already
 * carries (no extra call per post). The pure `map*` functions turn one API
 * payload into rows and are unit tested in ownPostsMore.test.ts.
 *
 * Not here, on purpose:
 *  - Telegram history: a bot can't read a channel's past messages, so the
 *    Telegram list is what Sosial sent there (post_targets), newest first.
 *  - LinkedIn member profiles: reading a member's posts needs r_member_social,
 *    which LinkedIn only grants to partners. Company Pages work.
 *  - X without the X inbox switch: every timeline read is billed.
 */
import type { ChannelRow, TokenRow } from './avatars';
import { accessToken, jget, linkedinCounts } from './stats';
import { liFetch } from './liVersion';
import { ghostJwt } from './ghost';
import { xInboxEnabled } from './xInbox';
import type { OwnPost } from './ownPosts';
import { rest } from './db';

export const MORE_LIMIT = 50;

const LI_API = 'https://api.linkedin.com';
const GMB_API = 'https://mybusiness.googleapis.com/v4';
const VK_API = 'https://api.vk.com/method';
const VK_V = '5.131';
const DEVTO_API = 'https://dev.to/api';
const HASHNODE_API = 'https://gql.hashnode.com';
const DISCORD_API = 'https://discord.com/api/v10';
const X_API = 'https://api.x.com/2';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};
/** Whole text, line breaks kept (HTML paragraphs and <br> become breaks);
 *  the cap only guards against a runaway field. */
const text = (v: unknown, max = 10_000): string | null => {
  const s =
    typeof v === 'string'
      ? v
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/\r\n?/g, '\n')
          .replace(/[ \t\f\v]+/g, ' ')
          .replace(/ *\n */g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
      : '';
  return s ? s.slice(0, max) : null;
};
const iso = (v: unknown): string | null => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? new Date(v * 1000).toISOString() : null;
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
/** Epoch milliseconds (LinkedIn) → ISO, null when missing. */
const msIso = (v: unknown): string | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
};
const base = (externalId: string, url: string | null, body: string | null, thumbnail: string | null, mediaKind: string, postedAt: string | null): OwnPost => ({
  externalId,
  url,
  body,
  thumbnail,
  mediaKind,
  postedAt,
  likes: 0,
  comments: 0,
  shares: 0,
  saves: 0,
  clicks: 0,
  views: null,
});

/* --------------------------------- mappers -------------------------------- */

/** LinkedIn "little text" back to what readers see: mentions
 *  @[Name](urn:li:…) → Name, {hashtag|\#|tag} → #tag, \x → x. */
export function linkedInPlain(s: unknown): string {
  return String(s ?? '')
    .replace(/@\[([^\]]*)\]\(urn:li:[^)]*\)/g, '$1')
    .replace(/\{hashtag\|\\?#\|([^}]*)\}/g, '#$1')
    .replace(/\\([|{}@[\]()<>#\\*_~])/g, '$1');
}

/** `social`: the batch social actions answer (likes and comments per post). */
export function mapLinkedIn(j: any, social: any = null, note?: string): OwnPost[] {
  return (Array.isArray(j?.elements) ? j.elements : [])
    .filter((p: any) => p?.id)
    .map((p: any): OwnPost => {
      const id = String(p.id);
      const media = p?.content?.media ?? p?.content?.multiImage ?? p?.content?.article ?? null;
      const kindOf = p?.content?.media?.id?.includes?.('video') ? 'video' : media ? 'image' : 'text';
      const post = base(
        id,
        `https://www.linkedin.com/feed/update/${encodeURIComponent(id)}/`,
        text(linkedInPlain(p?.commentary)),
        p?.content?.article?.thumbnail ?? null,
        kindOf,
        msIso(p?.publishedAt ?? p?.createdAt),
      );
      return { ...post, ...linkedinCounts(social?.results?.[id]), ...(note ? { note } : {}) };
    });
}

export function mapGmb(j: any): OwnPost[] {
  return (Array.isArray(j?.localPosts) ? j.localPosts : [])
    .filter((p: any) => p?.name)
    .map((p: any): OwnPost =>
      base(
        String(p.name),
        p?.searchUrl ?? null,
        text(p?.summary ?? p?.event?.title),
        p?.media?.[0]?.googleUrl ?? null,
        p?.media?.length ? 'image' : 'text',
        iso(p?.createTime),
      ),
    );
}

export function mapVk(j: any, groupId: string): OwnPost[] {
  const items = Array.isArray(j?.response?.items) ? j.response.items : [];
  return items
    .filter((p: any) => p?.id && !p?.is_pinned_duplicate)
    .map((p: any): OwnPost => {
      const att = (Array.isArray(p?.attachments) ? p.attachments : [])[0];
      const photo = att?.photo?.sizes ? att.photo.sizes[att.photo.sizes.length - 1]?.url : null;
      const video = att?.video?.image ? att.video.image[att.video.image.length - 1]?.url : null;
      return {
        ...base(
          String(p.id),
          `https://vk.com/wall-${groupId}_${p.id}`,
          text(p?.text),
          photo ?? video ?? null,
          att?.type === 'video' ? 'video' : att?.type === 'photo' ? 'image' : 'text',
          iso(num(p?.date)),
        ),
        likes: num(p?.likes?.count),
        comments: num(p?.comments?.count),
        shares: num(p?.reposts?.count),
        views: num(p?.views?.count) || null,
      };
    });
}

export function mapWordPress(j: any): OwnPost[] {
  return (Array.isArray(j) ? j : [])
    .filter((p: any) => p?.id)
    .map((p: any): OwnPost =>
      base(
        String(p.id),
        p?.link ?? null,
        text(p?.title?.rendered) ?? text(p?.excerpt?.rendered),
        p?._embedded?.['wp:featuredmedia']?.[0]?.source_url ?? null,
        'text',
        iso(p?.date_gmt ? `${p.date_gmt}Z` : p?.date),
      ),
    );
}

export function mapGhost(j: any): OwnPost[] {
  return (Array.isArray(j?.posts) ? j.posts : [])
    .filter((p: any) => p?.id)
    .map((p: any): OwnPost =>
      base(String(p.id), p?.url ?? null, text(p?.title) ?? text(p?.custom_excerpt), p?.feature_image ?? null, 'text', iso(p?.published_at)),
    );
}

export function mapDevto(j: any): OwnPost[] {
  return (Array.isArray(j) ? j : [])
    .filter((p: any) => p?.id)
    .map((p: any): OwnPost => ({
      ...base(String(p.id), p?.url ?? null, text(p?.title), p?.cover_image ?? null, 'text', iso(p?.published_at)),
      likes: num(p?.public_reactions_count ?? p?.positive_reactions_count),
      comments: num(p?.comments_count),
      views: num(p?.page_views_count) || null,
    }));
}

export function mapHashnode(j: any): OwnPost[] {
  const edges = j?.publication?.posts?.edges;
  return (Array.isArray(edges) ? edges : [])
    .map((e: any) => e?.node)
    .filter((p: any) => p?.id)
    .map((p: any): OwnPost => ({
      ...base(String(p.id), p?.url ?? null, text(p?.title), p?.coverImage?.url ?? null, 'text', iso(p?.publishedAt)),
      likes: num(p?.reactionCount),
      comments: num(p?.responseCount),
      views: num(p?.views) || null,
    }));
}

/** Discord: the bot's own messages in the connected channel. */
export function mapDiscord(j: any, botId: string, guildId: string | null, channelId: string): OwnPost[] {
  return (Array.isArray(j) ? j : [])
    .filter((m: any) => m?.id && String(m?.author?.id ?? '') === botId)
    .map((m: any): OwnPost => {
      const att = (Array.isArray(m?.attachments) ? m.attachments : [])[0];
      const isVideo = String(att?.content_type ?? '').startsWith('video');
      return {
        ...base(
          String(m.id),
          guildId ? `https://discord.com/channels/${guildId}/${channelId}/${m.id}` : null,
          text(m?.content),
          att && !isVideo ? att.proxy_url ?? att.url ?? null : null,
          att ? (isVideo ? 'video' : 'image') : 'text',
          iso(m?.timestamp),
        ),
        likes: (Array.isArray(m?.reactions) ? m.reactions : []).reduce((s: number, r: any) => s + num(r?.count), 0),
      };
    });
}

export function mapX(j: any, username: string | null): OwnPost[] {
  const media = new Map<string, any>(
    (Array.isArray(j?.includes?.media) ? j.includes.media : []).map((m: any) => [String(m.media_key), m]),
  );
  return (Array.isArray(j?.data) ? j.data : [])
    .filter((t: any) => t?.id)
    .map((t: any): OwnPost => {
      const m = media.get(String(t?.attachments?.media_keys?.[0] ?? ''));
      const pm = t?.public_metrics ?? {};
      return {
        ...base(
          String(t.id),
          username ? `https://x.com/${username}/status/${t.id}` : `https://x.com/i/web/status/${t.id}`,
          text(t?.text),
          m?.preview_image_url ?? m?.url ?? null,
          m ? (m.type === 'photo' ? 'image' : 'video') : 'text',
          iso(t?.created_at),
        ),
        likes: num(pm.like_count),
        comments: num(pm.reply_count),
        shares: num(pm.retweet_count) + num(pm.quote_count),
        views: num(pm.impression_count) || null,
      };
    });
}

/* --------------------------------- readers -------------------------------- */

export async function linkedinPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const orgId = String(c.metadata?.liOrgId ?? '').trim();
  if (!orgId) {
    throw new Error('LinkedIn only lets apps list posts of a Company Page. Pick a Page for this channel in Connect.');
  }
  const token = await accessToken(c, t);
  const author = encodeURIComponent(`urn:li:organization:${orgId}`);
  const headers = { Authorization: `Bearer ${token}`, 'X-Restli-Protocol-Version': '2.0.0' };
  const r = await liFetch(`${LI_API}/rest/posts?author=${author}&q=author&count=${MORE_LIMIT}&sortBy=LAST_MODIFIED`, { headers });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.message ?? `linkedin posts read failed (${r.status})`);
  // The list has no numbers. These rows also become the posts' saved stats, so
  // a failed count read must not save zeros over real ones.
  const ids = (Array.isArray(j?.elements) ? j.elements : []).map((p: any) => String(p?.id ?? '')).filter(Boolean);
  if (!ids.length) return [];
  const s = await liFetch(`${LI_API}/rest/socialActions?ids=List(${ids.map(encodeURIComponent).join(',')})`, { headers });
  const social: any = await s.json().catch(() => null);
  if (s.status === 403) return mapLinkedIn(j, null, 'LinkedIn did not give permission to read likes and comments. Reconnect LinkedIn and allow every permission.');
  if (!s.ok || !social?.results) throw new Error(social?.message ?? `linkedin counts read failed (${s.status})`);
  return mapLinkedIn(j, social);
}

async function gmbPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const token = await accessToken(c, t);
  const j = await jget(`${GMB_API}/${c.external_id}/localPosts?pageSize=${MORE_LIMIT}`, { Authorization: `Bearer ${token}` });
  if (j?.error) throw new Error(j.error.message ?? 'google business posts read failed');
  return mapGmb(j);
}

async function vkPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const gid = String(c.external_id ?? '').trim();
  const token = await accessToken(c, t);
  const r = await fetch(`${VK_API}/wall.get`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ access_token: token, v: VK_V, owner_id: `-${gid}`, count: String(MORE_LIMIT), filter: 'owner' }),
    signal: AbortSignal.timeout(30000),
  });
  const j: any = await r.json().catch(() => ({}));
  if (j?.error) throw new Error(j.error.error_msg ?? 'vk wall read failed');
  return mapVk(j, gid);
}

function siteOf(c: ChannelRow): string {
  const b = String(c.instance_url ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(b)) throw new Error('site URL missing, reconnect the channel.');
  return b;
}

async function wordpressPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const site = siteOf(c);
  const user = String(c.metadata?.username ?? '').trim();
  const pass = await accessToken(c, t);
  const r = await fetch(`${site}/wp-json/wp/v2/posts?per_page=${MORE_LIMIT}&status=publish&_embed=wp:featuredmedia`, {
    headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` },
  });
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.message ?? `wordpress posts read failed (${r.status})`);
  return mapWordPress(j);
}

async function ghostPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const site = siteOf(c);
  const jwt = ghostJwt(await accessToken(c, t));
  const r = await fetch(`${site}/ghost/api/admin/posts/?limit=${MORE_LIMIT}&filter=status:published&order=published_at%20desc`, {
    headers: { Authorization: `Ghost ${jwt}` },
  });
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.errors?.[0]?.message ?? `ghost posts read failed (${r.status})`);
  return mapGhost(j);
}

async function devtoPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const key = await accessToken(c, t);
  const r = await fetch(`${DEVTO_API}/articles/me/published?per_page=${MORE_LIMIT}`, { headers: { 'api-key': key } });
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ?? `dev.to articles read failed (${r.status})`);
  return mapDevto(j);
}

async function hashnodePosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const pat = await accessToken(c, t);
  const query = `query Posts($id: ObjectId!, $first: Int!) {
    publication(id: $id) { posts(first: $first) { edges { node {
      id title url coverImage { url } publishedAt reactionCount responseCount views
    } } } }
  }`;
  const r = await fetch(HASHNODE_API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: pat },
    body: JSON.stringify({ query, variables: { id: String(c.external_id), first: MORE_LIMIT } }),
  });
  const j: any = await r.json().catch(() => null);
  if (!r.ok || j?.errors?.length) throw new Error(j?.errors?.[0]?.message ?? `hashnode posts read failed (${r.status})`);
  return mapHashnode(j?.data);
}

async function discordPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  const token = await accessToken(c, t);
  const auth = { Authorization: `Bot ${token}` };
  const me = await jget(`${DISCORD_API}/users/@me`, auth);
  if (!me?.id) throw new Error(me?.message ?? 'discord bot identity read failed');
  const channelId = String(c.external_id);
  const j = await jget(`${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages?limit=${MORE_LIMIT}`, auth);
  if (!Array.isArray(j)) {
    throw new Error(j?.message ? `Discord: ${j.message}. Give the bot "Read Message History" in this channel.` : 'discord messages read failed');
  }
  return mapDiscord(j, String(me.id), (c.metadata?.guildId as string | undefined) ?? null, channelId);
}

async function xPosts(c: ChannelRow, t: TokenRow): Promise<OwnPost[]> {
  if (!xInboxEnabled()) throw new Error('X bills every timeline read, so listing X posts is off on this server.');
  const token = await accessToken(c, t);
  const fields =
    'tweet.fields=created_at,public_metrics,attachments&expansions=attachments.media_keys&media.fields=preview_image_url,url,type';
  const j = await jget(
    `${X_API}/users/${encodeURIComponent(c.external_id)}/tweets?max_results=${MORE_LIMIT}&exclude=replies,retweets&${fields}`,
    { Authorization: `Bearer ${token}` },
  );
  if (!Array.isArray(j?.data) && j?.errors?.length) throw new Error(j.errors[0]?.detail ?? 'x timeline read failed');
  return mapX(j, (c.metadata?.username as string | undefined) ?? (c.metadata?.handle as string | undefined) ?? null);
}

/** Telegram: Sosial's own sent messages in this chat (bots can't read history). */
async function telegramSent(c: ChannelRow): Promise<OwnPost[]> {
  const rows = await rest<{ remote_id: string | null; remote_url: string | null; caption: string | null; sent_at: string | null }[]>(
    `/rest/v1/post_targets?channel_id=eq.${encodeURIComponent(c.id)}&status=eq.sent&remote_id=not.is.null` +
      `&select=remote_id,remote_url,caption,sent_at&order=sent_at.desc.nullslast&limit=${MORE_LIMIT}`,
  );
  return (rows ?? [])
    .filter((r) => r.remote_id)
    .map((r) => base(String(r.remote_id), r.remote_url, text(r.caption), null, 'text', iso(r.sent_at)));
}

export const MORE_READERS: Record<string, (c: ChannelRow, t: TokenRow) => Promise<OwnPost[]>> = {
  linkedin: linkedinPosts,
  gmb: gmbPosts,
  vk: vkPosts,
  wordpress: wordpressPosts,
  ghost: ghostPosts,
  devto: devtoPosts,
  hashnode: hashnodePosts,
  discord: discordPosts,
  x: xPosts,
  telegram: (c) => telegramSent(c),
};
