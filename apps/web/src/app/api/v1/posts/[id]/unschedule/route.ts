import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { unschedulePostAction } from '@/lib/postActions';
import { actionResponse, isPostId, needAnyScope, notFound } from '../../shared';

export const dynamic = 'force-dynamic';

/** Take a queued post off the schedule; it goes back to draft. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  const denied = needAnyScope(ctx, ['posts:schedule', 'posts:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();
  return actionResponse(await unschedulePostAction(supabaseAdmin(), ctx.workspaceId, id));
}
