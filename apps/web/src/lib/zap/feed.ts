/**
 * Zap activity feed (docs/zap-plan.md, Phase 4): what each zap_actions row
 * shows and which buttons it gets. Pure; the actions route and the page
 * share it. Every button maps to zap_decide (p300) except saving a rule,
 * which /api/zap/actions does with the same checks as a rule made by hand.
 */

export const ZAP_ACTION_COLUMNS =
  'id,workspace_id,skill,kind,channel_id,status,payload,result,reason,intent,auto,target_kind,target_id,' +
  'created_at,decided_at,done_at,undone_at,plan_day';

export interface ZapActionRow {
  id: string;
  workspace_id: string;
  skill: string;
  kind: string;
  channel_id: string | null;
  status: string;
  payload: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  reason: string | null;
  intent: string | null;
  auto: boolean;
  target_kind: 'comment' | 'message' | null;
  target_id: string | null;
  created_at: string;
  decided_at: string | null;
  done_at: string | null;
  undone_at: string | null;
  plan_day: string | null;
}

export type ZapButton = 'approve' | 'edit' | 'dismiss' | 'undo' | 'write';

/** Kinds the feed shows (the daily check-up and internal rows stay out). */
export const FEED_KINDS = ['reply', 'dm', 'handover', 'post', 'rule'] as const;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The words this action would send (or sent). */
export function actionText(a: ZapActionRow): string {
  const p = a.payload ?? {};
  return str(p.sent_text) || str(p.text);
}

/** When a queued reply leaves (Undo works until then). */
export function sendAt(a: ZapActionRow): number | null {
  const t = Date.parse(str(a.payload?.send_at));
  return Number.isFinite(t) ? t : null;
}

export function canUndo(a: ZapActionRow, now: number = Date.now()): boolean {
  if (a.kind === 'reply' || a.kind === 'dm' || a.kind === 'handover') {
    const at = sendAt(a);
    // A few seconds of margin: the worker may already have the job.
    return a.status === 'approved' && at !== null && at - now > 3000;
  }
  if (a.kind === 'post') return a.status === 'done' && !!str(a.result?.post_id);
  if (a.kind === 'rule') return a.status === 'done' && !!str(a.result?.rule_id);
  return false;
}

/** The buttons for one row, in order. */
export function buttonsFor(a: ZapActionRow, now: number = Date.now()): ZapButton[] {
  if (a.status === 'proposed') {
    if (a.kind === 'handover') return ['write', 'dismiss'];
    if (a.kind === 'reply' || a.kind === 'dm' || a.kind === 'post') return ['approve', 'edit', 'dismiss'];
    if (a.kind === 'rule') return ['approve', 'dismiss'];
    return ['dismiss'];
  }
  return canUndo(a, now) ? ['undo'] : [];
}

/** A short status line for a decided row. */
export function statusLine(a: ZapActionRow, now: number = Date.now()): string {
  const by = a.auto ? 'Autopilot' : 'You';
  switch (a.status) {
    case 'proposed':
      return a.kind === 'handover' ? 'Needs you' : 'Waiting for your OK';
    case 'approved': {
      const at = sendAt(a);
      const secs = at === null ? 0 : Math.max(0, Math.round((at - now) / 1000));
      return secs > 0 ? `${by} approved · sends in ${secs < 90 ? `${secs}s` : `${Math.round(secs / 60)} min`}` : `${by} approved · sending`;
    }
    case 'done':
      if (a.kind === 'post') return `${by} scheduled it`;
      if (a.kind === 'rule') return 'Saved as a test rule (dry run)';
      return `${by === 'You' ? 'Sent' : 'Sent by autopilot'}`;
    case 'failed':
      return `Failed${a.reason ? `: ${a.reason}` : ''}`;
    case 'rejected':
      return 'Dismissed';
    case 'undone':
      return 'Undone';
    case 'skipped':
      return a.reason ? `Skipped: ${a.reason}` : 'Skipped';
    case 'expired':
      return 'Expired';
    default:
      return a.status;
  }
}

/** Waiting first (oldest first, so nothing old gets buried), then the rest
 *  newest first. */
export function sortFeed(rows: ZapActionRow[]): { waiting: ZapActionRow[]; recent: ZapActionRow[] } {
  const waiting = rows.filter((r) => r.status === 'proposed').sort((a, b) => a.created_at.localeCompare(b.created_at));
  const recent = rows
    .filter((r) => r.status !== 'proposed' && r.status !== 'thinking')
    .sort((a, b) => (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at));
  return { waiting, recent };
}

/** zap_decide errors start with "zap: "; anything else is a raw database message. */
export function friendlyError(message: string | null | undefined): string {
  const m = String(message ?? '').trim();
  if (m.startsWith('zap: ')) return m.slice(5);
  const rate = m.match(/^rate_limited: (.*)$/);
  if (rate) return rate[1];
  if (/limit/i.test(m) && m.length < 300) return m;
  return 'Something went wrong. Try again.';
}
