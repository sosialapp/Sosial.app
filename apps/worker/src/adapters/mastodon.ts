/**
 * Mastodon adapter — instance-scoped API; base URL comes from the
 * channel's instance_url (every user's instance differs).
 *   Conversations: https://docs.joinmastodon.org/methods/conversations/
 *   Notifications: https://docs.joinmastodon.org/methods/notifications
 *   Thread context:https://docs.joinmastodon.org/methods/statuses/
 * Scopes: read:notifications read:statuses write:statuses write:conversations
 */
import { httpJson, httpError, withParams } from './http';
import { isoDate, mediaKind, plainText, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, DirectResult, MentionPage, OwnPost,
} from './types';

export function normalizeInstance(instanceUrl: string | null): string {
  const host = String(instanceUrl ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/+$/, '').split('/')[0].split('?')[0];
  if (!host || /\s/.test(host)) throw new Error('Mastodon channel has no instance, reconnect the channel.');
  return `https://${host}`;
}

/** Mastodon content is HTML: keep line breaks, drop tags, decode entities
 *  (an apostrophe arrives as &#39;). Exported for tests. */
export function mastodonText(s: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      return named[e.toLowerCase()] ?? m;
    })
    .trim();
}
const strip = mastodonText;

/** "@alice@mastodon.social", "alice", or a profile URL → acct for lookup. */
export function mastodonAcct(raw: string): string {
  const s = String(raw ?? '').trim();
  const url = /^https?:\/\/([^/\s]+)\/@([A-Za-z0-9_.-]+)/i.exec(s);
  if (url) return `${url[2]}@${url[1]}`;
  const m = /^@?([A-Za-z0-9_.-]+)(?:@([A-Za-z0-9.-]+\.[A-Za-z]{2,}))?$/.exec(s);
  if (!m) return '';
  return m[2] ? `${m[1]}@${m[2]}` : m[1];
}

/** Mastodon has no separate DM API: a direct status reaches only the
 *  accounts it mentions. The sweep files it under Conversations. */
async function directStatus(base: string, account: Account, acct: string, text: string): Promise<DirectResult> {
  const r = await httpJson({
    provider: 'mastodon',
    method: 'POST',
    url: `${base}/api/v1/statuses`,
    headers: { Authorization: `Bearer ${account.token}` },
    body: { status: `@${acct} ${text}`, visibility: 'direct' },
  });
  if (r.status !== 200 && r.status !== 201) throw httpError('Mastodon direct message', r.data, r.status);
  const statusId = String(r.data?.id ?? '');
  return { externalId: statusId, sentAt: new Date().toISOString(), conversation: await conversationOf(base, account, statusId) };
}

/** Waits between conversation lookups: Mastodon files a direct status into
 *  its conversations in a background job, a moment after the post. */
export const CONVERSATION_LOOKUP_WAITS_MS = [0, 1000, 2000, 4000];

/** The status reply has no conversation id; the newest conversations do,
 *  so the inbox can open the thread now instead of after the next sync.
 *  Every new top-level DM is its own conversation, so only the status id
 *  identifies it. Best effort: null when not found (the sync files it). */
async function conversationOf(base: string, account: Account, statusId: string): Promise<DirectResult['conversation']> {
  if (!statusId) return null;
  try {
    let c: any = null;
    for (const wait of CONVERSATION_LOOKUP_WAITS_MS) {
      if (wait) await new Promise((res) => setTimeout(res, wait));
      const r = await httpJson({
        provider: 'mastodon',
        url: withParams(`${base}/api/v1/conversations`, { limit: 10 }),
        headers: { Authorization: `Bearer ${account.token}` },
      });
      if (r.status !== 200 || !Array.isArray(r.data)) return null;
      c = (r.data as any[]).find((x) => String(x?.last_status?.id ?? '') === statusId);
      if (c?.id) break;
    }
    if (!c?.id) return null;
    const other = (c.accounts ?? []).find((a: any) => String(a?.id ?? '') !== account.externalId);
    return {
      externalId: String(c.id),
      participantExternalId: other?.id ? String(other.id) : undefined,
      participantName: other?.acct ? `@${other.acct}` : 'Mastodon user',
      participantAvatar: other?.avatar ?? undefined,
    };
  } catch {
    return null;
  }
}

