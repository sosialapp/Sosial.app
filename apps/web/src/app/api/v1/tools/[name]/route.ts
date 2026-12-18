import { z } from 'zod';
import { verifyApiKey, unauthorized } from '@/lib/apiAuth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { createMcpTools } from '@/lib/mcp/tools';
import { hasScope, TOOL_HINTS } from '@/lib/mcp/server';
import { fail, withLogging } from '@/lib/mcp/respond';
import { publicOrigin } from '@/lib/site';
import { meterPaygCall, type PaygCharge } from '@/lib/apiPaygMeter';
import { pricePostCreation } from '@/lib/apiPaygPostPricing';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Def = {
  scope: Parameters<typeof hasScope>[1];
  shape: Record<string, z.ZodTypeAny> | z.ZodObject<z.ZodRawShape>;
  summaryText: string;
  run: (args: never) => Promise<Record<string, unknown>>;
};

/** The key's acting user and role, same rule as /api/mcp. */
async function caller(ctx: NonNullable<Awaited<ReturnType<typeof verifyApiKey>>>) {
  const admin = supabaseAdmin();
  let userId = ctx.createdBy;
  if (!userId) {
    const { data: owner } = await admin.from('workspace_members').select('user_id')
      .eq('workspace_id', ctx.workspaceId).eq('role', 'owner').eq('status', 'active').limit(1).maybeSingle();
    userId = (owner as { user_id: string } | null)?.user_id ?? null;
  }
  if (!userId) return null;
  const { data: mem } = await admin.from('workspace_members').select('role')
    .eq('workspace_id', ctx.workspaceId).eq('user_id', userId).eq('status', 'active').maybeSingle();
  return { admin, userId, role: (mem as { role?: string } | null)?.role ?? 'member' };
}

const DEFAULT_SCOPES = ['posts:read', 'posts:write', 'posts:schedule', 'channels:read', 'media:read', 'bank:read'];

/**
 * p258 · Every MCP tool as a REST call: POST /api/v1/tools/{name} with the
 * tool's arguments as the JSON body. Same code, scopes, posting mode, rate
 * limits and response envelope as MCP, so anything an AI can do over MCP a
 * script can do here. GET /api/v1/tools lists them.
 */
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const who = await caller(ctx);
  if (!who) return Response.json(fail('unauthenticated', 'Workspace has no active owner.'), { status: 401 });
  const { name } = await params;
  const tools = createMcpTools({
    sb: await createClient(),
    admin: who.admin,
    workspaceId: ctx.workspaceId,
    userId: who.userId,
    keyId: ctx.keyId,
    role: who.role,
    postingMode: ctx.postingMode,
    origin: publicOrigin(req),
    billingMode: ctx.billingMode,
  });
  const def = (tools as Record<string, Def>)[name];
  if (!def || !Object.prototype.hasOwnProperty.call(tools, name)) {
    return Response.json(fail('not_found', `No tool named ${name}. GET /api/v1/tools lists them.`), { status: 404 });
  }
  const scopes = ctx.scopes.length ? ctx.scopes : DEFAULT_SCOPES;
  if (!hasScope(scopes, def.scope)) {
    return Response.json(fail('insufficient_scope', `This key needs the ${def.scope} permission. Create a key with it under Team, API keys.`), { status: 403 });
  }
  let body: unknown = {};
  const raw = await req.text();
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch {
      return Response.json(fail('validation_failed', 'Body must be JSON.'), { status: 400 });
    }
  }
  const schema = def.shape instanceof z.ZodObject ? def.shape : z.object(def.shape);
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    return Response.json(fail('validation_failed', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')), { status: 400 });
  }
  const PAYG_TOOLS = new Set([
    'create_post', 'update_post', 'schedule_post', 'unschedule_post', 'delete_post',
    'get_post', 'get_scheduled_posts', 'get_channels', 'get_channel_status', 'get_media',
    'list_comments', 'reply_to_comment', 'hide_comment', 'list_conversations', 'list_messages',
    'reply_to_message', 'dm_commenter', 'start_conversation', 'get_message_request',
    'list_mentions', 'list_channel_posts', 'delete_channel_post',
    'list_content_banks', 'search_content_bank', 'read_content_bank', 'get_analytics',
  ]);
  if (ctx.billingMode === 'payg' && !PAYG_TOOLS.has(name)) {
    return Response.json(
      { error: `Tool ${name} is not available on PAYG keys because it stores permanent workspace content or settings.`, code: 'payg_not_available' },
      { status: 403 },
    );
  }

  let charge: PaygCharge = 'profile_write';
  const hints = TOOL_HINTS[name as keyof typeof TOOL_HINTS];
  if (hints?.readOnly) {
    charge = 'read';
  } else if (name === 'reply_to_comment') {
    charge = 'comment_reply';
  } else if (name === 'hide_comment') {
    charge = 'comment_moderate';
  } else if (name === 'reply_to_message' || name === 'dm_commenter') {
    charge = 'dm_send';
  } else if (name === 'start_conversation') {
    charge = 'dm_start';
  } else if (name === 'delete_channel_post') {
    charge = 'remote_edit_delete';
  } else if (name === 'create_post') {
    const data = parsed.data as {
      channel_ids?: string[];
      content?: string;
      publish_now?: boolean;
      scheduled_at?: string;
    };
    const ids = Array.isArray(data.channel_ids) ? data.channel_ids : [];
    const { data: rows } = await who.admin
      .from('connected_channels')
      .select('provider')
      .eq('workspace_id', ctx.workspaceId)
      .in('id', ids);
    const channels = ((rows ?? []) as { provider: string }[]).map((r) => ({ provider: r.provider }));
    const mode =
      ctx.postingMode === 'draft'
        ? 'draft'
        : ctx.postingMode === 'approve'
          ? 'approve'
          : data.publish_now
            ? 'now'
            : data.scheduled_at
              ? 'schedule'
              : 'draft';
    charge = pricePostCreation({
      providers: channels.map((c) => c.provider),
      channels,
      text: String(data.content ?? ''),
      mode,
    });
  }

  return meterPaygCall(req, ctx, charge, async () => {
    const res = await withLogging(who.admin, ctx.keyId, ctx.workspaceId, who.userId, name, () => def.run(parsed.data as never))();
    const code = (res as { error_code?: string }).error_code;
    const status = !code ? 200
      : code === 'not_found' ? 404
      : code === 'forbidden' || code === 'insufficient_scope' ? 403
      : code === 'rate_limited' ? 429
      : code === 'confirmation_required' ? 409
      : code === 'payg_not_available' ? 403
      : code === 'internal_error' ? 500
      : 400;
    return Response.json(res, { status });
  });
}

