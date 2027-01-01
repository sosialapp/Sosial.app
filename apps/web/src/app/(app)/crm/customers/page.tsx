import Customers from '@/components/crm/Customers';
import { getCrm } from '@/lib/crmServer';

export const metadata = { title: 'Customers' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** People who bought (p378). ?person= opens the card of someone who never wrote. */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ person?: string }> }) {
  const [{ workspaceId, settings, team, leads }, sp] = await Promise.all([getCrm(), searchParams]);
  return <Customers key={workspaceId} workspaceId={workspaceId} settings={settings} team={team} leads={leads} person={UUID.test(sp.person ?? '') ? sp.person : undefined} />;
}
