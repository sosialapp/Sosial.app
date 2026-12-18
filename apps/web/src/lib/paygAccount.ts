import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';

export interface PaygAccountRow {
  id: string;
  owner_user_id: string;
  workspace_id: string;
  name: string;
  created_at: string;
}

/** Existing PAYG account for a signed-in developer user, if one was created. */
export async function getPaygAccount(userId: string): Promise<PaygAccountRow | null> {
  const admin = supabaseAdmin();
  const { data } = await admin
    .from('payg_accounts')
    .select('id, owner_user_id, workspace_id, name, created_at')
    .eq('owner_user_id', userId)
    .maybeSingle();
  return (data as PaygAccountRow | null) ?? null;
}

/**
 * Resolve the standalone PAYG developer account for this user, creating its
 * hidden workspace on first use. The hidden workspace is not a membership
 * workspace, so Sosial app lists, team switchers and plan usage never see it.
 */
export async function ensurePaygAccount(userId: string): Promise<PaygAccountRow> {
  const existing = await getPaygAccount(userId);
  if (existing) return existing;
  const admin = supabaseAdmin();
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .insert({ name: 'PAYG Developer', owner_id: userId, is_payg: true })
    .select('id')
    .single();
  if (wsErr || !ws) {
    // A concurrent request may have created the account already.
    const again = await getPaygAccount(userId);
    if (again) return again;
    throw new Error(`Could not create the PAYG account workspace: ${wsErr?.message ?? 'no row'}`);
  }
  const workspaceId = String((ws as { id: string }).id);
  const { data: account, error: accErr } = await admin
    .from('payg_accounts')
    .insert({ owner_user_id: userId, workspace_id: workspaceId, name: 'Developer' })
    .select('id, owner_user_id, workspace_id, name, created_at')
    .single();
  if (accErr || !account) {
    const again = await getPaygAccount(userId);
    if (again) {
      await admin.from('workspaces').delete().eq('id', workspaceId);
      return again;
    }
    await admin.from('workspaces').delete().eq('id', workspaceId);
    throw new Error(`Could not create the PAYG account: ${accErr?.message ?? 'no row'}`);
  }
  return account as PaygAccountRow;
}
