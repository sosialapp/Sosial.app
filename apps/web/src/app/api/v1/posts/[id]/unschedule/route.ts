import { postLocked } from '@/lib/postAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { postingModeBlock, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { unschedulePostAction } from '@/lib/postActions';
import { actionResponse, isPostId, needAnyScope, notFound } from '../../shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/** Take a queued post off the schedule; it goes back to draft. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const held = postingModeBlock(ctx, 'unschedule posts');
  if (held) return held;
  const denied = needAnyScope(ctx, ['posts:schedule', 'posts:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();
  return meterPaygCall(req, ctx, 'profile_write', async () =>
    actionResponse((await postLocked(supabaseAdmin(), ctx.workspaceId, ctx.createdBy, id)) ?? (await unschedulePostAction(supabaseAdmin(), ctx.workspaceId, id))),
  );
}
