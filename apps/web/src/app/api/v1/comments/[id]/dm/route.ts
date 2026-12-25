import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelLimit } from '@/lib/chatAccess';
import { postingModeBlock, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { findComment, queuePrivateReply } from '@/lib/inboxApi';
import { apiResponse, isUuid, needScope } from '../../../shared-inbox';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/comments/{id}/dm (p251): a private DM to the comment's author.
 * Body: {"text": "..."} (1-2000 characters). 202 means queued. Facebook and
 * Instagram allow one per comment, within 7 days. Needs messages:write and a
 * paid plan.
 */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const held = postingModeBlock(ctx, 'send direct messages');
  if (held) return held;
  const denied = needScope(ctx, 'messages:write');
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: 'Comment not found.', code: 'not_found' }, { status: 404 });
  let text = '';
  try {
    const b = (await req.json()) as { text?: unknown };
    if (typeof b.text === 'string') text = b.text.trim();
  } catch {
    /* validated below */
  }
  if (!text || text.length > 2000) {
    return Response.json({ error: 'Send {"text": "..."} with 1 to 2000 characters.', code: 'validation_failed' }, { status: 422 });
  }
  return meterPaygCall(req, ctx, 'dm_send', async () => {
    const admin = supabaseAdmin();
    const cm = await findComment(admin, ctx.workspaceId, id, await channelLimit(admin, ctx.workspaceId, ctx.createdBy));
    if (!cm.ok) return apiResponse(cm);
    return apiResponse(await queuePrivateReply(admin, cm.data, text, ctx.billingMode === 'payg'), 202);
  });
}
