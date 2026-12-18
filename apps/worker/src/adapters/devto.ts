/**
 * DEV (dev.to, Forem API) adapter: comments, read only.
 *   Articles: GET /api/articles/me/published (api-key header)
 *   Comments: GET /api/comments?a_id=<article id> (threaded, `children`)
 *   Docs:     https://developers.forem.com/api/v1
 * The Forem API has no endpoint that writes a comment, so replies are off
 * with that reason everywhere (inbox, auto-replies, MCP).
 */
import { httpJson, MissingScope, withParams } from './http';
import { isoDate, plainText, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, OwnPost,
} from './types';

const API = 'https://dev.to/api';

export const DEVTO_NO_REPLY =
  'DEV has no API for writing comments, so answer this one on dev.to.';

function devError(label: string, data: any, status: number): Error {
  const msg = typeof data?.error === 'string' && data.error ? data.error : `request failed (${status})`;
  if (status === 401) {
    return new MissingScope(`${label}: DEV did not accept the API key. Create a new key at dev.to, Settings, Extensions, and reconnect.`);
  }
  return new Error(`${label}: ${msg}`);
}

/** Flatten one comment tree (each node carries `children`). */
export function flattenDevComments(
  nodes: any[],
  account: Account,
  parent: string | null = null,
  out: NormalizedComment[] = [],
): NormalizedComment[] {
  const me = String(account.metadata?.username ?? account.displayId ?? '').replace(/^@/, '').toLowerCase();
  for (const n of Array.isArray(nodes) ? nodes : []) {
    const id = String(n?.id_code ?? n?.id ?? '');
    if (!id) continue;
    const user = n?.user ?? {};
    out.push({
      externalId: id,
      parentExternalId: parent,
      authorName: String(user?.name ?? user?.username ?? '').trim() || 'DEV member',
      authorAvatar: user?.profile_image_90 ?? user?.profile_image ?? null,
      body: plainText(n?.body_html ?? '') ?? '',
      createdAt: isoDate(n?.created_at) ?? new Date().toISOString(),
      isOwn: !!me && String(user?.username ?? '').toLowerCase() === me,
    });
    flattenDevComments(n?.children ?? [], account, id, out);
  }
  return out;
}

function noMessaging(): never {
  throw new Error('DEV has no direct messages, comments only.');
}

export const devto: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: true, hideComment: false, deleteComment: false };
  },

  replyUnavailable: DEVTO_NO_REPLY,

  async listConversations(): Promise<Page<NormalizedConversation>> { noMessaging(); },
  async listMessages(): Promise<Page<NormalizedMessage>> { noMessaging(); },
  async sendMessage(): Promise<SendResult> { noMessaging(); },

  async listComments(account, postId): Promise<Page<NormalizedComment>> {
    const r = await httpJson({
      provider: 'devto',
      url: withParams(`${API}/comments`, { a_id: postId }),
      headers: { 'api-key': account.token },
    });
    if (r.status === 404) return { items: [], cursor: null };
    if (r.status !== 200) throw devError('DEV comments', r.data, r.status);
    return { items: flattenDevComments(Array.isArray(r.data) ? r.data : [], account), cursor: null };
  },

  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const r = await httpJson({
      provider: 'devto',
      url: withParams(`${API}/articles/me/published`, { per_page: Math.min(100, Math.max(1, limit)) }),
      headers: { 'api-key': account.token },
    });
    if (r.status !== 200) throw devError('DEV articles', r.data, r.status);
    return (Array.isArray(r.data) ? r.data : [])
      .filter((a: any) => a?.id)
      .map((a: any) => ({
        externalId: String(a.id),
        commentCount: Math.max(0, Number(a?.comments_count ?? 0)),
        url: a?.url ?? null,
        text: previewText(a?.title ?? a?.description ?? null),
        thumbnail: a?.cover_image ?? a?.social_image ?? null,
        postedAt: isoDate(a?.published_at ?? a?.published_timestamp),
        mediaKind: a?.cover_image ? 'image' : 'text',
      }));
  },

  async replyToComment(): Promise<SendResult> {
    throw new Error(DEVTO_NO_REPLY);
  },
};
