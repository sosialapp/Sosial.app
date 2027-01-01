import CrmHome from '@/components/crm/CrmHome';
import { getCrm } from '@/lib/crmServer';
import { whatsappOpenTo } from '@/lib/whatsappServer';

export const metadata = { title: 'CRM' };
export const dynamic = 'force-dynamic';

export default async function CrmPage() {
  const { ctx, workspaceId, settings } = await getCrm();
  return <CrmHome key={workspaceId} workspaceId={workspaceId} settings={settings} whatsapp={whatsappOpenTo(ctx.user)} />;
}
