import { supabaseAdmin } from '@/lib/supabase/admin';
import type { ApiKeyContext } from '@/lib/apiAuth';
import { STATUS, type ApiResult } from '@/lib/inboxApi';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string | null | undefined): s is string => !!s && UUID.test(s);

/** p248: DMs need messages:read / messages:write (write implies read). */
export function needScope(ctx: ApiKeyContext, scope: string, implied: string[] = []): Response | null {
  if (ctx.scopes.includes(scope) || implied.some((s) => ctx.scopes.includes(s))) return null;
  return Response.json(
    { error: `This API key needs the ${scope} permission. Create a key with it in Team → API keys.`, code: 'insufficient_scope' },
    { status: 403 },
  );
}

export function apiResponse<T>(r: ApiResult<T>, okStatus = 200): Response {
  if (r.ok) return Response.json(r.data, { status: okStatus });
  return Response.json({ error: r.message, code: r.code }, { status: STATUS[r.code] });
}

/** The key creator's role in the team the call runs in (null: unknown). */
export async function creatorRole(ctx: ApiKeyContext): Promise<string | null> {
  if (!ctx.createdBy) return null;
  const { data } = await supabaseAdmin()
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', ctx.workspaceId)
    .eq('user_id', ctx.createdBy)
    .maybeSingle();
  return (data as { role?: string } | null)?.role ?? 'none';
}
