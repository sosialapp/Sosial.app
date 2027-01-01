/**
 * LinkedIn adapter: Company Page comments only (p228). LinkedIn gives apps no
 * messaging API, and comments on a member's own posts need a scope LinkedIn
 * grants to select partners only, so comments sync when the channel posts as
 * a Company Page (metadata.liOrgId), through the Community Management API the
 * app already uses to post as the Page. Needs r/w_organization_social_feed:
 * logins made without them (all before the fix of 2026-12-30) are asked to
 * reconnect, see lacksCommentScope.
 *
 * Official endpoints (versioned REST, LinkedIn-Version via liFetch):
 *   Comments: GET  /rest/socialActions/{postUrn}/comments
 *   Replies:  GET  /rest/socialActions/{commentUrn}/comments
 *   Reply:    POST /rest/socialActions/{commentUrn}/comments
 *             { actor: urn:li:organization:{id}, object, message:{text}, parentComment }
 *   Docs:     https://learn.microsoft.com/linkedin/marketing/community-management/shares/comments-api
 *
 * Comments carry URNs, not names. The `actor~` projection asks LinkedIn for
 * the commenter's name; when LinkedIn refuses it the read goes on without it
 * and the person shows as "LinkedIn member".
 */
import { liFetch } from '../liVersion';
import { warn } from '../logger';
import { MissingScope } from './http';
import { isoDate, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, OwnPost,
} from './types';

const API = 'https://api.linkedin.com/rest';
/** LinkedIn's cap on a comment. */
export const LI_COMMENT_MAX = 1250;
/** Comments whose replies are fetched per read (one call each). */
const MAX_REPLY_EXPANSIONS = 10;
const NAMES = 'projection=(elements*(*,actor~(localizedFirstName,localizedLastName,localizedName)))';

/** Whether LinkedIn accepts the name projection; learnt on the first read. */
let namesOk: boolean | null = null;

function orgOf(account: Account): string | null {
  const id = String((account.metadata as any)?.liOrgId ?? '').trim();
  return id ? `urn:li:organization:${id}` : null;
}

/** urn:li:comment:(urn:li:activity:1,2) → urn:li:activity:1, the post it sits on. */
export function commentObject(commentUrn: string): string | null {
  const m = /^urn:li:comment:\((urn:li:[a-zA-Z]+:[^,]+),[^)]+\)$/.exec(commentUrn);
  return m ? m[1] : null;
}

/** A URN for a web address. A comment URN has brackets, which encodeURIComponent
 *  leaves alone and LinkedIn refuses ("Syntax exception in path variables"). */
