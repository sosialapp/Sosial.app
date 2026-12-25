import { redirect } from 'next/navigation';
import Composer from '@/components/Composer';
import { fetchPostingChannels } from '@/lib/posts';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Composer' };


export default async function ComposerPage() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const channels = await fetchPostingChannels(sb, ctx.workspace.id, ctx.workspace.role);
  return (
    <Composer
      channels={channels}
      workspaceId={ctx.workspace.id}
      userId={ctx.user.id}
      role={ctx.workspace.role}
    />
  );
}
