import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { checkChannelPostDelete, queueChannelPostDelete } from '@/lib/inboxApi';
import { apiResponse, creatorRole, isUuid, needScope } from '../../shared-inbox';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * DELETE /api/v1/channel-posts/{id} (p248): delete the post ON THE NETWORK,
 * made in Sosial or not. It disappears for everyone and cannot be undone
 * (WordPress: moved to trash; Dev.to: unpublished; TikTok: not possible).
 * 202 means queued; the post leaves the list once the network confirms.
 * Needs posts:delete, and the key's creator must be an owner or admin.
 */
export async function DELETE(req: Request, { params }: Ctx) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'posts:delete');
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: 'Post not found.', code: 'not_found' }, { status: 404 });
  return meterPaygCall(req, ctx, 'remote_edit_delete', async () => {
    const admin = supabaseAdmin();
    // Keys without a creator (old Zapier keys) count as the team's owner.
    const role = (await creatorRole(ctx)) ?? 'owner';
    const post = await checkChannelPostDelete(admin, ctx.workspaceId, id, role);
    if (!post.ok) return apiResponse(post);
    return apiResponse(await queueChannelPostDelete(admin, post.data), 202);
  });
}