export function urnPath(urn: string): string {
  return encodeURIComponent(urn).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function liError(label: string, data: any, status: number): Error {
  const message = String(data?.message ?? `request failed (${status})`);
  if (status === 401) return new Error(`${label}: LinkedIn session expired, reconnect LinkedIn.`);
  // Here the login has the scope (or it can't be told), so a 403 is about this
  // post (one published as the member, not the Page, refuses too): the sweep
  // skips it and goes on.
  if (status === 403) {
    return new Error(`${label}: LinkedIn refused it (${message}). Reading and replying needs you to be an admin of the Page that posted it.`);
  }
  if (status === 404) return new Error(`${label}: LinkedIn can't find that post or comment any more.`);
  if (status === 429) return new Error(`${label}: LinkedIn rate limit hit, the next sweep tries again.`);
  return new Error(`${label}: ${message}`);
}

/** The token last seen WITH the comments scope, so refused posts don't ask again. */
let scopeOkFor: string | null = null;

/** LinkedIn answers a login without the comments scope and a single post it
 *  won't open with the same 403, so ask it which scopes the token has. False
 *  when it can't be told (a customer's own LinkedIn app): the refusal then
 *  counts for that post only. */
async function lacksCommentScope(token: string): Promise<boolean> {
  const id = (process.env.LI_CLIENT_ID ?? '').trim();
  const secret = (process.env.LI_CLIENT_SECRET ?? '').trim();
  if (!id || !secret || token === scopeOkFor) return false;
  try {
    const r = await fetch('https://www.linkedin.com/oauth/v2/introspectToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: id, client_secret: secret, token }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await r.json().catch(() => null)) as { active?: unknown; scope?: unknown } | null;
    if (!r.ok || j?.active !== true || typeof j.scope !== 'string') {
      warn(`LinkedIn comments refused, permission check unclear (${r.status}, active ${String(j?.active)})`);
      return false;
    }
    if (!j.scope.split(/[\s,]+/).includes('r_organization_social_feed')) return true;
    scopeOkFor = token;
    warn('LinkedIn comments refused although the login has the permission');
    return false;
  } catch {
    return false;
  }
}

function headers(account: Account, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${account.token}`,
    'X-Restli-Protocol-Version': '2.0.0',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

/** A member's or a Page's name from the `actor~` projection, when LinkedIn sent it. */
function nameOf(raw: any): string | null {
  const a = raw?.['actor~'];
  if (!a) return null;
  if (typeof a.localizedName === 'string' && a.localizedName) return a.localizedName;
  const name = [a.localizedFirstName, a.localizedLastName].filter((x) => typeof x === 'string' && x).join(' ');
  return name || null;
}

/** One comment element, normalized. `ownOrg` marks the Page's own comments. */
export function toComment(raw: any, ownOrg: string | null, ownName: string): NormalizedComment | null {
  const object = String(raw?.object ?? '');
  const id = String(raw?.id ?? '');
  const urn = String(raw?.commentUrn ?? (object && id ? `urn:li:comment:(${object},${id})` : ''));
  if (!urn) return null;
  const actor = String(raw?.actor ?? '');
  const own = !!ownOrg && actor === ownOrg;
  const t = Number(raw?.created?.time);
  return {
    externalId: urn,
    parentExternalId: raw?.parentComment ? String(raw.parentComment) : null,
    authorName: own ? ownName : nameOf(raw) ?? (actor.startsWith('urn:li:organization') ? 'A LinkedIn Page' : 'LinkedIn member'),
    authorAvatar: null,
    body: typeof raw?.message?.text === 'string' ? raw.message.text : '',
    createdAt: Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : new Date().toISOString(),
    isOwn: own,
  };
}

/** GET comments under a post or a comment, with names when LinkedIn allows the projection. */
async function readComments(account: Account, target: string): Promise<any[]> {
  const base = `${API}/socialActions/${urnPath(target)}/comments`;
  if (namesOk !== false) {
    const r = await liFetch(`${base}?${NAMES}`, { headers: headers(account) });
    const data = await r.json().catch(() => null);
    if (r.ok) {
      namesOk = true;
      return Array.isArray(data?.elements) ? data.elements : [];
    }
    // Only a refused projection falls back; anything else is a real error.
    if (r.status !== 400 && r.status !== 403) throw liError('LinkedIn comments', data, r.status);
  }
  const r = await liFetch(base, { headers: headers(account) });
  const data = await r.json().catch(() => null);
  if (r.status === 403 && (await lacksCommentScope(account.token))) {
    throw new MissingScope('LinkedIn comments: this login has no permission for comments. Reconnect LinkedIn and allow every permission.');
  }
  if (!r.ok) throw liError('LinkedIn comments', data, r.status);
  // The plain read worked where the named one didn't: it was the projection
  // LinkedIn refused, not this post, so stop asking for names.
  namesOk = false;
  return Array.isArray(data?.elements) ? data.elements : [];
}

/** LinkedIn's "little text": @[Name](urn:...) mentions become the name, escapes drop. */
export function plainCommentary(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  return previewText(text.replace(/@\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\\([\\|{}@\[\]()<>#*_~])/g, '$1'));
}

function postKind(p: any): string {
  const c = p?.content ?? {};
  if (c.multiImage) return 'carousel';
  const media = String(c.media?.id ?? '');
  if (media.startsWith('urn:li:video')) return 'video';
  if (media.startsWith('urn:li:image')) return 'image';
  return 'text';
}

/** Comment counts for several posts in one call (Social Actions batch get).
 *  aggregatedTotalComments counts replies too, so a new reply moves it. */
async function commentCounts(account: Account, urns: string[]): Promise<Map<string, number> | null> {
  if (!urns.length) return new Map();
  const ids = `List(${urns.map(encodeURIComponent).join(',')})`;
  const r = await liFetch(`${API}/socialActions?ids=${ids}`, { headers: headers(account) });
  if (!r.ok) return null;
  const data = await r.json().catch(() => null);
  const out = new Map<string, number>();
  for (const [urn, v] of Object.entries<any>(data?.results ?? {})) {
    const n = Number(v?.commentsSummary?.aggregatedTotalComments ?? v?.commentsSummary?.totalFirstLevelComments);
    if (Number.isFinite(n)) out.set(urn, n);
  }
  return out;
}

function noMessaging(): never {
  throw new Error('LinkedIn has no messaging API for apps, Page comments only.');
}

export const linkedin: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: true, hideComment: false, deleteComment: false };
  },

  async listConversations(): Promise<Page<NormalizedConversation>> {
    noMessaging();
  },

  async listMessages(): Promise<Page<NormalizedMessage>> {
    noMessaging();
  },

  async sendMessage(): Promise<SendResult> {
    noMessaging();
  },

  async listComments(account, postId): Promise<Page<NormalizedComment>> {
    const org = orgOf(account);
    if (!org) {
      throw new MissingScope('LinkedIn comments come in when this channel posts as a Company Page. Pick your Page in Connect.');
    }
    if (!postId.startsWith('urn:li:')) return { items: [], cursor: null };
    const ownName = account.displayId || 'Your Page';
    const top = await readComments(account, postId);
    const items: NormalizedComment[] = [];
    const expand: string[] = [];
    for (const raw of top) {
      const c = toComment(raw, org, ownName);
      if (!c) continue;
      items.push(c);
      // Replies live one level down; only comments that say they have some are read.
      const replies = Number(raw?.commentsSummary?.totalFirstLevelComments ?? raw?.commentsSummary?.aggregatedTotalComments ?? 0);
      if (replies > 0) expand.push(c.externalId);
    }
    for (const parent of expand.slice(0, MAX_REPLY_EXPANSIONS)) {
      try {
        for (const raw of await readComments(account, parent)) {
          const c = toComment(raw, org, ownName);
          if (c) items.push({ ...c, parentExternalId: c.parentExternalId ?? parent });
        }
      } catch {
        /* one unreadable reply branch must not lose the rest of the post */
      }
    }
    return { items, cursor: null };
  },

  /** The Page's newest posts, including ones made on LinkedIn itself, so their
   *  comments reach the inbox too. Counts come from one batch read; when
   *  LinkedIn refuses it every post counts as "may have comments" and the
   *  sweep reads them on its age-based cadence instead. */
  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const org = orgOf(account);
    if (!org) return [];
    const count = Math.max(1, Math.min(limit, 50));
    const r = await liFetch(
      `${API}/posts?author=${encodeURIComponent(org)}&q=author&count=${count}&sortBy=LAST_MODIFIED`,
      { headers: headers(account) },
    );
    const data = await r.json().catch(() => null);
    if (!r.ok) throw liError('LinkedIn Page posts', data, r.status);
    const posts = (Array.isArray(data?.elements) ? data.elements : [])
      .filter((p: any) => typeof p?.id === 'string' && p.id.startsWith('urn:li:') && (p.lifecycleState ?? 'PUBLISHED') === 'PUBLISHED');
    let counts: Map<string, number> | null = null;
    try {
      counts = await commentCounts(account, posts.map((p: any) => p.id));
    } catch {
      counts = null;
    }
    return posts.map((p: any) => ({
      externalId: p.id,
      commentCount: counts ? counts.get(p.id) ?? 0 : 1,
      url: `https://www.linkedin.com/feed/update/${p.id}/`,
      text: plainCommentary(p.commentary) ?? previewText(p?.content?.article?.title),
      thumbnail: null,
      postedAt: isoDate(p.publishedAt ?? p.createdAt),
      mediaKind: postKind(p),
    }));
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const org = orgOf(account);
    if (!org) throw new Error('Replies on LinkedIn go out as your Company Page. Pick your Page in Connect.');
    const object = commentObject(commentId);
    if (!object) throw new Error('That is not a LinkedIn comment, so it cannot get a reply.');
    const text = content.text.trim().slice(0, LI_COMMENT_MAX);
    if (!text) throw new Error('Write a reply first.');
    const r = await liFetch(`${API}/socialActions/${urnPath(commentId)}/comments`, {
      method: 'POST',
      headers: headers(account, true),
      body: JSON.stringify({ actor: org, object, message: { text }, parentComment: commentId }),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw liError('LinkedIn reply', data, r.status);
    const id = r.headers.get('x-restli-id') ?? String(data?.id ?? '');
    const urn = String(data?.commentUrn ?? (id ? `urn:li:comment:(${object},${id})` : ''));
    const t = Number(data?.created?.time);
    return { externalId: urn, sentAt: Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : new Date().toISOString() };
  },
};

/** The public page of a LinkedIn post: publishing hands back only its URN. */
export function liPostUrl(urn: string): string | null {
  return /^urn:li:(share|ugcPost|activity):\d+$/.test(urn) ? `https://www.linkedin.com/feed/update/${urn}/` : null;
}
