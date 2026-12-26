import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { PROVIDER_META, isPublishableProvider } from '@/lib/providers';
import { isOneTap } from '@/lib/substack';
import { channelAllowed, channelLimit } from '@/lib/chatAccess';
import { fetchLiveChannels } from '@/lib/posts';
import { canPostPhotos } from '@/lib/ttPhotoLogin';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const dynamic = 'force-dynamic';

/**
 * The workspace's connected channels. Includes inbox-only channels with
 * can_post=false so API clients can use them for comments, DMs, latest posts
 * and analytics; POST /api/v1/posts still only accepts publishable channels.
 * TikTok (tiktok_business) rows add photos_ready. One row per account.
 */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  return meterPaygCall(req, ctx, 'read', async () => {
    try {
      const admin = supabaseAdmin();
      const limit = await channelLimit(admin, ctx.workspaceId, ctx.createdBy);
      const live = await fetchLiveChannels(admin, ctx.workspaceId);
      const profileId = new URL(req.url).searchParams.get('profile_id');
      const ids = live.map((c) => c.id);
      const profileMap = new Map<string, string | null>();
      if (ids.length) {
        const { data: profs } = await admin
          .from('connected_channels')
          .select('id, api_profile_id')
          .eq('workspace_id', ctx.workspaceId)
          .in('id', ids);
        for (const r of (profs ?? []) as { id: string; api_profile_id: string | null }[]) {
          profileMap.set(r.id, r.api_profile_id);
        }
      }
      const list = profileId ? live.filter((c) => profileMap.get(c.id) === profileId) : live;
      return Response.json({
        channels: list.map((c) => {
          const canPost = isPublishableProvider(c.provider);
          return {
            id: c.id,
            provider: c.provider,
            label: PROVIDER_META[c.provider]?.label ?? c.provider,
            name: c.display_name,
            handle: c.handle,
            profile_id: profileMap.get(c.id) ?? null,
            // Also false for a channel the key's maker does not have in Team (p342).
            can_post: canPost && channelAllowed(limit, c.id),
            inbox_only: !canPost,
            // TikTok photo posts need the account's second (regular) TikTok
            // approval; videos post without it.
            ...(c.provider === 'tiktok_business' ? { photos_ready: canPostPhotos(c, live) } : {}),
            // The person finishes these posts with one tap; nothing goes out alone.
            ...(isOneTap(c.provider) ? { one_tap: true } : {}),
          };
        }),
      });
    } catch {
      return Response.json({ error: 'Could not list channels.' }, { status: 500 });
    }
  });
}
