import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { listBanksSummary } from '@/lib/bankService';
import { bankErrorResponse, needScope } from './shared';

export const dynamic = 'force-dynamic';

/** GET /api/v1/bank: the team's content banks with folders and item counts (bank:read). */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  const denied = needScope(ctx, 'bank:read');
  if (denied) return denied;
  try {
    return Response.json({ banks: await listBanksSummary(supabaseAdmin(), ctx.workspaceId) });
  } catch (e) {
    return bankErrorResponse(e);
  }
}
