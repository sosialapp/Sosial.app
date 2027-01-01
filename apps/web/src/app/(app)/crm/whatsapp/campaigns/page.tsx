import { redirect } from 'next/navigation';
import WhatsappCampaigns from '@/components/crm/WhatsappCampaigns';
import type { CampaignsData } from '@/lib/campaigns';
import { getCrm } from '@/lib/crmServer';
import type { WhatsappOverview } from '@/lib/whatsapp';
import { whatsappOpenTo } from '@/lib/whatsappServer';

export const metadata = { title: 'WhatsApp campaigns' };
export const dynamic = 'force-dynamic';

/** The campaigns of one number (p376): ?number=<channel id>, or the first one; ?draft=<id> opens that draft. */
export default async function CrmWhatsappCampaignsPage({ searchParams }: { searchParams: Promise<{ number?: string; draft?: string }> }) {
  const [{ ctx, sb, workspaceId }, sp] = await Promise.all([getCrm(), searchParams]);
  if (!whatsappOpenTo(ctx.user)) redirect('/crm');
  const { data: all, error } = await sb.rpc('whatsapp_overview', { p_workspace: workspaceId });
  if (error) throw new Error(error.message);
  const numbers = (all as WhatsappOverview).numbers;
  const number = numbers.find((n) => n.id === sp.number) ?? numbers[0];
  if (!number) redirect('/crm/whatsapp');
  const { data, error: err } = await sb.rpc('whatsapp_campaigns_get', { p_channel: number.id });
  if (err) throw new Error(err.message);
  return <WhatsappCampaigns key={`${number.id}:${sp.draft ?? ''}`} initial={data as CampaignsData} draft={sp.draft} numbers={numbers.map((n) => ({ id: n.id, label: n.name || n.phone || 'WhatsApp' }))} />;
}
