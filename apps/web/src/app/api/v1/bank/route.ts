import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { listBanksSummary } from '@/lib/bankService';
import { bankErrorResponse, needScope } from './shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/** GET /api/v1/bank: the team's content banks with folders and item counts (bank:read). */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'bank:read');
  if (denied) return denied;
  return meterPaygCall(req, ctx, 'read', async () => {
    try {
      return Response.json({ banks: await listBanksSummary(supabaseAdmin(), ctx.workspaceId) });
    } catch (e) {
      return bankErrorResponse(e);
    }
  });
}
