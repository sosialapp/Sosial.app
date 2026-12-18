/**
 * Hashnode adapter: comments and replies through the GraphQL API
 * (https://gql.hashnode.com, Personal Access Token in `Authorization`).
 *   Posts:    publication(id) { posts { responseCount replyCount } }
 *   Comments: post(id) { comments { replies } }
 *   Reply:    addReply(input: { commentId, contentMarkdown })
 * Hashnode threads are two levels deep: comments, and replies under a
 * comment. A reply's stored id is "<comment id>:<reply id>", so answering a
 * reply goes to its comment (where Hashnode puts every reply).
 */
import { httpJson, MissingScope } from './http';
import { isoDate, previewText } from './postPreview';
import type {
  Account, Page, NormalizedConversation, NormalizedMessage, NormalizedComment,
  SendResult, Capabilities, InboxAdapter, OwnPost,
} from './types';

const API = 'https://gql.hashnode.com';
const COMMENTS_PAGE = 50;

async function gql(account: Account, label: string, query: string, variables: Record<string, unknown>): Promise<any> {
  const r = await httpJson({
    provider: 'hashnode',
    method: 'POST',
    url: API,
    headers: { Authorization: account.token },
    body: { query, variables },
  });
  const err = r.data?.errors?.[0];
  const code = String(err?.extensions?.code ?? '');
  if (r.status === 401 || /UNAUTHENTICATED/i.test(code)) {
    throw new MissingScope(`${label}: Hashnode did not accept the access token. Create a new one in Hashnode, Settings, Developer, and reconnect.`);
  }
  if (r.status !== 200 || err || !r.data?.data) {
    throw new Error(`${label}: ${err?.message ?? `request failed (${r.status})`}`);
  }
  return r.data.data;
}

const AUTHOR = 'author { id name username profilePicture }';

function toComment(raw: any, account: Account, parent: string | null): NormalizedComment {
  const a = raw?.author ?? {};
  const me = String(account.metadata?.hashnodeUserId ?? '');
  const id = String(raw?.id ?? '');
  return {
    externalId: parent ? `${parent}:${id}` : id,
    parentExternalId: parent,
    authorName: String(a?.name ?? a?.username ?? '').trim() || 'Hashnode reader',
    authorAvatar: a?.profilePicture ?? null,
    body: String(raw?.content?.markdown ?? raw?.content?.text ?? '').trim(),
    createdAt: isoDate(raw?.dateAdded) ?? new Date().toISOString(),
    isOwn: !!me && String(a?.id ?? '') === me,
  };
}

/** Comments page (with embedded replies) into flat rows. */
export function flattenHashnodeComments(connection: any, account: Account): NormalizedComment[] {
  const out: NormalizedComment[] = [];
  for (const e of Array.isArray(connection?.edges) ? connection.edges : []) {
    const node = e?.node;
    if (!node?.id) continue;
    out.push(toComment(node, account, null));
    for (const re of Array.isArray(node?.replies?.edges) ? node.replies.edges : []) {
      if (re?.node?.id) out.push(toComment(re.node, account, String(node.id)));
    }
  }
  return out;
}

function noMessaging(): never {
  throw new Error('Hashnode has no direct messages, comments only.');
}

export const hashnode: InboxAdapter = {
  capabilities(): Capabilities {
    return { inbox: false, comments: true, hideComment: false, deleteComment: false };
  },

  async listConversations(): Promise<Page<NormalizedConversation>> { noMessaging(); },
  async listMessages(): Promise<Page<NormalizedMessage>> { noMessaging(); },
  async sendMessage(): Promise<SendResult> { noMessaging(); },

  /** Learns the token owner's id once, so our own replies are marked. */
  async prepare(account) {
    if (account.metadata?.hashnodeUserId) return null;
    const data = await gql(account, 'Hashnode account', 'query Me { me { id } }', {});
    return data?.me?.id ? { hashnodeUserId: String(data.me.id) } : null;
  },

  async listComments(account, postId, cursor): Promise<Page<NormalizedComment>> {
    const data = await gql(
      account,
      'Hashnode comments',
      `query PostComments($id: ID!, $first: Int!, $after: String) {
        post(id: $id) {
          comments(first: $first, after: $after) {
            edges { node {
              id dateAdded content { markdown } ${AUTHOR}
              replies(first: 50) { edges { node { id dateAdded content { markdown } ${AUTHOR} } } }
            } }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { id: postId, first: COMMENTS_PAGE, after: cursor ?? null },
    );
    const conn = data?.post?.comments;
    if (!conn) return { items: [], cursor: null };
    return {
      items: flattenHashnodeComments(conn, account),
      cursor: conn?.pageInfo?.hasNextPage ? String(conn.pageInfo.endCursor ?? '') || null : null,
    };
  },

  async listOwnPosts(account, limit): Promise<OwnPost[]> {
    const data = await gql(
      account,
      'Hashnode posts',
      `query PubPosts($id: ObjectId!, $first: Int!) {
        publication(id: $id) {
          posts(first: $first) { edges { node {
            id title url brief publishedAt coverImage { url } responseCount replyCount
          } } }
        }
      }`,
      { id: account.externalId, first: Math.min(20, Math.max(1, limit)) },
    );
    const edges = data?.publication?.posts?.edges;
    return (Array.isArray(edges) ? edges : [])
      .map((e: any) => e?.node)
      .filter((p: any) => p?.id)
      .map((p: any) => ({
        externalId: String(p.id),
        commentCount: Math.max(0, Number(p?.responseCount ?? 0) + Number(p?.replyCount ?? 0)),
        url: p?.url ?? null,
        text: previewText(p?.title ?? p?.brief ?? null),
        thumbnail: p?.coverImage?.url ?? null,
        postedAt: isoDate(p?.publishedAt),
        mediaKind: p?.coverImage?.url ? 'image' : 'text',
      }));
  },

  async replyToComment(account, commentId, content): Promise<SendResult> {
    const text = content.text.trim();
    if (!text) throw new Error('Hashnode reply is empty.');
    const root = String(commentId).split(':')[0];
    const data = await gql(
      account,
      'Hashnode reply',
      `mutation Reply($input: AddReplyInput!) { addReply(input: $input) { reply { id dateAdded } } }`,
      { input: { commentId: root, contentMarkdown: text } },
    );
    const reply = data?.addReply?.reply;
    if (!reply?.id) throw new Error('Hashnode accepted the reply but returned no id, refresh the comments.');
    return { externalId: `${root}:${reply.id}`, sentAt: isoDate(reply.dateAdded) ?? new Date().toISOString() };
  },
};
