import { redirect } from 'next/navigation';
import ApiKeysManager from '@/components/ApiKeysManager';
import CommunitySections from '@/components/CommunitySections';
import McpSection from '@/components/McpSection';
import { getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'API & MCP' };
export const dynamic = 'force-dynamic';

/** API keys and the MCP connector, next to Automation in the Community pills. */
export default async function ApiPage() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const canManage = ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <CommunitySections value="api" />
      </div>
      <div className="space-y-6 pt-2">
        <McpSection canManage={canManage} />
        <ApiKeysManager canManage={canManage} />
      </div>
    </div>
  );
}
