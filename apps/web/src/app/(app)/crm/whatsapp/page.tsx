import { redirect } from 'next/navigation';
import Whatsapp from '@/components/crm/Whatsapp';
import { getCrm } from '@/lib/crmServer';
import type { WhatsappOverview } from '@/lib/whatsapp';
import { whatsappOpenTo } from '@/lib/whatsappServer';

export const metadata = { title: 'WhatsApp' };
export const dynamic = 'force-dynamic';

export default async function CrmWhatsappPage() {
  const { ctx, sb, workspaceId } = await getCrm();
  if (!whatsappOpenTo(ctx.user)) redirect('/crm');
  const { data, error } = await sb.rpc('whatsapp_overview', { p_workspace: workspaceId });
  if (error) throw new Error(error.message);
  return <Whatsapp key={workspaceId} workspaceId={workspaceId} canConnect={ctx.workspace.role !== 'member'} initial={data as WhatsappOverview} />;
}
