import { redirect } from 'next/navigation';
import CampaignResults from '@/components/crm/CampaignResults';
import type { CampaignResult } from '@/lib/campaigns';
import { getCrm } from '@/lib/crmServer';
import { whatsappOpenTo } from '@/lib/whatsappServer';

export const metadata = { title: 'WhatsApp campaign' };
export const dynamic = 'force-dynamic';

/** How one campaign went (p376). A draft opens in the form instead. */
export default async function CrmWhatsappCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ ctx, sb }, { id }] = await Promise.all([getCrm(), params]);
  if (!whatsappOpenTo(ctx.user)) redirect('/crm');
  if (!/^[0-9a-f-]{36}$/.test(id)) redirect('/crm/whatsapp/campaigns');
  const { data } = await sb.rpc('whatsapp_campaign_get', { p_campaign: id });
  const c = data as CampaignResult | null;
  if (!c || c.test) redirect('/crm/whatsapp/campaigns');
  if (c.status === 'draft') redirect(`/crm/whatsapp/campaigns?number=${c.channelId}&draft=${c.id}`);
  return <CampaignResults initial={c} />;
}
