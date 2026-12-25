/**
 * Instagram adapter — business DM + comments through the Instagram Platform
 * API with Instagram Login (official endpoints). Token = Instagram user access
 * token in Vault (`instagram_business_basic`,
 * `instagram_business_content_publish`, `instagram_business_manage_comments`,
 * `instagram_business_manage_messages`).
 *   Overview:      https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login
 *   Messaging:     GET /<IG_ID>/conversations, POST /<IG_ID>/messages
 *   Comments:      GET /<MEDIA_ID>/comments, POST /<COMMENT_ID>/replies
 */
import { httpJson, withParams } from './http';
import { attachmentType, attachmentUrls, isoTime, metaError } from './graph';
import { isoDate, mediaKind, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, DirectResult, MentionPage,
} from './types';

const GRAPH = 'https://graph.instagram.com/v27.0';

// `/me` returns the app-scoped id, but participants and message senders carry
// the professional account id (`user_id`). Without both we mistake our own
// account for the other side of every thread.
const selfCache = new Map<string, { ids: string[]; at: number }>();
const SELF_TTL_MS = 10 * 60 * 1000;

async function selfIds(account: Account): Promise<string[]> {
  const cached = selfCache.get(account.externalId);
  if (cached && Date.now() - cached.at < SELF_TTL_MS) return cached.ids;
  const ids = [String(account.externalId)];
  const r = await httpJson({
    provider: 'instagram',
    url: withParams(`${GRAPH}/me`, { fields: 'id,user_id,username' }),
    headers: { Authorization: `Bearer ${account.token}` },
  });
  if ((r.status === 200 || r.status === 201) && r.data?.user_id) {
    ids.push(String(r.data.user_id));
    selfCache.set(account.externalId, { ids, at: Date.now() });
  }
  return ids;
}

// Instagram never puts a picture on comments or conversation participants, so
// look each person up once (User Profile API, `profile_pic`) and reuse it for
// a few hours. Meta only answers for people who interacted with the account;
// anything else stays null and the inbox shows their initial.
const picCache = new Map<string, { url: string | null; at: number }>();
const PIC_TTL_MS = 6 * 60 * 60 * 1000;

