/**
 * TikTok API for Business adapter: Accounts API comments, profile/posts and
 * Business Messaging API conversations.
 *
 * Host: business-api.tiktok.com/open_api/v1.3
 * Auth: Access-Token header carrying the TikTok account access token.
 * Every response is HTTP 200 with a { code, message, data } envelope.
 */
import {
  businessMaxCount,
  businessRequest,
  BusinessApiError,
  businessScopesOf,
  listBusinessVideosPaged,
  type BusinessRequest,
} from '../tiktokBusiness';
import { MissingScope, RateLimited } from './http';
import { warn } from '../logger';
import type {
  Account,
  Capabilities,
  InboxAdapter,
  NormalizedComment,
  NormalizedConversation,
  NormalizedMessage,
  OwnPost,
  Page,
  SendResult,
} from './types';

const num = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

function isoFromSeconds(v: any): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  return new Date((n > 1e12 ? n : n * 1000)).toISOString();
}

function businessIdOf(account: Account): string {
  return String((account.metadata as any)?.businessId || account.externalId || '');
}

function scopesOf(account: Account): string[] {
  return businessScopesOf(account.metadata as Record<string, any> | undefined);
}

function wrapError(e: unknown, label: string, messaging = false): Error {
  if (e instanceof RateLimited) return e;
  if (e instanceof MissingScope) {
    if (messaging) {
      return new MissingScope(
        `${label}: TikTok Business messages are not available for this account. It needs a TikTok Business account with messaging access. Reconnect TikTok Business and allow the messaging permissions.`,
      );
    }
    return new MissingScope(`${label}: ${e.message}`);
  }
  if (e instanceof BusinessApiError) {
    if (e.code === 40104 || e.code === 40105) {
      if (messaging) {
        return new MissingScope(
          `${label}: TikTok Business messages are not available for this account. It needs a TikTok Business account with messaging access. Reconnect TikTok Business and allow the messaging permissions.`,
        );
      }
      return new Error('TikTok Business session expired, reconnect TikTok Business.');
    }
    if (e.code === 40130) {
      return new MissingScope(`${label}: TikTok Business permission missing (${e.message}). Reconnect TikTok Business and allow the permissions.`);
    }
    return new Error(`${label}: ${e.message}`);
  }
  return e instanceof Error ? e : new Error(String(e));
}

function req<T = any>(
  account: Account,
  path: string,
  opts: { method?: string; query?: BusinessRequest['query']; body?: unknown } = {},
): Promise<T> {
  return businessRequest<T>({
    token: account.token,
    path,
    method: opts.method,
    query: { business_id: businessIdOf(account), ...(opts.query ?? {}) },
    body: opts.body,
  });
}

type Participant = { externalId: string | null; name: string; avatar: string | null };
const participantCache = new Map<string, Participant>();

function participantOf(data: any, businessId: string): Participant {
  const list = Array.isArray(data?.participants) ? data.participants : [];
  const p =
    list.find((x: any) => String(x?.role) === 'PERSONAL_ACCOUNT' && String(x?.id ?? '') !== businessId) ??
    list.find((x: any) => String(x?.id ?? '') !== businessId) ??
    list[0];
  return {
    externalId: p?.id ? String(p.id) : null,
    name: String(p?.display_name || '').trim() || 'TikTok user',
    avatar: p?.profile_image ? String(p.profile_image) : null,
  };
}

function cacheParticipant(account: Account, convoId: string, p: Participant): Participant {
  if (participantCache.size > 5000) participantCache.clear();
  participantCache.set(`${account.id}:${convoId}`, p);
  return p;
}

async function participantFor(account: Account, convoId: string): Promise<Participant> {
  const key = `${account.id}:${convoId}`;
  const hit = participantCache.get(key);
  if (hit) return hit;
  try {
    const data = await req<any>(account, '/business/message/content/list/', {
      query: { conversation_id: convoId },
    });
    return cacheParticipant(account, convoId, participantOf(data, businessIdOf(account)));
  } catch (e) {
    warn(`tiktok_business conversation ${convoId.slice(0, 16)}: participant read failed (${String((e as any)?.message ?? e).slice(0, 100)})`);
    return { externalId: null, name: 'TikTok user', avatar: null };
  }
}

