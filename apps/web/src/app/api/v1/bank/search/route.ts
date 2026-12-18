import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { searchBank } from '@/lib/bankService';
import { bankErrorResponse, needScope } from '../shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/bank/search?q=shipping&bank_id=&limit=5 (bank:read)
 * The brand profile and "always used" items, plus the best matches for q.
 */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'bank:read');
  if (denied) return denied;
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  if (!q) return Response.json({ error: 'Pass what to search for as ?q=' }, { status: 400 });
  return meterPaygCall(req, ctx, 'read', async () => {
    try {
      const r = await searchBank(supabaseAdmin(), ctx.workspaceId, {
        query: q,
        bank_id: url.searchParams.get('bank_id'),
        limit: Number(url.searchParams.get('limit') ?? 5) || 5,
      });
      return Response.json(r);
    } catch (e) {
      return bankErrorResponse(e);
    }
  });
}
