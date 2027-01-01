import { postLocked } from '@/lib/postAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { postingModeBlock, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { deletePostAction, getPostDetail, updatePostAction, type UpdateInput } from '@/lib/postActions';
import { actionResponse, badRequest, isPostId, needAnyScope, notFound, readJson, readTimezone } from '../shared';
import { meterPaygCall } from '@/lib/apiPaygMeter';
import { parseTiktokCover } from '@/lib/tiktokCover';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** One post with each channel's result: status, published URL, or the network's error. */
export async function GET(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needAnyScope(ctx, ['posts:read', 'posts:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();
  return meterPaygCall(req, ctx, 'read', async () =>
    actionResponse(await getPostDetail(supabaseAdmin(), ctx.workspaceId, id)),
  );
}

/**
 * Edit `text`, `title`, `tiktok_cover` and/or `scheduled_at`. Moving the time of a draft
 * schedules it. Sent or publishing posts can't be edited.
 */
export async function PATCH(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needAnyScope(ctx, ['posts:write']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();

  const b = await readJson(req);
  if (!b) return badRequest('Body must be a JSON object.');

  const input: UpdateInput = {};
  if (b.text !== undefined) {
    if (typeof b.text !== 'string' || !b.text.trim()) return badRequest('`text` must be a non-empty string.');
    if (b.text.length > 10000) return badRequest('`text` must be 10,000 characters or fewer.');
    input.content = b.text.trim();
  }
  if (b.title !== undefined) {
    if (typeof b.title !== 'string') return badRequest('`title` must be a string.');
    input.title = b.title.slice(0, 200);
  }
  if (b.scheduled_at !== undefined) {
    if (typeof b.scheduled_at !== 'string') return badRequest('`scheduled_at` must be an ISO timestamp.');
    input.scheduled_at = b.scheduled_at;
  }
  if (b.tiktok_cover !== undefined) {
    const parsed = parseTiktokCover(b.tiktok_cover);
    if ('error' in parsed) return badRequest(parsed.error);
    input.tiktok_cover = parsed.cover;
  }
  const tz = readTimezone(b.timezone);
  if (tz && typeof tz === 'object') return badRequest(tz.error);
  input.timezone = tz;

  if (input.content === undefined && input.title === undefined && input.scheduled_at === undefined && input.tiktok_cover === undefined) {
    return badRequest('Send at least one of `text`, `title`, `tiktok_cover` or `scheduled_at`.');
  }
  if (ctx.postingMode !== 'auto') {
    const { data: p } = await supabaseAdmin().from('posts').select('status').eq('id', id).eq('workspace_id', ctx.workspaceId).maybeSingle();
    if (input.scheduled_at !== undefined || (p as { status?: string } | null)?.status !== 'draft') {
      const held = postingModeBlock(ctx, 'change a post that is scheduled or going out');
      if (held) return held;
    }
  }
  return meterPaygCall(req, ctx, 'profile_write', async () =>
    actionResponse((await postLocked(supabaseAdmin(), ctx.workspaceId, ctx.createdBy, id)) ?? (await updatePostAction(supabaseAdmin(), ctx.workspaceId, id, input, ctx.createdBy))),
  );
}

/**
 * Delete a post from Sosial (not from the networks). Drafts, queued and
 * failed posts need posts:write; posts that already went out need
 * posts:delete, so an automation key can't wipe your publishing history.
 */
export async function DELETE(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needAnyScope(ctx, ['posts:write', 'posts:delete']);
  if (denied) return denied;
  const { id } = await params;
  if (!isPostId(id)) return notFound();

  return meterPaygCall(req, ctx, 'profile_write', async () => {
    const admin = supabaseAdmin();
    if (!ctx.scopes.includes('posts:delete')) {
      const { data } = await admin
        .from('posts')
        .select('status')
        .eq('id', id)
        .eq('workspace_id', ctx.workspaceId)
        .maybeSingle();
      const status = (data as { status: string } | null)?.status;
      if (!status) return notFound();
      if (status === 'sent' || status === 'partial') {
        return Response.json(
          { error: 'Deleting a published post needs the posts:delete permission.', code: 'insufficient_scope' },
          { status: 403 },
        );
      }
    }
    return actionResponse((await postLocked(admin, ctx.workspaceId, ctx.createdBy, id)) ?? (await deletePostAction(admin, ctx.workspaceId, id)));
  });
}