function messageText(m: any): string {
  if (m?.text && typeof m.text.body === 'string') return m.text.body;
  switch (String(m?.message_type ?? '')) {
    case 'SHARE_POST':
      return m?.share_post?.embed_url ? `Shared post: ${m.share_post.embed_url}` : '[shared post]';
    case 'IMAGE':
      return '[image]';
    case 'VIDEO':
      return '[video]';
    case 'STICKER':
      return '[sticker]';
    case 'EMOJI':
      return '[emoji]';
    case 'TEMPLATE':
      return String(m?.template?.title ?? '[message]');
    default:
      return '';
  }
}

function commentOf(raw: any, parentOverride: string | null): NormalizedComment | null {
  const id = String(raw?.comment_id ?? '');
  if (!id) return null;
  const username = String(raw?.username ?? '').trim();
  const display = String(raw?.display_name ?? '').trim();
  return {
    externalId: id,
    parentExternalId: parentOverride ?? (raw?.parent_comment_id ? String(raw.parent_comment_id) : null),
    authorName: display || (username ? `@${username}` : 'TikTok user'),
    authorAvatar: raw?.profile_image ? String(raw.profile_image) : null,
    body: typeof raw?.text === 'string' ? raw.text : '',
    createdAt: isoFromSeconds(raw?.create_time),
    isOwn: raw?.owner === true,
    authorExternalId: raw?.unique_identifier ? String(raw.unique_identifier) : raw?.user_id ? String(raw.user_id) : null,
    hidden: String(raw?.status ?? '').toUpperCase() === 'HIDDEN',
  };
}

