import { redirect } from 'next/navigation';
import CommunityInbox from '@/components/CommunityInbox';
import { fetchLiveChannels } from '@/lib/posts';
import { getEntitlement } from '@/lib/billing/entitlement';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Community' };
export const dynamic = 'force-dynamic';

/**
 * Community (web parity with the mobile screen): Comments is the cached
 * platform-comments pipeline; Messages is the live stateless DM inbox
 * (paid plans only — the gate is re-enforced server-side in the edge
 * functions, the plan here only picks which UI renders).
 */
export default async function CommunityPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sp = await searchParams;
  const initialTab = sp?.tab === 'messages' ? 'messages' : 'comments';
  const sb = await createClient();
  const [channels, ent, allowed] = await Promise.all([
    fetchLiveChannels(sb, ctx.workspace.id),
    getEntitlement(ctx.workspace.id),
    ctx.workspace.role === 'member' ? sb.rpc('my_channel_ids') : null,
  ]);
  // Comments and chats follow the channels this person has in Team (p339, p341). The database
  // decides; this only keeps the others out of the pickers.
  const usable = !allowed || allowed.error ? null : new Set((allowed.data ?? []) as string[]);
  const mine = usable ? channels.filter((c) => usable.has(c.id)) : channels;
  // The title lives in community/layout.tsx so it stays put when switching
  // to Auto-replies (its own route) and back.
  return (
    <CommunityInbox
      channels={channels}
      mine={mine}
      workspaceId={ctx.workspace.id}
      plan={ent.plan}
      initialTab={initialTab}
    />
  );
}
