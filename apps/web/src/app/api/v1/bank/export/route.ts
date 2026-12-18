import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { exportBank } from '@/lib/bankService';
import { bankErrorResponse, needScope } from '../shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/bank/export?bank_id=&folder_id=&subfolders=true&format=md (bank:read)
 * A bank, or one folder of it, as Markdown (default) or JSON { markdown, items, left_out }.
 */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'bank:read');
  if (denied) return denied;
  const url = new URL(req.url);
  return meterPaygCall(req, ctx, 'read', async () => {
    try {
      const r = await exportBank(supabaseAdmin(), ctx.workspaceId, {
        bank_id: url.searchParams.get('bank_id'),
        folder_id: url.searchParams.get('folder_id'),
        include_subfolders: url.searchParams.get('subfolders') !== 'false',
        max_chars: Number(url.searchParams.get('max_chars')) || undefined,
      });
      if (url.searchParams.get('format') === 'json') {
        return Response.json({ bank: r.bank, markdown: r.markdown, items: r.included, left_out: r.omitted });
      }
      return new Response(r.markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
    } catch (e) {
      return bankErrorResponse(e);
    }
  });
}