async function profilePic(account: Account, igsid: string | null | undefined): Promise<string | null> {
  if (!igsid) return null;
  const key = `${account.externalId}:${igsid}`;
  const hit = picCache.get(key);
  if (hit && Date.now() - hit.at < PIC_TTL_MS) return hit.url;
  let url: string | null = null;
  try {
    const r = await httpJson({
      provider: 'instagram',
      url: withParams(`${GRAPH}/${igsid}`, { fields: 'profile_pic' }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if ((r.status === 200 || r.status === 201) && typeof r.data?.profile_pic === 'string') url = r.data.profile_pic;
  } catch {
    url = null;
  }
  picCache.set(key, { url, at: Date.now() });
  return url;
}

export const instagram: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: true, comments: true, hideComment: true, deleteComment: true };
  },

  async listConversations(account, cursor): Promise<Page<NormalizedConversation>> {
    // Only the documented fields: unread_count/snippet/message_count are
    // Messenger-only and make this edge fail with #100.
    const url = withParams(`${GRAPH}/${account.externalId}/conversations`, {
      platform: 'instagram',
      fields: 'id,updated_time,participants{id,username}',
      limit: 25,
      after: cursor ?? undefined,
    });
    const r = await httpJson({ url, provider: 'instagram', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram messages', r.data, r.status);
    const self = await selfIds(account);
    const items: NormalizedConversation[] = await Promise.all((r.data?.data ?? []).map(async (c: any): Promise<NormalizedConversation> => {
      const other = (c?.participants?.data ?? []).find(
        (p: any) => !self.includes(String(p?.id ?? '')),
      );
      const handle = other?.username ? `@${String(other.username).replace(/^@/, '')}` : null;
      return {
        externalId: String(c.id),
        participantExternalId: other?.id ? String(other.id) : null,
        participantName: handle ?? 'Instagram user',
        participantAvatar: await profilePic(account, other?.id ? String(other.id) : null),
        lastMessageAt: isoTime(c?.updated_time ?? new Date().toISOString()),
        // Derived from inbound/outbound rows by the sync engine.
        unreadCount: 0,
      };
    }));
    return { items, cursor: r.data?.paging?.cursors?.after ?? null };
  },

  async listMessages(account, conversationId, cursor): Promise<Page<NormalizedMessage>> {
    const url = withParams(`${GRAPH}/${conversationId}/messages`, {
      fields: 'id,created_time,from{id,username},message,attachments',
      limit: 50,
      after: cursor ?? undefined,
    });
    const r = await httpJson({ url, provider: 'instagram', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram thread', r.data, r.status);
    const self = await selfIds(account);
    const items: NormalizedMessage[] = (r.data?.data ?? [])
      .map((m: any): NormalizedMessage => ({
        externalId: String(m.id),
        direction: self.includes(String(m?.from?.id ?? '')) ? 'out' : 'in',
        body: typeof m.message === 'string' ? m.message : '',
        attachments: attachmentUrls(m.attachments),
        sentAt: isoTime(m?.created_time ?? new Date().toISOString()),
      }))
      .reverse();
    return { items, cursor: r.data?.paging?.cursors?.after ?? null };
  },

  async sendMessage(account, _conversationId, content, recipientId): Promise<SendResult> {
    // Instagram Send API is recipient-scoped (IGSID), never conversation id.
    if (!recipientId) {
      throw new Error(
        'Instagram send: this conversation has no Instagram user id yet — run a sync and try again.',
      );
    }
    const attach = content.attachmentUrls?.[0];
    const body: Record<string, unknown> = {
      recipient: { id: String(recipientId) },
      message: {
        text: content.text,
        ...(attach ? { attachment: { type: attachmentType(attach), payload: { url: attach } } } : {}),
      },
    };
    const r = await httpJson({
      provider: 'instagram',
      method: 'POST',
      url: `${GRAPH}/${account.externalId}/messages`,
      headers: { Authorization: `Bearer ${account.token}` },
      body,
    });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram send', r.data, r.status);
    return { externalId: String(r.data?.message_id ?? ''), sentAt: new Date().toISOString() };
  },

  /** Private reply: one DM per comment, within 7 days of it. The thread
   *  shows up in the inbox on the next sweep. */
  async messageCommenter(account, comment, content): Promise<DirectResult> {
    const r = await httpJson({
      provider: 'instagram',
      method: 'POST',
      url: `${GRAPH}/${account.externalId}/messages`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: { recipient: { comment_id: comment.externalId }, message: { text: content.text } },
    });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram private reply', r.data, r.status);
    return { externalId: String(r.data?.message_id ?? ''), sentAt: new Date().toISOString(), conversation: null };
  },

  startUnavailable:
    'Instagram only lets a business message people who wrote to it first. Reply to their comment privately instead.',

  /** Posts other accounts tagged this account in. */
  async listMentions(account, sinceId): Promise<MentionPage> {
    const r = await httpJson({
      provider: 'instagram',
      url: withParams(`${GRAPH}/${account.externalId}/tags`, {
        fields: 'id,caption,timestamp,permalink,username',
        limit: 25,
      }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (r.status !== 200) throw metaError('Instagram mentions', r.data, r.status);
    const all = (Array.isArray(r.data?.data) ? r.data.data : []) as any[];
    const at = (m: any) => isoTime(m?.timestamp) ?? '';
    const items = all
      .filter((m) => m?.id && (!sinceId || at(m) > sinceId))
      .map((m) => ({
        externalId: String(m.id),
        parentExternalId: null,
        postId: String(m.id),
        url: m.permalink ?? null,
        authorName: m.username ? `@${m.username}` : 'Instagram user',
        authorAvatar: null,
        authorExternalId: null,
        body: String(m.caption ?? ''),
        createdAt: at(m) || new Date().toISOString(),
      }));
    const newest = all.map(at).filter(Boolean).sort().pop() ?? null;
    return { items, newestId: newest && (!sinceId || newest > sinceId) ? newest : sinceId };
  },

  mentionReplyUnavailable: 'Instagram does not let apps comment on other people\u2019s posts. Open it in Instagram to answer.',

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    const url = withParams(`${GRAPH}/${postId}/comments`, {
      // Graph paging for this edge uses `after` like the rest; keep one
      // canonical cursor path to avoid double-counting params.
      fields: 'id,text,timestamp,username,from{id,username},hidden,replies{id,text,timestamp,username,from{id,username},hidden}',
      limit: 50,
      after: cursor ?? undefined,
    });
    const r = await httpJson({ url, provider: 'instagram', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram comments', r.data, r.status);
    const mine = String(account.displayId ?? '').replace(/^@/, '').toLowerCase();
    const authorOf = (c: any): { name: string; username: string; id: string | null } => {
      const username = String(c?.from?.username ?? c?.username ?? '').replace(/^@/, '').trim();
      const id = c?.from?.id ? String(c.from.id) : null;
      return {
        name: username ? `@${username}` : 'Instagram user',
        username: username.toLowerCase(),
        id,
      };
    };
    const items: NormalizedComment[] = [];
    for (const c of r.data?.data ?? []) {
      const author = authorOf(c);
      items.push({
        externalId: String(c.id),
        parentExternalId: null,
        authorName: author.name,
        authorAvatar: await profilePic(account, author.id),
        authorExternalId: author.id,
        body: typeof c.text === 'string' ? c.text : '',
        createdAt: isoTime(c?.timestamp ?? new Date().toISOString()),
        isOwn: !!mine && author.username === mine,
      });
      for (const rep of Array.isArray(c?.replies?.data) ? c.replies.data : []) {
        const replyAuthor = authorOf(rep);
        items.push({
          externalId: String(rep.id),
          parentExternalId: String(c.id),
          authorName: replyAuthor.name,
          authorAvatar: await profilePic(account, replyAuthor.id),
          authorExternalId: replyAuthor.id,
          body: typeof rep.text === 'string' ? rep.text : '',
          createdAt: isoTime(rep?.timestamp ?? new Date().toISOString()),
          isOwn: !!mine && replyAuthor.username === mine,
        });
      }
    }
    return { items, cursor: r.data?.paging?.cursors?.after ?? null };
  },

  /** Newest media (including posts published outside Sosial), so their
   *  comment threads enter the inbox too. Caption/permalink/thumbnail ride
   *  along on the same read for the post strip in the inbox. */
  async listOwnPosts(account, limit) {
    const url = withParams(`${GRAPH}/${account.externalId}/media`, {
      fields: 'id,comments_count,timestamp,caption,permalink,media_type,media_url,thumbnail_url',
      limit: Math.max(1, Math.min(limit, 50)),
    });
    const r = await httpJson({ url, provider: 'instagram', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram media', r.data, r.status);
    return (r.data?.data ?? []).map((m: any) => ({
      externalId: String(m.id),
      commentCount: Number(m?.comments_count ?? 0),
      url: m?.permalink ?? null,
      text: previewText(m?.caption),
      // Reels expose a poster frame; single images expose the file itself.
      thumbnail: m?.thumbnail_url ?? m?.media_url ?? null,
      postedAt: isoDate(m?.timestamp),
      mediaKind: mediaKind(m?.media_type),
    }));
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const r = await httpJson({
      provider: 'instagram',
      method: 'POST',
      url: `${GRAPH}/${commentId}/replies`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: { message: content.text },
    });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram reply', r.data, r.status);
    return { externalId: String(r.data?.id ?? ''), sentAt: new Date().toISOString() };
  },
};

export const instagramCommentExtras = {
  async hide(account: Account, commentId: string): Promise<void> {
    const r = await httpJson({
      provider: 'instagram',
      method: 'POST',
      url: `${GRAPH}/${commentId}`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: { hide: true },
    });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram hide', r.data, r.status);
  },
  async unhide(account: Account, commentId: string): Promise<void> {
    const r = await httpJson({
      provider: 'instagram',
      method: 'POST',
      url: `${GRAPH}/${commentId}`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: { hide: false },
    });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram unhide', r.data, r.status);
  },
  async remove(account: Account, commentId: string): Promise<void> {
    const r = await httpJson({
      provider: 'instagram',
      method: 'DELETE',
      url: `${GRAPH}/${commentId}`,
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (r.status !== 200 && r.status !== 201) throw metaError('Instagram delete', r.data, r.status);
  },
};
