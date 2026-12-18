import type { SupabaseClient } from '@supabase/supabase-js';
import { edgeErrorBody } from '@/lib/functions';

export interface HostedConnectSession {
  id: string;
  workspace_id: string;
  profile_id: string;
  api_key_id: string | null;
  oauth_app_id: string | null;
}

export interface HostedConnectAccount {
  provider: string;
  external_id: string;
  display_name?: string;
  handle?: string;
  instance_url?: string;
  metadata?: Record<string, unknown>;
  access_token: string;
  refresh_token?: string;
  expires_at?: string;
  refresh_expires_at?: string;
}

/**
 * Import the channel token and attach the channel to the API profile. Shared
 * by the direct OAuth callback and the Facebook Page picker finish route.
 * Connecting an account has no one-time fee; normal API calls still meter.
 */
export async function importHostedConnectAccount(
  admin: SupabaseClient,
  s: HostedConnectSession,
  account: HostedConnectAccount,
): Promise<{ ok: true; channelId: string | null } | { ok: false; error: string }> {
  const { data: imported, error: impErr } = await admin.functions.invoke('import-channel-token', {
    body: {
      workspace_id: s.workspace_id,
      provider: account.provider,
      external_id: account.external_id,
      display_name: account.display_name,
      handle: account.handle,
      instance_url: account.instance_url,
      metadata: account.metadata ?? {},
      access_token: account.access_token,
      refresh_token: account.refresh_token,
      expires_at: account.expires_at,
      refresh_expires_at: account.refresh_expires_at,
      oauth_app_id: s.oauth_app_id ?? undefined,
    },
  });
  if (impErr) {
    const detail = (await edgeErrorBody(impErr)) || impErr.message;
    return { ok: false, error: detail || 'Could not connect the account.' };
  }
  const channelId = (imported as { channel_id?: string } | null)?.channel_id ?? null;

  if (channelId) {
    await admin
      .from('connected_channels')
      .update({ api_profile_id: s.profile_id, oauth_app_id: s.oauth_app_id })
      .eq('id', channelId)
      .eq('workspace_id', s.workspace_id);
  }
  return { ok: true, channelId };
}
