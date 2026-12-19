// GENERATED COPY of packages/core/src/mentions.ts, do not edit here.
// Edit the core file, then run: node scripts/sync-mentions.mjs
// (the mentions tests fail when this copy drifts from the core file)
/**
 * Tags and @mentions at publish time (p250).
 *
 * A post carries one list of tagged people (`post_targets.options.tags`,
 * handles as typed in the composer). Each network turns that list into its
 * own format:
 *
 * - Instagram: photo tags (`user_tags`, username + x/y, centred by default)
 * - Bluesky: `@handle` text plus a mention facet (handle -> DID, UTF-8 bytes)
 * - Mastodon: `@user@instance`
 * - LinkedIn: company pages as `@[Name](urn:li:organization:id)`; people
 *   cannot be mentioned through the API and stay plain text
 * - VK: `[idN|Name]` for people, `[clubN|Name]` for communities
 * - Discord: `<@id>`
 * - X, Threads, Telegram: plain `@handle`, which those networks link natively
 * - YouTube, TikTok, Pinterest, Facebook: plain text (their publish APIs
 *   cannot tag anyone; Facebook Pages cannot tag users through the API)
 * - Articles (WordPress, Ghost, dev.to, Hashnode) and Google Business: unused
 *
 * Pure functions plus small async resolvers that take their own `fetch`, so
 * this file has no imports and runs unchanged in the worker, the web app and
 * the mobile app. Mirrored byte for byte (after a 3-line header) in
 * apps/worker/src/mentions.ts, apps/web/src/lib/mentions.ts and
 * src/utils/mentions.ts; their tests fail when a copy drifts.
 */

/** One tagged person. x/y are Instagram photo-tag positions (0..1). */
export interface PostTag {
  handle: string;
  x?: number;
  y?: number;
}

/** How a network treats a post's tags as a whole. */
export type TagBehaviour = 'photo' | 'link' | 'org' | 'plain' | 'none';

/** What happens to one tag on one network. */
export type TagKind = 'photo' | 'link' | 'org' | 'plain' | 'skip';

export interface PlannedTag {
  handle: string;
  kind: TagKind;
  /**
   * Text that stands for the tag in the caption, or null when the caption is
   * left alone (photo tags, unused networks). For networks that resolve at
   * publish time (Bluesky, LinkedIn, VK, Discord) this is the fallback text
   * the publisher swaps for the resolved form.
   */
  text: string | null;
}

export interface MentionPlan {
  provider: string;
  behaviour: TagBehaviour;
  tags: PlannedTag[];
}

/** Instagram caps photo tags at 20; the same cap keeps every caption sane. */
export const MAX_TAGS = 20;

const PHOTO = new Set(['instagram']);
const LINK = new Set(['x', 'threads', 'telegram', 'mastodon', 'bluesky', 'vk', 'discord']);
const ORG = new Set(['linkedin']);
const PLAIN = new Set(['youtube', 'tiktok', 'tiktok_business', 'pinterest', 'facebook']);

/** The network-wide behaviour, used by the composer preview. */
export function tagBehaviour(provider: string): TagBehaviour {
  const p = String(provider ?? '').toLowerCase();
  if (PHOTO.has(p)) return 'photo';
  if (LINK.has(p)) return 'link';
  if (ORG.has(p)) return 'org';
  if (PLAIN.has(p)) return 'plain';
  return 'none';
}

/** Profile hosts that use `/@name` paths but are not Mastodon instances. */
const NON_FEDIVERSE = /(^|\.)(instagram\.com|x\.com|twitter\.com|threads\.net|threads\.com|tiktok\.com|youtube\.com|medium\.com|pinterest\.[a-z.]+|facebook\.com)$/i;
const SHAPE = /^[A-Za-z0-9_][A-Za-z0-9_.\-]*$/;
const DOMAIN = /^[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)+$/;