export const mastodon: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: true, comments: true, hideComment: false, deleteComment: false };
  },

  async listConversations(account, cursor): Promise<Page<NormalizedConversation>> {
    const base = normalizeInstance(account.instanceUrl);
    const url = withParams(`${base}/api/v1/conversations`, {
      limit: 40,
      max_id: cursor ?? undefined,
    });
    const r = await httpJson({ url, provider: 'mastodon', headers: { Authorization: `Bearer ${account.token}` } });
    if (r.status !== 200 && r.status !== 201) throw httpError('Mastodon conversations', r.data, r.status);
    const anyR = r as unknown as { headers?: Headers };
    const items: NormalizedConversation[] = (Array.isArray(r.data) ? r.data : []).map((c: any): NormalizedConversation => {
      const other = (c?.accounts ?? []).find((a: any) => String(a?.id ?? '') !== account.externalId);
      return {
        externalId: String(c.id),
        participantName: other ? `@${other.acct}` : 'Mastodon user',
        participantAvatar: other?.avatar ?? null,
        lastMessageAt: c?.last_status?.created_at ?? new Date().toISOString(),
        unreadCount: Number(c?.unread ?? 0),
      };
    });
    // Link header pagination: <url>; rel="next"
    const link = anyR.headers?.get('link') ?? '';
    const nextMatch = /<([^>]+)>;\s*rel="next"/.exec(link);
    const nextCursor = nextMatch ? /[?&]max_id=(\d+)/.exec(nextMatch[1])?.[1] ?? null : null;
    return { items, cursor: nextCursor };
  },

  async listMessages(account, conversationId, _cursor): Promise<Page<NormalizedMessage>> {
    const base = normalizeInstance(account.instanceUrl);
    void _cursor;
    // Mastodon conversations are virtual: the authoritative thread is the
    // status context (ancestors + descendants) around the latest message.
    const convs = await httpJson({
      provider: 'mastodon',
      url: withParams(`${base}/api/v1/conversations`, { limit: 40 }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (convs.status !== 200 && convs.status !== 201) throw httpError('Mastodon conversations', convs.data, convs.status);
    const convo = (Array.isArray(convs.data) ? convs.data : []).find((c: any) => String(c?.id ?? '') === conversationId);
    const last = convo?.last_status;
    if (!last?.id) return { items: [], cursor: null };
    const ctx = await httpJson({
      provider: 'mastodon',
      url: `${base}/api/v1/statuses/${encodeURIComponent(String(last.id))}/context`,
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (ctx.status !== 200 && ctx.status !== 201) throw httpError('Mastodon thread', ctx.data, ctx.status);
    const partners = new Set((convo.accounts ?? []).map((a: any) => String(a.id)));
    partners.delete(account.externalId);
    const statuses: NormalizedMessage[] = [
      ...(Array.isArray(ctx.data?.ancestors) ? ctx.data.ancestors : []),
      last,
      ...(Array.isArray(ctx.data?.descendants) ? ctx.data.descendants : []),
    ]
      .filter((s: any) => {
        const involved =
          partners.has(String(s?.account?.id)) ||
          (Array.isArray(s?.mentions) && s.mentions.some((mm: any) => partners.has(String(mm.id))));
        return involved;
      })
      .map((s: any): NormalizedMessage => ({
        externalId: String(s.id),
        direction: String(s?.account?.id) === account.externalId ? 'out' : 'in',
        body: strip(String(s?.content ?? '')),
        attachments: (Array.isArray(s?.media_attachments) ? s.media_attachments : [])
          .map((mm: any) => (typeof mm?.url === 'string' ? { url: mm.url } : null))
          .filter((x: any): x is { url: string } => !!x),
        sentAt: s?.created_at ?? new Date().toISOString(),
      }))
      .filter((m, i, all) => all.findIndex((x) => x.externalId === m.externalId) === i)
      .sort((a, z) => a.sentAt.localeCompare(z.sentAt));
    return { items: statuses, cursor: null };
  },

  async sendMessage(account, conversationId, content): Promise<SendResult> {
    const base = normalizeInstance(account.instanceUrl);
    // Reply into the conversation = direct status referencing its last one.
    const convs = await httpJson({
      provider: 'mastodon',
      url: withParams(`${base}/api/v1/conversations`, { limit: 40 }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (convs.status !== 200 && convs.status !== 201) throw httpError('Mastodon conversations', convs.data, convs.status);
    const convo = (Array.isArray(convs.data) ? convs.data : []).find((c: any) => String(c?.id ?? '') === conversationId);
    if (!convo) throw new Error('Mastodon conversation not found, refresh the inbox.');
    const lastId = convo?.last_status?.id ?? null;
    // Direct statuses are delivered to the accounts mentioned in the text;
    // in_reply_to_id alone is not a recipient list. Prefix every participant.
    const mentions = (Array.isArray(convo.accounts) ? convo.accounts : [])
      .filter((a: any) => String(a?.id ?? '') !== account.externalId && a?.acct)
      .map((a: any) => `@${String(a.acct)}`)
      .join(' ');
    const r = await httpJson({
      provider: 'mastodon',
      method: 'POST',
      url: `${base}/api/v1/statuses`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: {
        status: mentions ? `${mentions} ${content.text}` : content.text,
        visibility: 'direct',
        ...(lastId ? { in_reply_to_id: lastId } : {}),
      },
    });
    if (r.status !== 200 && r.status !== 201) throw httpError('Mastodon send', r.data, r.status);
    return { externalId: String(r.data?.id ?? ''), sentAt: new Date().toISOString() };
  },

  /** A direct status to the comment's author (read from the status). */
  async messageCommenter(account, comment, content): Promise<DirectResult> {
    const base = normalizeInstance(account.instanceUrl);
    const st = await httpJson({
      provider: 'mastodon',
      url: `${base}/api/v1/statuses/${encodeURIComponent(comment.externalId)}`,
      headers: { Authorization: `Bearer ${account.token}` },
    });
    const acct = String(st.data?.account?.acct ?? '');
    if (st.status !== 200 || !acct) throw new Error('Mastodon: that comment is gone or its author can no longer be found.');
    return directStatus(base, account, acct, content.text);
  },

  /** Posts that @mention the account. Replies to its own posts mention it
   *  too, but those already reach Comments, so they are left out. */
  async listMentions(account, sinceId): Promise<MentionPage> {
    const base = normalizeInstance(account.instanceUrl);
    const r = await httpJson({
      provider: 'mastodon',
      url: withParams(`${base}/api/v1/notifications`, { 'types[]': 'mention', limit: 40, since_id: sinceId ?? undefined }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (r.status !== 200) throw httpError('Mastodon mentions', r.data, r.status);
    const all = (Array.isArray(r.data) ? r.data : []) as any[];
    const items = all
      .filter((n) => n?.type === 'mention' && n?.status?.id && String(n.status.in_reply_to_account_id ?? '') !== account.externalId)
      .map((n) => ({
        externalId: String(n.status.id),
        parentExternalId: null,
        postId: String(n.status.id),
        url: n.status.url ?? null,
        authorName: n.account?.display_name || (n.account?.acct ? `@${n.account.acct}` : 'Mastodon user'),
        authorAvatar: n.account?.avatar ?? null,
        authorExternalId: n.account?.id ? String(n.account.id) : null,
        body: strip(String(n.status.content ?? '')),
        createdAt: String(n.status.created_at ?? n.created_at ?? new Date().toISOString()),
      }));
    // Notification ids grow; the largest one is where the next read starts.
    const ids = all.map((n) => String(n?.id ?? '')).filter((id) => /^\d+$/.test(id));
    const newest = ids.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).pop() ?? null;
    return { items, newestId: newest ?? sinceId };
  },

  async startConversation(account, recipient, content): Promise<DirectResult> {
    const base = normalizeInstance(account.instanceUrl);
    const acct = mastodonAcct(recipient);
    if (!acct) throw new Error('Mastodon: write a handle like @alice@mastodon.social.');
    const look = await httpJson({
      provider: 'mastodon',
      url: withParams(`${base}/api/v1/accounts/lookup`, { acct }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (look.status === 404) throw new Error(`Mastodon: no account @${acct} that this server knows.`);
    return directStatus(base, account, String(look.data?.acct ?? acct), content.text);
  },

  /** Own recent statuses, so replies on posts made outside Sosial reach the
   *  Comments inbox (the context read is per-status). Statuses already carry
   *  the content and media, so the post strip needs no extra call. */
  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const base = normalizeInstance(account.instanceUrl);
    const r = await httpJson({
      provider: 'mastodon',
      url: withParams(`${base}/api/v1/accounts/${encodeURIComponent(account.externalId)}/statuses`, {
        limit: Math.min(40, Math.max(5, limit)),
        exclude_replies: 'true',
        exclude_reblogs: 'true',
      }),
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (r.status !== 200 && r.status !== 201) throw httpError('Mastodon posts', r.data, r.status);
    return (Array.isArray(r.data) ? r.data : [])
      .filter((s: any) => s?.id && !s?.reblog)
      .map((s: any) => {
        const media = Array.isArray(s?.media_attachments) ? s.media_attachments : [];
        const first = media.find((m: any) => m?.preview_url || m?.url);
        return {
          externalId: String(s.id),
          commentCount: Math.max(0, Number(s.replies_count ?? 0)),
          url: s?.url ?? null,
          text: previewText(plainText(s?.content)),
          thumbnail: first?.preview_url ?? first?.url ?? null,
          postedAt: isoDate(s?.created_at),
          mediaKind: mediaKind(first?.type),
        };
      });
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    const base = normalizeInstance(account.instanceUrl);
    void cursor; // context is a single expanded read (backward paging not offered)
    const r = await httpJson({
      provider: 'mastodon',
      url: `${base}/api/v1/statuses/${encodeURIComponent(postId)}/context`,
      headers: { Authorization: `Bearer ${account.token}` },
    });
    if (r.status !== 200 && r.status !== 201) throw httpError('Mastodon comments', r.data, r.status);
    const items: NormalizedComment[] = (Array.isArray(r.data?.descendants) ? r.data.descendants : [])
      .map((s: any): NormalizedComment => ({
        externalId: String(s.id),
        parentExternalId: s?.in_reply_to_id ? String(s.in_reply_to_id) : null,
        authorName: s?.account?.acct ? `@${s.account.acct}` : 'Mastodon user',
        authorAvatar: s?.account?.avatar ?? null,
        body: strip(String(s?.content ?? '')),
        createdAt: s?.created_at ?? new Date().toISOString(),
        isOwn: String(s?.account?.id ?? '') === account.externalId,
      }));
    return { items, cursor: null };
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const base = normalizeInstance(account.instanceUrl);
    const r = await httpJson({
      provider: 'mastodon',
      method: 'POST',
      url: `${base}/api/v1/statuses`,
      headers: { Authorization: `Bearer ${account.token}` },
      body: { status: content.text, in_reply_to_id: commentId, visibility: 'public' },
    });
    if (r.status !== 200 && r.status !== 201) throw httpError('Mastodon reply', r.data, r.status);
    return { externalId: String(r.data?.id ?? ''), sentAt: new Date().toISOString() };
  },
};
