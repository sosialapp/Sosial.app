import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { schedulePostAction } from '@/lib/postActions';
import { actionResponse, badRequest, isPostId, needAnyScope, notFound, readJson, readTimezone } from '../../shared';

export const dynamic = 'force-dynamic';

/** Schedule a draft (or move a queued post) to `scheduled_at`, at least 5 minutes ahead. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  const denied = needAnyScope(ctx, ['posts:schedule', 'posts:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();

  const b = await readJson(req);
  if (!b) return badRequest('Body must be a JSON object.');
  if (typeof b.scheduled_at !== 'string') return badRequest('`scheduled_at` (ISO timestamp) is required.');
  const tz = readTimezone(b.timezone);
  if (tz && typeof tz === 'object') return badRequest(tz.error);

  return actionResponse(await schedulePostAction(supabaseAdmin(), ctx.workspaceId, id, b.scheduled_at, tz));
}