/**
 * One typed tag to its canonical handle, or '' when it is not a handle.
 * Accepts `@alice`, `alice`, `alice@mastodon.social`, `alice.bsky.social`,
 * profile URLs (instagram.com/alice, bsky.app/profile/alice.bsky.social,
 * mastodon.social/@alice, linkedin.com/company/acme, vk.com/durov),
 * `urn:li:organization:123` and Discord `<@123>` ids.
 */
export function normalizeHandle(raw: string): string {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  const discord = s.match(/^<@!?(\d{5,25})>$/);
  if (discord) return discord[1];
  const urn = s.match(/^urn:li:organization:(\d+)$/i);
  if (urn) return `urn:li:organization:${urn[1]}`;
  // A profile URL, with or without the scheme: keep the name part.
  const url = s.match(/^(?:https?:\/\/)?((?:[A-Za-z0-9\-]+\.)+[A-Za-z]{2,})\/(.*)$/i);
  if (url) {
    const host = url[1].toLowerCase().replace(/^(www|m)\./, '');
    const parts = url[2].split(/[?#]/)[0].split('/').filter(Boolean);
    if (!parts.length) return '';
    if (host === 'bsky.app' && parts[0] === 'profile' && parts[1]) s = parts[1];
    else if (host.endsWith('linkedin.com') && ['company', 'showcase', 'in'].includes(parts[0]) && parts[1]) s = parts[1];
    else if (parts[0].startsWith('@') && !NON_FEDIVERSE.test(host)) s = `${parts[0].slice(1)}@${host}`;
    else s = parts[0];
  }
  s = s.replace(/^@/, '').replace(/[.,;:!?)]+$/, '');
  if (!s) return '';
  const at = s.indexOf('@');
  if (at >= 0) {
    const user = s.slice(0, at);
    const host = s.slice(at + 1).toLowerCase();
    if (!SHAPE.test(user) || !DOMAIN.test(host)) return '';
    return `${user}@${host}`;
  }
  return SHAPE.test(s) && s.length <= 100 ? s : '';
}

/** The composer's free text ("@alice, bob mastodon.social/@carol") to handles. */
export function parseTagInput(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of String(text ?? '').split(/[\s,;]+/)) {
    const h = normalizeHandle(part);
    if (!h || seen.has(h.toLowerCase())) continue;
    seen.add(h.toLowerCase());
    out.push(h);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function unit(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
}

/** Stored `options.tags` (strings or {handle,x,y}) to clean, deduped tags. */
export function parseTags(raw: unknown): PostTag[] {
  if (!Array.isArray(raw)) return [];
  const out: PostTag[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    const handle = normalizeHandle(obj ? String(obj.handle ?? obj.username ?? '') : String(item ?? ''));
    if (!handle || seen.has(handle.toLowerCase())) continue;
    seen.add(handle.toLowerCase());
    const tag: PostTag = { handle };
    const x = obj ? unit(obj.x) : undefined;
    const y = obj ? unit(obj.y) : undefined;
    if (x !== undefined && y !== undefined) {
      tag.x = x;
      tag.y = y;
    }
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Handles as each network spells them; a tag that does not fit stays plain. */
const FITS: Record<string, RegExp> = {
  instagram: /^[A-Za-z0-9_.]{1,30}$/,
  threads: /^[A-Za-z0-9_.]{1,30}$/,
  x: /^[A-Za-z0-9_]{1,15}$/,
  telegram: /^[A-Za-z][A-Za-z0-9_]{3,31}$/,
  bluesky: /^[A-Za-z0-9][A-Za-z0-9\-]*(\.[A-Za-z0-9\-]+)*$/,
  mastodon: /^[A-Za-z0-9_]+(@[A-Za-z0-9\-.]+)?$/,
  linkedin: /^(urn:li:organization:\d+|[A-Za-z0-9\-_]{1,100})$/,
  vk: /^[A-Za-z0-9_.]{2,64}$/,
  discord: /^(\d{5,25}|[a-z0-9_.]{2,32})$/i,
};

/** Whether `handle` can be a real account on `provider`. */
export function handleFits(provider: string, handle: string): boolean {
  const re = FITS[String(provider ?? '').toLowerCase()];
  return re ? re.test(handle) : true;
}

/** Bluesky handle for a tag: bare names get `.bsky.social`. */
export function blueskyHandle(handle: string): string {
  const h = handle.toLowerCase();
  return h.includes('.') ? h : `${h}.bsky.social`;
}

/** Mastodon `@user@instance`; a bare name lives on the posting instance. */
export function mastodonMention(handle: string, instanceHost?: string | null): string {
  if (handle.includes('@')) return `@${handle}`;
  const host = String(instanceHost ?? '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
  return host ? `@${handle}@${host}` : `@${handle}`;
}

/** Display text of a tag that stays plain (no link, no @ that could misfire). */
function plainText(provider: string, handle: string): string {
  // LinkedIn reads `@` as markup in post text; escaped, it shows as typed.
  if (provider === 'linkedin') return `\\@${handle}`;
  return handle.includes('@') || handle.startsWith('urn:') ? handle : `@${handle}`;
}

export interface PlanOptions {
  /** Mastodon: the posting instance (instance_url), for bare names. */
  instanceHost?: string | null;
}

/** What each tag becomes on one network. */
export function planMentions(provider: string, tags: PostTag[], opts: PlanOptions = {}): MentionPlan {
  const p = String(provider ?? '').toLowerCase();
  const behaviour = tagBehaviour(p);
  const planned: PlannedTag[] = tags.map((t) => {
    const h = t.handle;
    if (behaviour === 'none') return { handle: h, kind: 'skip', text: null };
    if (behaviour === 'plain') return { handle: h, kind: 'plain', text: plainText(p, h) };
    if (!handleFits(p, h)) {
      // Instagram's caption already links real @names; a tag that cannot be a
      // username is left out rather than printed as noise.
      if (behaviour === 'photo') return { handle: h, kind: 'skip', text: null };
      return { handle: h, kind: 'plain', text: plainText(p, h).replace(/^\\?@/, '') };
    }
    if (behaviour === 'photo') return { handle: h, kind: 'photo', text: null };
    if (behaviour === 'org') return { handle: h, kind: 'org', text: plainText(p, h) };
    if (p === 'mastodon') return { handle: h, kind: 'link', text: mastodonMention(h, opts.instanceHost) };
    if (p === 'bluesky') return { handle: h, kind: 'link', text: `@${blueskyHandle(h)}` };
    if (p === 'discord' && /^\d+$/.test(h)) return { handle: h, kind: 'link', text: `<@${h}>` };
    return { handle: h, kind: 'link', text: `@${h}` };
  });
  return { provider: p, behaviour, tags: planned };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * `token` as a whole word: not preceded by a handle character or a backslash
 * escape, not followed by more handle (so `@al` never matches `@alice`).
 */
function tokenRe(token: string, flags: string): RegExp {
  return new RegExp(`(^|[^A-Za-z0-9_\\\\])${escapeRe(token)}(?![A-Za-z0-9_]|[.@\\-][A-Za-z0-9])`, flags);
}

/**
 * Put tags into a caption. A tag the author already wrote as `@handle` is
 * rewritten in place; the rest are added on a last line, space separated.
 * `rendered` maps a handle to its final text (resolved mentions); tags
 * without an entry use their planned text.
 */
export function applyMentionText(text: string, plan: MentionPlan, rendered: Record<string, string> = {}): string {
  let out = String(text ?? '');
  const tail: string[] = [];
  for (const t of plan.tags) {
    const value = rendered[t.handle.toLowerCase()] ?? t.text;
    if (!value) continue;
    let hit = false;
    out = out.replace(tokenRe(`@${t.handle}`, 'gi'), (_m, pre: string) => {
      hit = true;
      return pre + value;
    });
    // Already there in its final form (`@alice.bsky.social` for tag `alice`).
    if (!hit && !tokenRe(value, 'i').test(out) && !tail.includes(value)) tail.push(value);
  }
  if (!tail.length) return out;
  const body = out.replace(/\s+$/, '');
  return body ? `${body}\n\n${tail.join(' ')}` : tail.join(' ');
}

/** Instagram `user_tags`. Positions centre by default; several tags spread vertically. */
export function instagramUserTags(tags: PostTag[], withPosition = true): { username: string; x?: number; y?: number }[] {
  const fit = tags.filter((t) => handleFits('instagram', t.handle)).slice(0, MAX_TAGS);
  return fit.map((t, i) => {
    if (!withPosition) return { username: t.handle };
    if (t.x !== undefined && t.y !== undefined) return { username: t.handle, x: t.x, y: t.y };
    const y = fit.length === 1 ? 0.5 : 0.3 + (0.4 * i) / (fit.length - 1);
    return { username: t.handle, x: 0.5, y: Math.round(y * 1000) / 1000 };
  });
}

/** UTF-8 byte length without TextEncoder/Buffer (runs on every runtime). */
export function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

export interface BlueskyMentionFacet {
  index: { byteStart: number; byteEnd: number };
  features: { $type: 'app.bsky.richtext.facet#mention'; did: string }[];
}

/**
 * Mention facets for every `@handle` in `text` whose DID is known. Offsets
 * are UTF-8 bytes, as the AT Protocol requires.
 */
export function blueskyMentionFacets(text: string, dids: Record<string, string>): BlueskyMentionFacet[] {
  const out: BlueskyMentionFacet[] = [];
  const re = /(^|[\s(])(@([A-Za-z0-9][A-Za-z0-9.\-]*[A-Za-z0-9]))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const did = dids[m[3].toLowerCase()];
    if (!did) continue;
    const start = utf8Length(text.slice(0, m.index + m[1].length));
    out.push({
      index: { byteStart: start, byteEnd: start + utf8Length(m[2]) },
      features: [{ $type: 'app.bsky.richtext.facet#mention', did }],
    });
  }
  return out;
}

/* ------------------------------ resolvers ------------------------------ */

/** A display name safe inside `[..|..]` and `@[..](..)` markup. */
function cleanName(name: string): string {
  return name.replace(/[[\]()|\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The slice of `fetch` the resolvers use (works with every runtime's fetch). */
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function getJson(fetchFn: FetchLike, url: string, init?: Parameters<FetchLike>[1]): Promise<any> {
  try {
    const r = await fetchFn(url, init);
    if (!r.ok) return null;
    return await r.json().catch(() => null);
  } catch {
    return null;
  }
}

/** Handle to DID through com.atproto.identity.resolveHandle; null when unknown. */
export async function resolveBlueskyDid(
  handle: string,
  fetchFn: FetchLike,
  service = 'https://public.api.bsky.app',
): Promise<string | null> {
  const h = blueskyHandle(handle);
  const j = await getJson(fetchFn, `${service.replace(/\/+$/, '')}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(h)}`);
  const did = typeof j?.did === 'string' ? j.did : '';
  return did.startsWith('did:') ? did : null;
}

/** DIDs for a plan's linkable tags, keyed by lowercased Bluesky handle. */
export async function resolveBlueskyDids(
  plan: MentionPlan,
  fetchFn: FetchLike,
  service?: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of plan.tags) {
    if (t.kind !== 'link') continue;
    const did = await resolveBlueskyDid(t.handle, fetchFn, service);
    if (did) out[blueskyHandle(t.handle)] = did;
  }
  return out;
}

/**
 * LinkedIn company page mention `@[Name](urn:li:organization:id)` from a
 * vanity name (linkedin.com/company/<vanity>) or an organization URN/id.
 * Null for people and unknown pages: those stay plain text.
 */
export async function resolveLinkedInOrg(
  handle: string,
  fetchFn: FetchLike,
  headers: Record<string, string>,
  api = 'https://api.linkedin.com',
): Promise<string | null> {
  const base = api.replace(/\/+$/, '');
  const id = handle.match(/^(?:urn:li:organization:)?(\d+)$/)?.[1];
  let org: { id?: unknown; localizedName?: unknown } | null = null;
  if (id) {
    org = await getJson(fetchFn, `${base}/rest/organizations/${id}`, { headers });
  } else {
    const j = await getJson(fetchFn, `${base}/rest/organizations?q=vanityName&vanityName=${encodeURIComponent(handle)}`, { headers });
    org = Array.isArray(j?.elements) ? j.elements[0] ?? null : null;
  }
  const orgId = String(org?.id ?? id ?? '');
  const name = String(org?.localizedName ?? '').trim();
  if (!/^\d+$/.test(orgId) || !name) return null;
  return `@[${cleanName(name)}](urn:li:organization:${orgId})`;
}

/** VK mention `[idN|Name]` / `[clubN|Name]` through the VK API; null when unknown. */
export async function resolveVkMention(
  handle: string,
  token: string,
  fetchFn: FetchLike,
  version = '5.131',
): Promise<string | null> {
  const call = async (method: string, params: Record<string, string>): Promise<any> => {
    const body = new URLSearchParams({ access_token: token, v: version, ...params }).toString();
    const j = await getJson(fetchFn, `https://api.vk.com/method/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    return j && !j.error ? j.response : null;
  };
  let type = '';
  let objectId = 0;
  const direct = handle.match(/^(id|club|public)(\d+)$/i);
  if (direct) {
    type = direct[1].toLowerCase() === 'id' ? 'user' : 'group';
    objectId = Number(direct[2]);
  } else {
    const hit = await call('utils.resolveScreenName', { screen_name: handle });
    type = String(hit?.type ?? '');
    objectId = Number(hit?.object_id ?? 0);
  }
  if (!objectId) return null;
  if (type === 'user') {
    const users = await call('users.get', { user_ids: String(objectId) });
    const u = Array.isArray(users) ? users[0] : null;
    const name = [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim() || handle;
    return `[id${objectId}|${cleanName(name)}]`;
  }
  if (type === 'group' || type === 'page' || type === 'event') {
    const got = await call('groups.getById', { group_id: String(objectId) });
    const list = Array.isArray(got) ? got : Array.isArray(got?.groups) ? got.groups : Array.isArray(got?.items) ? got.items : [];
    const name = String(list[0]?.name ?? '').trim() || handle;
    return `[club${objectId}|${cleanName(name)}]`;
  }
  return null;
}

/**
 * Discord user id for a tag: numeric ids pass through; names are looked up
 * among the guild's members (exact username, global or nick match).
 */
export async function resolveDiscordUserId(
  handle: string,
  botToken: string,
  guildId: string | null | undefined,
  fetchFn: FetchLike,
  api = 'https://discord.com/api/v10',
): Promise<string | null> {
  if (/^\d{5,25}$/.test(handle)) return handle;
  if (!guildId) return null;
  const list = await getJson(
    fetchFn,
    `${api.replace(/\/+$/, '')}/guilds/${encodeURIComponent(guildId)}/members/search?query=${encodeURIComponent(handle)}&limit=10`,
    { headers: { Authorization: `Bot ${botToken}` } },
  );
  if (!Array.isArray(list)) return null;
  const want = handle.toLowerCase();
  const hit = list.find((m: any) =>
    [m?.user?.username, m?.user?.global_name, m?.nick].some((n) => typeof n === 'string' && n.toLowerCase() === want),
  );
  const id = String(hit?.user?.id ?? '');
  return /^\d+$/.test(id) ? id : null;
}