function flattenComments(data: any): NormalizedComment[] {
  const out = new Map<string, NormalizedComment>();
  const rows = Array.isArray(data?.comments) ? data.comments : [];
  for (const c of rows) {
    const top = commentOf(c, null);
    if (!top) continue;
    out.set(top.externalId, top);
    for (const r of Array.isArray(c?.reply_list) ? c.reply_list : []) {
      const reply = commentOf(r, top.externalId);
      if (reply) out.set(reply.externalId, reply);
    }
  }
  return [...out.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export const tiktokBusiness: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: true, comments: true, hideComment: true, deleteComment: false };
  },

  startUnavailable: 'TikTok only lets a business reply after the person messages it first.',

  async listConversations(account): Promise<Page<NormalizedConversation>> {
    const businessId = businessIdOf(account);
    const pages: any[] = [];
    for (const type of ['SINGLE', 'STRANGER']) {
      try {
        pages.push(
          await req<any>(account, '/business/message/conversation/list/', {
            query: { conversation_type: type, limit: 100 },
          }),
        );
      } catch (e) {
        if (type === 'SINGLE') {
          throw wrapError(e, 'TikTok Business messages', true);
        }
      }
    }
    const seen = new Map<string, any>();
    for (const page of pages) {
      for (const c of Array.isArray(page?.conversations) ? page.conversations : []) {
        const id = String(c?.conversation_id ?? '');
        if (!id) continue;
        const prev = seen.get(id);
        if (!prev || Number(c?.update_time ?? 0) > Number(prev?.update_time ?? 0)) seen.set(id, c);
      }
    }
    const sorted = [...seen.values()]
      .sort((a, b) => Number(b?.update_time ?? 0) - Number(a?.update_time ?? 0))
      .slice(0, 50);
    const items: NormalizedConversation[] = [];
    for (const c of sorted) {
      const id = String(c.conversation_id);
      const p = await participantFor(account, id);
      items.push({
        externalId: id,
        participantExternalId: p.externalId,
        participantName: p.name,
        participantAvatar: p.avatar,
        lastMessageAt: isoFromSeconds(c.update_time),
        unreadCount: 0,
      });
    }
    return { items, cursor: null };
  },

  async listMessages(account, conversationId): Promise<Page<NormalizedMessage>> {
    try {
      const data = await req<any>(account, '/business/message/content/list/', {
        query: { conversation_id: conversationId },
      });
      const businessId = businessIdOf(account);
      const username = String((account.metadata as any)?.username ?? '');
      cacheParticipant(account, conversationId, participantOf(data, businessId));
      const items: NormalizedMessage[] = (Array.isArray(data?.messages) ? data.messages : [])
        .map((m: any): NormalizedMessage => {
          const role = String(m?.from_user?.role ?? '');
          const fromId = String(m?.from_user?.id ?? '');
          const out = role === 'BUSINESS_ACCOUNT' || fromId === businessId || (!!username && String(m?.sender ?? '') === username);
          return {
            externalId: String(m?.message_id ?? ''),
            direction: out ? 'out' : 'in',
            body: messageText(m),
            attachments: [],
            sentAt: isoFromSeconds(m?.timestamp),
          };
        })
        .filter((m: NormalizedMessage) => m.externalId);
      items.sort((a, b) => a.sentAt.localeCompare(b.sentAt));
      return { items, cursor: null };
    } catch (e) {
      throw wrapError(e, 'TikTok Business messages', true);
    }
  },

  async sendMessage(account, conversationId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('TikTok Business message is empty.');
    if (text.length > 6000) throw new Error('TikTok Business messages are limited to 6000 characters.');
    try {
      const data = await req<any>(account, '/business/message/send/', {
        method: 'POST',
        body: {
          business_id: businessIdOf(account),
          recipient_type: 'CONVERSATION',
          recipient: conversationId,
          message_type: 'TEXT',
          text: { body: text },
        },
      });
      return {
        externalId: String(data?.message?.message_id ?? ''),
        sentAt: new Date().toISOString(),
      };
    } catch (e) {
      throw wrapError(e, 'TikTok Business message', true);
    }
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    try {
      const data = await req<any>(account, '/business/comment/list/', {
        query: {
          video_id: postId,
          include_replies: true,
          status: 'ALL',
          sort_field: 'create_time',
          sort_order: 'asc',
          max_count: businessMaxCount(30),
          cursor: cursor ?? undefined,
        },
      });
      const next = data?.has_more && data?.cursor != null && String(data.cursor) !== String(cursor ?? '')
        ? String(data.cursor)
        : null;
      return { items: flattenComments(data), cursor: next };
    } catch (e) {
      throw wrapError(e, 'TikTok Business comments');
    }
  },

  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const scopes = scopesOf(account);
    const data = await listBusinessVideosPaged(account.token, businessIdOf(account), scopes, limit);
    const clickSum = (v: any): number =>
      num(v?.website_clicks) + num(v?.email_clicks) + num(v?.phone_number_clicks) +
      num(v?.address_clicks) + num(v?.app_download_clicks);
    return (Array.isArray(data?.videos) ? data.videos : []).map((v: any): OwnPost => ({
      externalId: String(v?.item_id ?? ''),
      commentCount: num(v?.comments),
      url: v?.share_url ? String(v.share_url) : null,
      text: v?.caption ? String(v.caption).slice(0, 400) : null,
      thumbnail: v?.thumbnail_url ? String(v.thumbnail_url) : null,
      postedAt: isoFromSeconds(v?.create_time),
      mediaKind: String(v?.media_type ?? '').toUpperCase() === 'PHOTO' ? 'image' : 'video',
    })).filter((p) => p.externalId);
  },

  async replyToComment(account, commentId, content, postId): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('TikTok Business reply is empty.');
    if (!postId) throw new Error('TikTok Business comment is missing its video, refresh the comments.');
    try {
      const data = await req<any>(account, '/business/comment/reply/create/', {
        method: 'POST',
        body: {
          business_id: businessIdOf(account),
          video_id: String(postId),
          comment_id: commentId,
          text,
        },
      });
      return {
        externalId: String(data?.comment_id ?? ''),
        sentAt: new Date().toISOString(),
      };
    } catch (e) {
      throw wrapError(e, 'TikTok Business reply');
    }
  },

  async setCommentHidden(account, commentId, hide, postId): Promise<void> {
    if (!postId) throw new Error('TikTok Business comment is missing its video, refresh the comments.');
    try {
      await req(account, '/business/comment/hide/', {
        method: 'POST',
        body: {
          business_id: businessIdOf(account),
          video_id: String(postId),
          comment_id: commentId,
          action: hide ? 'HIDE' : 'UNHIDE',
        },
      });
    } catch (e) {
      throw wrapError(e, 'TikTok Business comment moderation');
    }
  },
};
