import { X_INBOX } from '@/lib/xInbox';
import { redirect } from 'next/navigation';
import AnalyticsDashboard from '@/components/analytics/AnalyticsDashboard';
import { getFreePlan } from '@/lib/billing/freePlan';
import { fetchAnalyticsScope } from '@/lib/posts';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Analytics' };


export const dynamic = 'force-dynamic';

/**
 * Analytics loader: posts + channels + engagement snapshots + follower
 * snapshots, all server-side. Snapshot queries degrade to empty on error
 * (cards show "-"), they must never take the page down.
 */
export default async function AnalyticsPage() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  // ~6 months of follower history is plenty for the on-screen ranges; older
  // custom ranges simply carry the earliest available total forward.
  const historyFloor = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10);
  // The comment report filters by the same client-side range, so load a year
  // once. Capped to keep the payload predictable on large workspaces. Only
  // what the counts need: comment text and authors are fetched by the CSV
  // export on demand, not shipped with every page view. Own replies never
  // count, so they stay in the database.
  const commentFloor = new Date(Date.now() - 365 * 86400000).toISOString();
  const [{ posts, channels }, postStats, channelStats, followerHistory, comments, nativePosts, freePlan] = await Promise.all([
    fetchAnalyticsScope(sb, ctx.workspace.id, ctx.workspace.role),
    // saves/clicks arrive with p119; until that migration runs the wider
    // select fails, so fall back to the original columns instead of zeros.
    sb
      .from('post_stats')
      .select('post_id, channel_id, provider, likes, comments, shares, saves, clicks, views')
      .eq('workspace_id', ctx.workspace.id)
      .then(async (r) => {
        if (!r.error) return r.data ?? [];
        const old = await sb
          .from('post_stats')
          .select('post_id, channel_id, provider, likes, comments, shares, views')
          .eq('workspace_id', ctx.workspace.id);
        return old.error ? [] : (old.data ?? []);
      }),
    sb
      .from('channel_stats')
      .select('channel_id, provider, followers, fetched_at')
      .eq('workspace_id', ctx.workspace.id)
      .then((r) => (r.error ? [] : (r.data ?? []))),
    sb
      .from('channel_stats_history')
      .select('channel_id, provider, followers, captured_on')
      .eq('workspace_id', ctx.workspace.id)
      .gte('captured_on', historyFloor)
      .then((r) => (r.error ? [] : (r.data ?? []))),
    sb
      .from('comments')
      .select('id, channel_id, platform, created_at, status, is_own')
      .eq('workspace_id', ctx.workspace.id)
      .eq('is_own', false)
      .neq('platform', X_INBOX ? '' : 'x') // X rows only with the X inbox switch on
      .gte('created_at', commentFloor)
      .order('created_at', { ascending: false })
      .limit(5000)
      .then((r) => (r.error ? [] : (r.data ?? []))),
    // Posts made directly on the platform (p120): only the ones Sosial didn't
    // publish, Sosial's own are already in post_stats. Empty before p120.
    sb
      .from('channel_posts')
      .select('id, channel_id, provider, url, body, thumbnail, posted_at, likes, comments, shares, saves, clicks, views')
      .eq('workspace_id', ctx.workspace.id)
      .is('post_target_id', null)
      .is('deleted_at', null) // deleted on the network (p248)
      .order('posted_at', { ascending: false })
      .limit(3000)
      .then((r) => (r.error ? [] : (r.data ?? []))),
    getFreePlan(ctx.workspace.id),
  ]);
  return (
    <AnalyticsDashboard
      workspaceId={ctx.workspace.id}
      posts={posts}
      channels={channels}
      postStats={postStats as never}
      channelStats={channelStats as never}
      followerHistory={followerHistory as never}
      commentRows={comments as never}
      nativePosts={nativePosts as never}
      locked={freePlan.active}
    />
  );
}
