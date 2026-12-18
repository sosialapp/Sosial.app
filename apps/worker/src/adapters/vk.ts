/**
 * VK adapter: community wall comments and community messages, with the
 * community access key the channel was connected with (https://dev.vk.com).
 *   Wall:      wall.get, wall.getComments (extended, threads), wall.createComment
 *   Messages:  messages.getConversations, messages.getHistory, messages.send
 * Community messages need the key's `messages` permission and messages turned
 * on in the community; without them VK answers error 15/27/917 and the sweep
 * says so in plain words (SetupNeeded) instead of failing every 5 minutes.
 *
 * VK ids are per community, so stored ids carry the community:
 *   comment      "<group id>_<post id>_<comment id>"
 *   conversation "<group id>_<peer id>"
 */
import { httpJson, SetupNeeded, withParams } from './http';
import { isoDate, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, DirectResult, OwnPost,
} from './types';

const API = 'https://api.vk.com/method';
const V = '5.131';
const COMMENTS_PAGE = 100;
const MAX_THREAD_EXPANSIONS = 5;

export const VK_MESSAGES_SETUP =
  'VK community messages are off for Sosial. In VK open the community, Manage, Messages and turn them on, then create a new access key with the "community messages" permission and reconnect the channel.';
const VK_WALL_SETUP =
  'VK did not let this access key read wall comments. Create a new community access key with the "wall" permission and reconnect the channel.';

class VkApiError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

function groupId(account: Account): string {
  const gid = String(account.externalId ?? '').trim();
  if (!/^\d+$/.test(gid)) throw new Error('VK community id is missing, reconnect the channel in Connect.');
  return gid;
}

async function call(account: Account, method: string, params: Record<string, string | number | undefined>): Promise<any> {
  const r = await httpJson({
    provider: 'vk',
    method: 'GET',
    url: withParams(`${API}/${method}`, { ...params, access_token: account.token, v: V }),
  });
  const err = r.data?.error;
  if (err) throw new VkApiError(Number(err.error_code ?? 0), String(err.error_msg ?? 'VK refused the request'));
  if (r.status !== 200) throw new VkApiError(0, `request failed (${r.status})`);
  return r.data?.response;
}

/** VK error codes into the plain words the inbox shows. */
function vkError(label: string, e: unknown, area: 'wall' | 'messages'): Error {
  if (!(e instanceof VkApiError)) return e instanceof Error ? e : new Error(String(e));
  if (e.code === 5) return new Error(`${label}: VK access key expired or was revoked (401), reconnect the channel.`);
  if (e.code === 15 || e.code === 27 || e.code === 917 || e.code === 7) {
    return new SetupNeeded(area === 'messages' ? VK_MESSAGES_SETUP : VK_WALL_SETUP);
  }
  if (e.code === 901) return new Error(`${label}: this person has not allowed messages from the community.`);
  if (e.code === 212 || e.code === 213) return new Error(`${label}: comments are closed on that post.`);
  return new Error(`${label}: ${e.message}`);
}

export function vkCommentId(gid: string, postId: string | number, commentId: string | number): string {
  return `${gid}_${postId}_${commentId}`;
}

export function parseVkCommentId(id: string): { gid: string; postId: string; commentId: string } {
  const m = /^(\d+)_(\d+)_(\d+)$/.exec(String(id));
  if (!m) throw new Error('That VK comment id is not one Sosial stored, refresh the comments.');
  return { gid: m[1], postId: m[2], commentId: m[3] };
}

type Who = { name: string; avatar: string | null };

/** profiles (users, positive ids) and groups (negative ids) from an extended read. */
export function vkPeople(resp: any): Map<number, Who> {
  const out = new Map<number, Who>();
  for (const p of Array.isArray(resp?.profiles) ? resp.profiles : []) {
    out.set(Number(p.id), {
      name: [p.first_name, p.last_name].filter(Boolean).join(' ').trim() || 'VK user',
      avatar: p.photo_100 ?? p.photo_50 ?? null,
    });
  }
  for (const g of Array.isArray(resp?.groups) ? resp.groups : []) {
    out.set(-Number(g.id), { name: String(g.name ?? 'VK community'), avatar: g.photo_100 ?? g.photo_50 ?? null });
  }
  return out;
}

