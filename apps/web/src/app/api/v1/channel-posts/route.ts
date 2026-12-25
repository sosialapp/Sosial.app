import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { channelLimit } from '@/lib/chatAccess';
import { listChannelPosts } from '@/lib/inboxApi';
import { apiResponse, isUuid, needScope } from '../shared-inbox';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/channel-posts?channel_id=... (p248): the latest posts (up to
 * 50) on one channel, made in Sosial or directly on the network, with
 * likes, comments, shares and views. A stale list (older than 10 minutes)
 * is refreshed in the background: refreshing: true. Needs posts:read
 * (posts:write keys from before scopes also work).
 */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'posts:read', ['posts:write', 'posts:schedule']);
  if (denied) return denied;
  const u = new URL(req.url);
  const channel = u.searchParams.get('channel_id');
  if (!isUuid(channel)) return Response.json({ error: 'Pass channel_id (from GET /api/v1/channels).', code: 'validation_failed' }, { status: 422 });
  const lim = Number.parseInt(u.searchParams.get('limit') ?? '50', 10);
  const admin = supabaseAdmin();
  const { data: ch } = await admin
    .from('connected_channels')
    .select('provider')
    .eq('id', channel)
    .eq('workspace_id', ctx.workspaceId)
    .maybeSingle();
  const charge = (ch as { provider?: string } | null)?.provider === 'x' ? 'x_read' : 'read';
  return meterPaygCall(req, ctx, charge, async () =>
    apiResponse(await listChannelPosts(admin, ctx.workspaceId, channel, Number.isFinite(lim) ? lim : 50, await channelLimit(admin, ctx.workspaceId, ctx.createdBy))),
  );
}
