import { redirect } from 'next/navigation';
import WhatsappTemplates from '@/components/crm/WhatsappTemplates';
import { getCrm } from '@/lib/crmServer';
import type { TemplatesData } from '@/lib/templates';
import type { WhatsappOverview } from '@/lib/whatsapp';
import { whatsappOpenTo } from '@/lib/whatsappServer';

export const metadata = { title: 'WhatsApp templates' };
export const dynamic = 'force-dynamic';

/** The message templates of one number (p375): ?number=<channel id>, or the first one. */
export default async function CrmWhatsappTemplatesPage({ searchParams }: { searchParams: Promise<{ number?: string }> }) {
  const [{ ctx, sb, workspaceId }, sp] = await Promise.all([getCrm(), searchParams]);
  if (!whatsappOpenTo(ctx.user)) redirect('/crm');
  const { data: all, error } = await sb.rpc('whatsapp_overview', { p_workspace: workspaceId });
  if (error) throw new Error(error.message);
  const numbers = (all as WhatsappOverview).numbers;
  const number = numbers.find((n) => n.id === sp.number) ?? numbers[0];
  if (!number) redirect('/crm/whatsapp');
  const { data, error: err } = await sb.rpc('whatsapp_templates_get', { p_channel: number.id });
  if (err) throw new Error(err.message);
  return <WhatsappTemplates key={number.id} initial={data as TemplatesData} numbers={numbers.map((n) => ({ id: n.id, label: n.name || n.phone || 'WhatsApp' }))} />;
}
