import { postLocked } from '@/lib/postAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { postingModeBlock, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { schedulePostAction } from '@/lib/postActions';
import { actionResponse, badRequest, isPostId, needAnyScope, notFound, readJson, readTimezone } from '../../shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/** Schedule a draft (or move a queued post) to `scheduled_at`, at least 5 minutes ahead. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const held = postingModeBlock(ctx, 'schedule posts');
  if (held) return held;
  const denied = needAnyScope(ctx, ['posts:schedule', 'posts:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();

  const b = await readJson(req);
  if (!b) return badRequest('Body must be a JSON object.');
  if (typeof b.scheduled_at !== 'string') return badRequest('`scheduled_at` (ISO timestamp) is required.');
  const scheduledAt = b.scheduled_at;
  const tz = readTimezone(b.timezone);
  if (tz && typeof tz === 'object') return badRequest(tz.error);

  return meterPaygCall(req, ctx, 'profile_write', async () =>
    actionResponse((await postLocked(supabaseAdmin(), ctx.workspaceId, ctx.createdBy, id)) ?? (await schedulePostAction(supabaseAdmin(), ctx.workspaceId, id, scheduledAt, tz, ctx.createdBy))),
  );
}
