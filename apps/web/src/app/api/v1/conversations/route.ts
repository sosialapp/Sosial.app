import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelLimit } from '@/lib/chatAccess';
import { postingModeBlock, unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { findDmChannel, listConversations, queueStartConversation } from '@/lib/inboxApi';
import { apiResponse, isUuid, needScope } from '../shared-inbox';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/conversations (p248): direct-message threads on the team's
 * channels, newest first, each with its last message.
 * Query: channel_id, unread_only=true, limit (1-50, default 20), cursor.
 * Needs messages:read.
 */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const denied = needScope(ctx, 'messages:read', ['messages:write']);
  if (denied) return denied;
  const u = new URL(req.url);
  const channel = u.searchParams.get('channel_id');
  if (channel && !isUuid(channel)) return Response.json({ error: 'channel_id must be a channel id.', code: 'validation_failed' }, { status: 422 });
  const off = Number.parseInt(u.searchParams.get('cursor') ?? '0', 10);
  const lim = Number.parseInt(u.searchParams.get('limit') ?? '20', 10);
  return meterPaygCall(req, ctx, 'read', async () => {
    const admin = supabaseAdmin();
    return apiResponse(await listConversations(admin, ctx.workspaceId, {
      channels: await channelLimit(admin, ctx.workspaceId, ctx.createdBy),
      channelId: channel ?? undefined,
      unreadOnly: u.searchParams.get('unread_only') === 'true',
      limit: Number.isFinite(lim) ? lim : 20,
      offset: Number.isFinite(off) ? off : 0,
    }));
  });
}

/**
 * POST /api/v1/conversations (p251): start a new DM.
 * Body: {"channel_id": "...", "recipient": "alice.bsky.social", "text": "..."}.
 * Bluesky, Mastodon, Telegram (people who started your bot, numeric id) and
 * VK; Facebook and Instagram never allow it. 202 with a request_id; poll
 * GET /api/v1/message-requests/{id}. Needs messages:write and a paid plan.
 */
export async function POST(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const held = postingModeBlock(ctx, 'start conversations');
  if (held) return held;
  const denied = needScope(ctx, 'messages:write');
  if (denied) return denied;
  let b: { channel_id?: unknown; recipient?: unknown; text?: unknown } = {};
  try {
    b = (await req.json()) as typeof b;
  } catch {
    /* validated below */
  }
  const channel = typeof b.channel_id === 'string' ? b.channel_id : '';
  const recipient = typeof b.recipient === 'string' ? b.recipient.trim() : '';
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (!isUuid(channel) || !recipient || recipient.length > 200 || !text || text.length > 2000) {
    return Response.json(
      { error: 'Send {"channel_id", "recipient", "text"}: a channel id, who it is for, and 1 to 2000 characters.', code: 'validation_failed' },
      { status: 422 },
    );
  }
  return meterPaygCall(req, ctx, 'dm_start', async () => {
    const admin = supabaseAdmin();
    const ch = await findDmChannel(admin, ctx.workspaceId, channel, await channelLimit(admin, ctx.workspaceId, ctx.createdBy));
    if (!ch.ok) return apiResponse(ch);
    return apiResponse(await queueStartConversation(admin, ch.data, recipient, text, ctx.billingMode === 'payg'), 202);
  });
}
