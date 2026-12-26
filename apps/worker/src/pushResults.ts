/**
 * What a result push says (pure, tested). The notifications table already
 * holds the bell text the DB trigger wrote; a push re-reads those rows and
 * folds them into one phone message per post, so seven channels publishing
 * (or failing) is one buzz, not seven.
 */

export type ResultKind = 'target_sent' | 'target_failed' | 'target_ready' | 'channel_expired' | 'channel_expiring' | 'ticket_reply' | 'zap_waiting' | 'zap_report';

export interface ResultNote {
  title: string;
  body: string;
}

const clip = (s: string, n: number): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const FAILED_PREFIX = /^Could not publish to /i;

/** The title and body for one push, or null when there is nothing to say. */
export function composeResultPush(kind: ResultKind, notes: ResultNote[]): { title: string; body: string } | null {
  const rows = notes.filter((n) => n && (n.title || n.body));
  if (!rows.length) return null;

  if (kind === 'target_failed' && rows.length > 1) {
    const names = rows.map((n) => n.title.replace(FAILED_PREFIX, '').trim()).filter(Boolean);
    return {
      title: `Could not publish to ${rows.length} channels`,
      body: clip(`${names.join(', ')}. Open Sosial to see why and retry.`, 180),
    };
  }
  // Sent notes are already grouped into one row whose title lists every channel
  // so far; the latest row carries the full list.
  const n = rows[rows.length - 1];
  return { title: clip(n.title, 100), body: clip(n.body, 180) };
}

/** Seconds a push waits so a burst of results folds into one message. */
export const PUSH_DELAY_SEC: Record<ResultKind, number> = {
  target_sent: 45,
  target_failed: 25,
  target_ready: 0,
  channel_expired: 0,
  channel_expiring: 0,
  ticket_reply: 0,
  zap_waiting: 0,
  zap_report: 0,
};