function toComment(raw: any, gid: string, postId: string, parent: string | null, people: Map<number, Who>): NormalizedComment {
  const from = Number(raw?.from_id ?? 0);
  const who = people.get(from);
  return {
    externalId: vkCommentId(gid, postId, raw?.id ?? ''),
    parentExternalId: parent,
    authorName: who?.name ?? (from < 0 ? 'VK community' : 'VK user'),
    authorAvatar: who?.avatar ?? null,
    body: String(raw?.text ?? '').trim(),
    createdAt: isoDate(raw?.date) ?? new Date().toISOString(),
    isOwn: from === -Number(gid),
    authorExternalId: from ? String(from) : null,
  };
}

/** One wall.getComments response (with embedded thread items) into rows. */
export function flattenVkComments(resp: any, gid: string, postId: string, people = vkPeople(resp)): NormalizedComment[] {
  const out: NormalizedComment[] = [];
  for (const c of Array.isArray(resp?.items) ? resp.items : []) {
    if (!c?.id || c?.deleted) continue;
    out.push(toComment(c, gid, postId, null, people));
    out.push(...flattenVkThread(c.id, c?.thread?.items ?? [], gid, postId, people));
  }
  return out;
}

function flattenVkThread(rootId: number | string, items: any[], gid: string, postId: string, people: Map<number, Who>): NormalizedComment[] {
  return (Array.isArray(items) ? items : [])
    .filter((t: any) => t?.id && !t?.deleted)
    .map((t: any) => toComment(t, gid, postId, vkCommentId(gid, postId, t?.reply_to_comment ?? rootId), people));
}

/** Biggest photo url of an attachment, for previews and message attachments. */
function photoUrl(att: any): string | null {
  const sizes = att?.photo?.sizes ?? att?.video?.image ?? [];
  if (!Array.isArray(sizes) || !sizes.length) return null;
  const best = [...sizes].sort((a: any, z: any) => Number(z?.width ?? 0) - Number(a?.width ?? 0))[0];
  return best?.url ?? null;
}

export function toVkMessage(raw: any, gid: string): NormalizedMessage {
  return {
    externalId: String(raw?.id ?? raw?.conversation_message_id ?? ''),
    direction: Number(raw?.out ?? 0) === 1 || Number(raw?.from_id ?? 0) === -Number(gid) ? 'out' : 'in',
    body: String(raw?.text ?? '').trim(),
    attachments: (Array.isArray(raw?.attachments) ? raw.attachments : [])
      .map((a: any) => photoUrl(a))
      .filter((u: string | null): u is string => !!u)
      .map((url: string) => ({ url })),
    sentAt: isoDate(raw?.date) ?? new Date().toISOString(),
  };
}

export function toVkConversation(item: any, gid: string, people: Map<number, Who>): NormalizedConversation | null {
  const peer = Number(item?.conversation?.peer?.id ?? 0);
  if (!peer) return null;
  const who = people.get(peer);
  return {
    externalId: `${gid}_${peer}`,
    participantExternalId: String(peer),
    participantName: who?.name ?? item?.conversation?.chat_settings?.title ?? 'VK user',
    participantAvatar: who?.avatar ?? null,
    lastMessageAt: isoDate(item?.last_message?.date) ?? new Date().toISOString(),
    unreadCount: Math.max(0, Number(item?.conversation?.unread_count ?? 0)),
  };
}

function peerOf(conversationId: string, recipientId?: string | null): string {
  const peer = recipientId || String(conversationId).split('_').pop() || '';
  if (!/^-?\d+$/.test(peer)) throw new Error('VK conversation is missing its person, refresh the inbox.');
  return peer;
}

/** "id123", "durov", "@durov" or a vk.com URL → screen name or numeric id. */
export function vkScreenName(raw: string): string {
  let s = String(raw ?? '').trim();
  const url = /vk\.(?:com|ru)\/([A-Za-z0-9_.]+)/i.exec(s);
  if (url) s = url[1];
  s = s.replace(/^@/, '');
  return /^[A-Za-z0-9_.]{1,64}$/.test(s) ? s : '';
}

