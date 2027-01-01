import Leads from '@/components/crm/Leads';
import { getCrm } from '@/lib/crmServer';
import { fetchChatChannels } from '@/lib/posts';

export const metadata = { title: 'Leads' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** ?person= opens the card of someone from a list who never wrote (p374). */
export default async function LeadsPage({ searchParams }: { searchParams: Promise<{ person?: string }> }) {
  const [{ sb, workspaceId, settings, team, leads }, sp] = await Promise.all([getCrm(), searchParams]);
  const channels = await fetchChatChannels(sb, workspaceId);
  return (
    <Leads
      key={workspaceId}
      workspaceId={workspaceId}
      settings={settings}
      team={team}
      leads={leads}
      numbers={channels.filter((c) => c.provider === 'whatsapp').map((c) => ({ id: c.id, name: c.display_name || c.handle || 'WhatsApp', phone: c.handle ?? null }))}
      person={UUID.test(sp.person ?? '') ? sp.person : undefined}
    />
  );
}
