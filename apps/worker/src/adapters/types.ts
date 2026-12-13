/**
 * Adapter interface for the Unified Inbox (DMs) and Unified Comments.
 * One file per platform implementing exactly this surface; everything is
 * normalized here, raw platform payloads never leave the adapter.
 *
 * Rules from the spec:
 *  - only official endpoints (see repo README for the link table)
 *  - never touch tokens: `account.token` is already Vault-resolved by the
 *    caller; adapters treat it as an opaque credential
 *  - normalize timestamps to ISO-8601 UTC strings
 *  - pagination via opaque cursor strings; null = first page/end
 *  - throw plain-language errors; the sync engine surfaces them
 */

export interface Account {
  /** connected_channels.id */
  id: string;
  workspaceId: string;
  provider: string;
  /** platform-scoped account id (threads user id, page id, DID, …) */
  externalId: string;
  instanceUrl: string | null;
  displayId?: string | null;
  /** connected_channels.metadata (non-secret extras) */
  metadata?: Record<string, unknown>;
  token: string;
}

export interface Page<T> {
  items: T[];
  cursor: string | null;
}

export interface NormalizedConversation {
  externalId: string;
  /** Platform id of the other person (PSID/IGSID), when sending needs it. */
  participantExternalId?: string | null;
  participantName: string;
  participantAvatar: string | null;
  lastMessageAt: string;
  unreadCount: number;
}

export interface NormalizedMessage {
  externalId: string;
  direction: 'in' | 'out';
  body: string;
  attachments: { url: string }[];
  sentAt: string;
}

export interface NormalizedComment {
  externalId: string;
  parentExternalId: string | null;
  authorName: string;
  authorAvatar: string | null;
  body: string;
  createdAt: string;
  /** true when the connected account wrote it (our own reply in the thread) */
  isOwn?: boolean;
  /** Star rating 1-5 when the comment is a review (Google Business); absent otherwise. */
  rating?: number | null;
}

/**
 * A post that can carry comments, plus enough context to show it above the
 * thread in the inbox. Adapters fill whatever their API exposes; the sweep
 * caches the result so the web never has to call a platform to draw it.
 */
export interface OwnPost {
  externalId: string;
  /** Number of comments, or 1 when the API only says "has some". */
  commentCount: number;
  /** Public web URL of the post. */
  url?: string | null;
  /** Plain-text caption/body, trimmed for a preview. */
  text?: string | null;
  /** Still image for the preview (poster frame for video). */
  thumbnail?: string | null;
  /** ISO-8601 UTC. */
  postedAt?: string | null;
  /** image | video | carousel | text - picks the preview treatment. */
  mediaKind?: string | null;
}

/** A reply found by an account-wide read, with the thread it belongs to. */
export interface NewReply extends NormalizedComment {
  /** Root post of the conversation (comments.external_post_id). */
  postId: string;
  /** A direct reply to a root post the account wrote. */
  directToRoot: boolean;
}

export interface NewReplies {
  items: NewReply[];
  /** Newest id seen; the next read starts after it. null = nothing new. */
  newestId: string | null;
}

export interface SendResult {
  externalId: string;
  sentAt: string;
}

export interface Capabilities {
  inbox: boolean;
  comments: boolean;
  hideComment: boolean;
  deleteComment: boolean;
}

export interface InboxAdapter {
  capabilities(): Capabilities;
  listConversations(account: Account, cursor: string | null): Promise<Page<NormalizedConversation>>;
  listMessages(account: Account, conversationId: string, cursor: string | null): Promise<Page<NormalizedMessage>>;
  sendMessage(
    account: Account,
    conversationId: string,
    content: { text: string; attachmentUrls?: string[] },
    /** The other party's platform id (Messenger PSID / Instagram IGSID). */
    recipientId?: string | null,
  ): Promise<SendResult>;
  listComments(account: Account, postId: string, cursor: string | null): Promise<Page<NormalizedComment>>;
  /** Own posts that can carry comments, for platforms where Sosial can
   *  enumerate the account timeline. Optional: providers without a cheap
   *  "my posts" read keep the Sosial-published list only. */
  listOwnPosts?(account: Account, limit: number): Promise<OwnPost[]>;
  /** Replies newer than `sinceId`, account-wide, in one read (X mentions).
   *  Replaces the per-thread reads where a platform bills every post read. */
  listNewReplies?(account: Account, sinceId: string | null): Promise<NewReplies>;
  replyToComment(account: Account, commentId: string, content: { text: string }): Promise<SendResult>;
}
