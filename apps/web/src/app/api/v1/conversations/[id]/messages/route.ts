import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelLimit } from '@/lib/chatAccess';
import { postingModeBlock, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { checkMessageReply, listMessages, queueMessageReply } from '@/lib/inboxApi';
import { apiResponse, isUuid, needScope } from '../../../shared-inbox';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };
const notFound = () => Response.json({ error: 'Conversation not found.', code: 'not_found' }, { status: 404 });

/**
 * GET /api/v1/conversations/{id}/messages (p248): the thread, newest first.
 * direction is "in" (from the person) or "out" (from the channel).
 * Query: limit (1-100, default 30). Needs messages:read.
 */
export async function GET(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'messages:read', ['messages:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const lim = Number.parseInt(new URL(req.url).searchParams.get('limit') ?? '30', 10);
  return meterPaygCall(req, ctx, 'read', async () => {
    const admin = supabaseAdmin();
    return apiResponse(await listMessages(admin, ctx.workspaceId, id, Number.isFinite(lim) ? lim : 30, await channelLimit(admin, ctx.workspaceId, ctx.createdBy)));
  });
}

/**
 * POST /api/v1/conversations/{id}/messages (p248): reply privately as the
 * channel. Body: {"text": "..."} (1-2000 characters). Sent by the worker
 * within seconds; 202 means queued. Facebook and Instagram only allow a
 * reply within 24 hours of the person's last message. Needs messages:write.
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
  if (!isUuid(id)) return notFound();
  let text = '';
  try {
    const b = (await req.json()) as { text?: unknown };
    if (typeof b.text === 'string') text = b.text;
  } catch {
    /* validated below */
  }
  if (!text.trim() || text.trim().length > 2000) {
    return Response.json({ error: 'Send {"text": "..."} with 1 to 2000 characters.', code: 'validation_failed' }, { status: 422 });
  }
  return meterPaygCall(req, ctx, 'dm_send', async () => {
    const admin = supabaseAdmin();
    const target = await checkMessageReply(admin, ctx.workspaceId, id, await channelLimit(admin, ctx.workspaceId, ctx.createdBy));
    if (!target.ok) return apiResponse(target);
    return apiResponse(await queueMessageReply(admin, target.data, text, ctx.billingMode === 'payg'), 202);
  });
}
