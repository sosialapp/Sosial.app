/**
 * The worker sets metadata.commentsBlocked when a token was granted without a
 * comments scope. The channel stays `connected`, because publishing and stats
 * still work, but only a new sign-in can add the scope.
 */
export function commentsBlocked(metadata: unknown): boolean {
  return !!metadata && typeof metadata === 'object' && (metadata as { commentsBlocked?: unknown }).commentsBlocked === true;
}