async function vkDm(account: Account, peer: string, name: string, text: string): Promise<DirectResult> {
  const gid = groupId(account);
  if (!text.trim()) throw new Error('VK message is empty.');
  let resp: any;
  try {
    resp = await call(account, 'messages.send', {
      group_id: gid,
      peer_id: peer,
      message: text.trim(),
      random_id: Math.floor(Math.random() * 2_147_483_647),
    });
  } catch (e) {
    throw vkError('VK message', e, 'messages');
  }
  return {
    externalId: String(resp ?? ''),
    sentAt: new Date().toISOString(),
    conversation: { externalId: `${gid}_${peer}`, participantExternalId: peer, participantName: name },
  };
}

export const vk: InboxAdapter = {
  /** VK delivers a community message only when the person allowed messages
   *  from the community (error 901 otherwise, shown in plain words). */
  async messageCommenter(account, comment, content): Promise<DirectResult> {
    let from = String(comment.authorExternalId ?? '');
    if (!/^-?\d+$/.test(from)) {
      const { gid, commentId } = parseVkCommentId(comment.externalId);
      let resp: any;
      try {
        resp = await call(account, 'wall.getComment', { owner_id: `-${gid}`, comment_id: commentId });
      } catch (e) {
        throw vkError('VK comment', e, 'wall');
      }
      from = String(resp?.items?.[0]?.from_id ?? '');
    }
    if (!/^\d+$/.test(from)) throw new Error('VK: that comment was written by a community, which cannot receive messages.');
    return vkDm(account, from, comment.authorName ?? 'VK user', content.text);
  },

  async startConversation(account, recipient, content): Promise<DirectResult> {
    const name = vkScreenName(recipient);
    if (!name) throw new Error('VK: write a profile link or short name like vk.com/durov.');
    let id = /^id(\d+)$/.exec(name)?.[1] ?? (/^\d+$/.test(name) ? name : '');
    if (!id) {
      let resp: any;
      try {
        resp = await call(account, 'utils.resolveScreenName', { screen_name: name });
      } catch (e) {
        throw vkError('VK lookup', e, 'messages');
      }
      if (resp?.type !== 'user' || !resp?.object_id) throw new Error(`VK: no person called ${name}.`);
      id = String(resp.object_id);
    }
    return vkDm(account, id, name, content.text);
  },

  capabilities(): Capabilities {
    return { inbox: true, comments: true, hideComment: false, deleteComment: false };
  },

  /** Best effort: the Callback API confirmation code, so vk-callback can
   *  answer VK's handshake. Needs the key's `manage` permission; without it
   *  the user pastes the code in Connect, nothing fails. */
  async prepare(account) {
    if (account.metadata?.vkConfirmation) return null;
    try {
      const resp = await call(account, 'groups.getCallbackConfirmationCode', { group_id: groupId(account) });
      return resp?.code ? { vkConfirmation: String(resp.code) } : null;
    } catch {
      return null;
    }
  },

  async listConversations(account, cursor): Promise<Page<NormalizedConversation>> {
    const gid = groupId(account);
    const offset = Number(cursor ?? 0) || 0;
    let resp: any;
    try {
      resp = await call(account, 'messages.getConversations', {
        group_id: gid, count: 50, offset, extended: 1, fields: 'photo_100',
      });
    } catch (e) {
      throw vkError('VK messages', e, 'messages');
    }
    const people = vkPeople(resp);
    const items = (Array.isArray(resp?.items) ? resp.items : [])
      .map((it: any) => toVkConversation(it, gid, people))
      .filter((c: NormalizedConversation | null): c is NormalizedConversation => !!c);
    const total = Number(resp?.count ?? 0);
    return { items, cursor: offset + items.length < total && items.length ? String(offset + items.length) : null };
  },

  async listMessages(account, conversationId, cursor): Promise<Page<NormalizedMessage>> {
    const gid = groupId(account);
    const offset = Number(cursor ?? 0) || 0;
    let resp: any;
    try {
      resp = await call(account, 'messages.getHistory', {
        group_id: gid, peer_id: peerOf(conversationId), count: 50, offset,
      });
    } catch (e) {
      throw vkError('VK messages', e, 'messages');
    }
    const rows = Array.isArray(resp?.items) ? resp.items : [];
    const items = rows.map((m: any) => toVkMessage(m, gid)).filter((m: NormalizedMessage) => m.externalId);
    const total = Number(resp?.count ?? 0);
    return { items, cursor: offset + rows.length < total && rows.length ? String(offset + rows.length) : null };
  },

  async sendMessage(account, conversationId, content, recipientId): Promise<SendResult> {
    const gid = groupId(account);
    const text = content.text.trim();
    if (!text) throw new Error('VK message is empty.');
    let resp: any;
    try {
      resp = await call(account, 'messages.send', {
        group_id: gid,
        peer_id: peerOf(conversationId, recipientId),
        message: text,
        random_id: Math.floor(Math.random() * 2_147_483_647),
      });
    } catch (e) {
      throw vkError('VK message', e, 'messages');
    }
    return { externalId: String(resp ?? ''), sentAt: new Date().toISOString() };
  },

  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const gid = groupId(account);
    let resp: any;
    try {
      resp = await call(account, 'wall.get', { owner_id: `-${gid}`, count: Math.min(100, Math.max(1, limit)), filter: 'owner' });
    } catch (e) {
      throw vkError('VK posts', e, 'wall');
    }
    return (Array.isArray(resp?.items) ? resp.items : [])
      .filter((p: any) => p?.id)
      .map((p: any) => {
        const atts = Array.isArray(p?.attachments) ? p.attachments : [];
        const first = atts.find((a: any) => a?.type === 'photo' || a?.type === 'video');
        return {
          externalId: String(p.id),
          commentCount: Math.max(0, Number(p?.comments?.count ?? 0)),
          url: `https://vk.com/wall-${gid}_${p.id}`,
          text: previewText(p?.text ?? null),
          thumbnail: first ? photoUrl(first) : null,
          postedAt: isoDate(p?.date),
          mediaKind: atts.filter((a: any) => a?.type === 'photo' || a?.type === 'video').length > 1
            ? 'carousel'
            : first?.type === 'video' ? 'video' : first ? 'image' : 'text',
        };
      });
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    const gid = groupId(account);
    const offset = Number(cursor ?? 0) || 0;
    let resp: any;
    try {
      resp = await call(account, 'wall.getComments', {
        owner_id: `-${gid}`, post_id: postId, count: COMMENTS_PAGE, offset,
        sort: 'asc', extended: 1, fields: 'photo_100', thread_items_count: 10,
      });
    } catch (e) {
      throw vkError('VK comments', e, 'wall');
    }
    const people = vkPeople(resp);
    const items = flattenVkComments(resp, gid, postId, people);

    // Threads embed up to 10 replies; a bounded read fills the longer ones.
    const long = (Array.isArray(resp?.items) ? resp.items : [])
      .filter((c: any) => Number(c?.thread?.count ?? 0) > (c?.thread?.items?.length ?? 0))
      .slice(0, MAX_THREAD_EXPANSIONS);
    for (const c of long) {
      try {
        const sub = await call(account, 'wall.getComments', {
          owner_id: `-${gid}`, post_id: postId, comment_id: c.id, count: COMMENTS_PAGE,
          sort: 'asc', extended: 1, fields: 'photo_100',
        });
        const subPeople = vkPeople(sub);
        for (const [k, v] of people) if (!subPeople.has(k)) subPeople.set(k, v);
        const have = new Set(items.map((i) => i.externalId));
        for (const row of flattenVkThread(c.id, sub?.items ?? [], gid, postId, subPeople)) {
          if (!have.has(row.externalId)) items.push(row);
        }
      } catch {
        // One unreadable thread must not hide the rest of the post.
      }
    }
    const rows = Array.isArray(resp?.items) ? resp.items.length : 0;
    const total = Number(resp?.current_level_count ?? resp?.count ?? 0);
    return { items, cursor: rows && offset + rows < total ? String(offset + rows) : null };
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('VK reply is empty.');
    const { gid, postId, commentId: cid } = parseVkCommentId(commentId);
    let resp: any;
    try {
      resp = await call(account, 'wall.createComment', {
        owner_id: `-${gid}`, post_id: postId, from_group: gid, reply_to_comment: cid, message: text,
      });
    } catch (e) {
      throw vkError('VK reply', e, 'wall');
    }
    const id = resp?.comment_id;
    if (!id) throw new Error('VK accepted the reply but returned no id, refresh the comments.');
    return { externalId: vkCommentId(gid, postId, id), sentAt: new Date().toISOString() };
  },
};

