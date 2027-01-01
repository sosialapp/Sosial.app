import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { currencyForCountry, type CrmSettings } from '@/lib/crm';
import type { InboxTeammate } from '@/lib/customerCards';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { whatsappOpenTo } from '@/lib/whatsappServer';

/**
 * What every CRM page needs: the team, the board's currency and stages, and
 * who a deal can be given to. Ultimate only for now (crm_allowed, p337):
 * anyone else is sent home, and the database refuses them too.
 */
export async function getCrm() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const { data: allowed } = await sb.rpc('crm_allowed', { p_workspace: ctx.workspace.id });
  if (allowed !== true) redirect('/dashboard');
  const [settings, team] = await Promise.all([
    sb.rpc('open_crm', { p_workspace: ctx.workspace.id, p_currency: currencyForCountry((await headers()).get('cf-ipcountry')) }),
    sb.rpc('inbox_team', { p_workspace: ctx.workspace.id }),
  ]);
  if (settings.error) throw new Error(settings.error.message);
  return {
    ctx,
    sb,
    workspaceId: ctx.workspace.id,
    settings: settings.data as CrmSettings,
    team: (team.data ?? []) as InboxTeammate[],
    /** Heat, groups, lists and promotions (p374) open together with WhatsApp. */
    leads: whatsappOpenTo(ctx.user),
  };
}
