import Apps from '@/components/crm/Apps';
import type { CrmApps } from '@/lib/crmShops';
import { getCrm } from '@/lib/crmServer';

export const metadata = { title: 'Apps' };
export const dynamic = 'force-dynamic';

/** What feeds the CRM (p381). A shop sends its owner back here with ?success= and ?user_id=, our one-time reference. */
export default async function CrmAppsPage({ searchParams }: { searchParams: Promise<{ success?: string; user_id?: string }> }) {
  const [{ sb, workspaceId }, sp] = await Promise.all([getCrm(), searchParams]);
  const { data, error } = await sb.rpc('crm_apps', { p_workspace: workspaceId });
  if (error) throw new Error(error.message);
  const back = /^[0-9a-f]{64}$/.test(sp.user_id ?? '') ? { ref: sp.user_id as string, approved: sp.success === '1' } : undefined;
  return <Apps key={workspaceId} workspaceId={workspaceId} initial={data as CrmApps} back={back} />;
}
