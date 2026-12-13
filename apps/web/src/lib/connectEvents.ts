import type { createClient } from '@/lib/supabase/server';

/**
 * Channel connect funnel (p244 connect_events). One row per step so the
 * funnel report can tell "never tried" from "tried and failed":
 * start · blocked · cancel · error · pick · ok. `ok` and the errors raised
 * inside the oauth-exchange / import-channel-token edge functions are logged
 * there, so the web routes log only what happens outside them.
 *
 * Best effort: a logging failure never changes what the user sees.
 */
export type ConnectKind = 'start' | 'blocked' | 'cancel' | 'error' | 'pick' | 'ok';

type ServerClient = Awaited<ReturnType<typeof createClient>>;

export async function logConnect(
  sb: ServerClient,
  provider: string | null | undefined,
  kind: ConnectKind,
  opts: { detail?: string | null; workspaceId?: string | null } = {},
): Promise<void> {
  try {
    await sb.rpc('log_connect_event', {
      p_provider: provider || '?',
      p_kind: kind,
      p_detail: opts.detail ? opts.detail.slice(0, 300) : null,
      p_workspace_id: opts.workspaceId && /^[0-9a-f-]{36}$/i.test(opts.workspaceId) ? opts.workspaceId : null,
      p_client: 'web',
    });
  } catch {
    /* analytics only */
  }
}

/** The network's own "the user said no" codes (OAuth access_denied and
 *  Meta's user_denied), told apart from real failures. */
export function isCancel(error: string | null, reason: string | null): boolean {
  const e = (error ?? '').toLowerCase();
  const r = (reason ?? '').toLowerCase();
  return e === 'access_denied' || e === 'user_cancelled' || e === 'user_denied' || r === 'user_denied';
}
