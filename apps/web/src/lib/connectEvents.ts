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
export type ConnectKind = 'start' | 'blocked' | 'cancel' | 'error' | 'pick' | 'ok' | SetupKind | FirstPostKind;

/**
 * First-run channel step (p263): shown, went on to connect, skipped. Logged
 * with provider 'setup'; funnel report section 15e reads them.
 */
export type SetupKind = 'setup_view' | 'setup_go' | 'setup_skip';

/**
 * First-post step (p327): page opened, AI wrote it, sent, refused, moved to
 * Create, went to connect another account, skipped. Provider 'first_post';
 * funnel report section 8 reads them. Never the post's own text.
 */
export type FirstPostKind =
  | 'post_view' | 'post_write' | 'post_send' | 'post_error' | 'post_create' | 'post_connect' | 'post_skip';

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

/**
 * Where a connect step ran, from the User-Agent: phone or desktop, plus the
 * in-app browser when there is one (those have no Sosial login, which is
 * how a phone connect used to get lost). Kept short for the 300-char detail.
 */
export function deviceOf(ua: string | null | undefined): string {
  const s = ua ?? '';
  const inApp =
    /musical_ly|BytedanceWebview|TikTok/i.test(s) ? 'TikTok app' :
    /Instagram/i.test(s) ? 'Instagram app' :
    /FBAN|FBAV|FB_IAB/i.test(s) ? 'Facebook app' :
    /Threads/i.test(s) ? 'Threads app' :
    /\bLine\//i.test(s) ? 'LINE app' :
    /; wv\)/.test(s) ? 'in-app browser' :
    '';
  const kind = /iPhone|iPad|iPod/i.test(s) ? 'iPhone' : /Android/i.test(s) ? 'Android' : s ? 'desktop' : 'unknown';
  return inApp ? `${kind}, ${inApp}` : kind;
}
