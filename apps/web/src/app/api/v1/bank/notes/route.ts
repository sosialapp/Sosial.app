import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { addBankNote } from '@/lib/bankService';
import { getEntitlement } from '@/lib/billing/entitlement';
import { BANK_ITEM_LIMITS, type BankUseFor } from '@/lib/contentBank';
import { bankErrorResponse, needScope } from '../shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/bank/notes (bank:write)
 * { title, text, bank_id?, folder_id?, use_for?: "facts"|"style"|"both", always_use? }
 * → 201 { bank, item }. Adds only. The plan's item limit applies (409 when full).
 */
export async function POST(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  if (ctx.billingMode === 'payg') {
    return Response.json(
      { error: 'Content bank writes are not available on PAYG keys because this route stores permanent content.', code: 'payg_not_available' },
      { status: 403 },
    );
  }
  const denied = needScope(ctx, 'bank:write');
  if (denied) return denied;
  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Body must be JSON.' }, { status: 400 });
  }
  const text = typeof b.text === 'string' ? b.text : '';
  if (!text.trim()) return Response.json({ error: 'text is required.' }, { status: 400 });
  const useFor = ['facts', 'style', 'both'].includes(String(b.use_for)) ? (b.use_for as BankUseFor) : undefined;
  return meterPaygCall(req, ctx, 'profile_write', async () => {
    try {
      const { plan } = await getEntitlement(ctx.workspaceId);
      const r = await addBankNote(
        supabaseAdmin(),
        ctx.workspaceId,
        ctx.createdBy,
        {
          title: typeof b.title === 'string' ? b.title : '',
          text,
          bank_id: typeof b.bank_id === 'string' ? b.bank_id : null,
          folder_id: typeof b.folder_id === 'string' ? b.folder_id : null,
          use_for: useFor,
          always_use: b.always_use === true,
        },
        BANK_ITEM_LIMITS[plan],
      );
      return Response.json(r, { status: 201 });
    } catch (e) {
      return bankErrorResponse(e);
    }
  });
}
