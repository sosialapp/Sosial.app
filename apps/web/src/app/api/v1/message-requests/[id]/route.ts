import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelLimit } from '@/lib/chatAccess';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { getDmRequest } from '@/lib/inboxApi';
import { apiResponse, isUuid, needScope } from '../../shared-inbox';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/message-requests/{id} (p251): queued, sent or failed. Needs messages:read. */
export async function GET(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'messages:read', ['messages:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: 'Not found.', code: 'not_found' }, { status: 404 });
  return meterPaygCall(req, ctx, 'read', async () => {
    const admin = supabaseAdmin();
    return apiResponse(await getDmRequest(admin, ctx.workspaceId, id, await channelLimit(admin, ctx.workspaceId, ctx.createdBy)));
  });
}
