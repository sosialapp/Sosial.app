/**
 * One post, a different text per channel. The post keeps one shared text and a
 * channel follows it until it gets its own; a blank own text follows it again.
 * What a channel posts is saved on its row (post_targets.caption).
 */

/** Own texts by connected channel id. */
export type ChannelTexts = Record<string, string>;

export function hasOwnText(texts: ChannelTexts, id: string, shared: string): boolean {
  const own = texts[id]?.trim();
  return !!own && own !== shared.trim();
}

/** What this channel posts. */
export function textFor(texts: ChannelTexts, id: string, shared: string): string {
  return hasOwnText(texts, id, shared) ? texts[id] : shared;
}

/**
 * Typing in a channel's tab. Back to exactly the shared text means it follows
 * the shared text again, so a later change to that one still reaches it.
 */
export function writeText(texts: ChannelTexts, id: string, text: string, shared: string): ChannelTexts {
  const next = { ...texts };
  if (text === shared) delete next[id];
  else next[id] = text;
  return next;
}

/** createPost's perChannel: only the channels with their own text. */
export function captionsFor(texts: ChannelTexts, ids: string[], shared: string): Record<string, { caption: string }> {
  return Object.fromEntries(ids.filter((id) => hasOwnText(texts, id, shared)).map((id) => [id, { caption: texts[id].trim() }]));
}

/** A saved post's own texts, by channel. */
export function savedTexts(targets: { channel_id: string; caption: string | null }[] | null | undefined, shared: string | null): ChannelTexts {
  const all = Object.fromEntries((targets ?? []).map((t) => [t.channel_id, t.caption ?? '']));
  return Object.fromEntries(Object.entries(all).filter(([id]) => hasOwnText(all, id, shared ?? '')));
}
