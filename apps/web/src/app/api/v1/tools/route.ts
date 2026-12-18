import { verifyApiKey, unauthorized } from '@/lib/apiAuth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { createMcpTools } from '@/lib/mcp/tools';
import { hasScope, TOOL_HINTS } from '@/lib/mcp/server';
import { POSTING_MODE_INFO } from '@/lib/postingMode';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

const DEFAULT_SCOPES = ['posts:read', 'posts:write', 'posts:schedule', 'channels:read', 'media:read', 'bank:read'];

/** p258 · The tools this key can call with POST /api/v1/tools/{name}. */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  return meterPaygCall(req, ctx, 'read', async () => {
    const tools = createMcpTools({
      sb: await createClient(),
      admin: supabaseAdmin(),
      workspaceId: ctx.workspaceId,
      userId: ctx.createdBy ?? '',
      keyId: ctx.keyId,
      role: 'member',
      postingMode: ctx.postingMode,
    });
    const scopes = ctx.scopes.length ? ctx.scopes : DEFAULT_SCOPES;
    const list = Object.entries(tools)
      .filter(([, d]) => hasScope(scopes, (d as { scope: Parameters<typeof hasScope>[1] }).scope))
      .map(([name, d]) => ({
        name,
        title: TOOL_HINTS[name as keyof typeof TOOL_HINTS]?.title ?? name,
        scope: (d as { scope: string }).scope,
        read_only: TOOL_HINTS[name as keyof typeof TOOL_HINTS]?.readOnly ?? false,
        description: (d as { summaryText: string }).summaryText,
        endpoint: `/api/v1/tools/${name}`,
      }));
    return Response.json({
      posting_mode: { value: ctx.postingMode, ...POSTING_MODE_INFO[ctx.postingMode] },
      tools: list,
    });
  });
}
