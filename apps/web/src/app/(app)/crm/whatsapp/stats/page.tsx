import { redirect } from 'next/navigation';
import WhatsappStats from '@/components/crm/WhatsappStats';
import { getCrm } from '@/lib/crmServer';
import type { WhatsappOverview } from '@/lib/whatsapp';
import { whatsappOpenTo } from '@/lib/whatsappServer';
import { readDays, type WhatsappStats as Stats } from '@/lib/whatsappStats';

export const metadata = { title: 'WhatsApp stats' };
export const dynamic = 'force-dynamic';

/** The stats of one number (p373): ?number=<channel id>, or the first one, and ?days=7, 30 or 90. */
export default async function CrmWhatsappStatsPage({ searchParams }: { searchParams: Promise<{ number?: string; days?: string }> }) {
  const [{ ctx, sb, workspaceId }, sp] = await Promise.all([getCrm(), searchParams]);
  if (!whatsappOpenTo(ctx.user)) redirect('/crm');
  const { data: all, error } = await sb.rpc('whatsapp_overview', { p_workspace: workspaceId });
  if (error) throw new Error(error.message);
  const numbers = (all as WhatsappOverview).numbers;
  const number = numbers.find((n) => n.id === sp.number) ?? numbers[0];
  if (!number) redirect('/crm/whatsapp');
  const { data, error: err } = await sb.rpc('whatsapp_stats', { p_channel: number.id, p_days: readDays(sp.days) });
  if (err) throw new Error(err.message);
  return <WhatsappStats key={number.id} initial={data as Stats} numbers={numbers.map((n) => ({ id: n.id, label: n.name || n.phone || 'WhatsApp' }))} />;
}
