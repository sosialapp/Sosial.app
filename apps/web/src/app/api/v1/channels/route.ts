import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { PROVIDER_META } from '@/lib/providers';
import { fetchLiveChannels } from '@/lib/posts';

export const dynamic = 'force-dynamic';

/**
 * The workspace's connected channels, so API clients (the Sosial content
 * bot, Zapier dropdowns) only offer networks that can actually be posted
 * to. One row per account; POST /api/v1/posts targets by provider.
 */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  try {
    const live = await fetchLiveChannels(supabaseAdmin(), ctx.workspaceId);
    return Response.json({
      channels: live.map((c) => ({
        id: c.id,
        provider: c.provider,
        label: PROVIDER_META[c.provider]?.label ?? c.provider,
        name: c.display_name,
        handle: c.handle,
      })),
    });
  } catch {
    return Response.json({ error: 'Could not list channels.' }, { status: 500 });
  }
}
