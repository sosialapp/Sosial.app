import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import type { PlanKey } from './plans';
import { getEffectiveLimits } from './effective';

/**
 * Usage tracking.
 *
 * The USAGE PERIOD is a calendar month ('YYYY-MM', UTC) and is deliberately
 * separate from the BILLING PERIOD: an annual subscriber renews yearly but
 * their AI credit allowance still resets every month. Limits come from the
 * canonical plan config (null = unlimited).
 *
 * Scheduled posts are counted PER CONNECTED CHANNEL and are not a monthly
 * bucket: a slot is taken while a post is a draft/queued/publishing and is
 * freed the moment it publishes. So the count is derived live from
 * post_targets rather than stored in usage_counters.
 */

export interface ChannelScheduledUsage {
  channelId: string;
  scheduled: number;
}

export interface UsageSnapshot {
  /** calendar-month bucket 'YYYY-MM' (UTC) */
  month: string;
  /** monthly credits used by all workspaces of the paying account (p356) */
  aiCreditsUsed: number;
  aiCreditsLimit: number | null;
  /** what is left in all: monthly credits plus bought ones */
  aiCreditsRemaining: number | null;
  /** bought credits left; they never expire */
  creditsBought: number;
  /** false when X posts are paid elsewhere (pay as you go, self-hosted) */
  xUsesCredits: boolean;
  /** free trial: X posts start after the first payment */
  xWaitsForPayment: boolean;
  scheduledPerChannelLimit: number | null;
  /** non-published scheduled posts, per channel */
  channels: ChannelScheduledUsage[];
  scheduledTotal: number;
  /** connected accounts vs the plan's channel cap */
  channelsConnected: number;
  channelsLimit: number | null;
}

/** Current usage-month bucket, UTC. */
export function usageMonth(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Target states that still occupy a scheduled slot (sent/skipped are freed). */
const OCCUPYING_TARGET_STATES = new Set(['needs_approval', 'queued', 'publishing']);

export async function getUsage(workspaceId: string, plan: PlanKey): Promise<UsageSnapshot> {
  const month = usageMonth();
  const effective = await getEffectiveLimits(workspaceId, plan);
  // Self-hosted installs pay for their own AI: no monthly limit (p205).
  const limit = effective.limits.aiCredits;
  const out: UsageSnapshot = {
    month,
    aiCreditsUsed: 0,
    aiCreditsLimit: limit,
    aiCreditsRemaining: limit === null ? null : limit,
    creditsBought: 0,
    xUsesCredits: false,
    xWaitsForPayment: false,
    scheduledPerChannelLimit: effective.limits.scheduledPostsPerChannel,
    channels: [],
    scheduledTotal: 0,
    channelsConnected: 0,
    channelsLimit: effective.limits.channels,
  };

  const admin = supabaseAdmin();

  try {
    const { data } = await admin.rpc('credit_status', { p_workspace_id: workspaceId });
    const s = (data ?? {}) as { used?: number; bought?: number; x_uses_credits?: boolean; x_waits_for_payment?: boolean };
    out.aiCreditsUsed = Number(s.used ?? 0);
    out.creditsBought = Number(s.bought ?? 0);
    out.xUsesCredits = s.x_uses_credits === true;
    out.xWaitsForPayment = s.x_waits_for_payment === true;
    out.aiCreditsRemaining = limit === null ? null : Math.max(0, limit - out.aiCreditsUsed) + out.creditsBought;
  } catch {
    // usage read failing must never break the page, treat as zero
  }

  try {
    const { data } = await admin
      .from('post_targets')
      .select('channel_id, status, posts!inner(workspace_id)')
      .eq('posts.workspace_id', workspaceId);
    const counts = new Map<string, number>();
    for (const row of (data ?? []) as { channel_id: string; status: string }[]) {
      if (!OCCUPYING_TARGET_STATES.has(row.status)) continue;
      counts.set(row.channel_id, (counts.get(row.channel_id) ?? 0) + 1);
    }
    out.channels = [...counts.entries()].map(([channelId, scheduled]) => ({ channelId, scheduled }));
    out.scheduledTotal = out.channels.reduce((sum, c) => sum + c.scheduled, 0);
  } catch {
    // same, derived usage must not break the page
  }

  try {
    // The cap counts ONE pool across every team the owner runs (p84 trigger /
    // p85 RPC), so usage reads the same cross-team number.
    const { data: ws } = await admin
      .from('workspaces')
      .select('owner_id')
      .eq('id', workspaceId)
      .maybeSingle();
    const ownerId = (ws as { owner_id?: string } | null)?.owner_id;
    if (ownerId) {
      const { data: owned } = await admin.from('workspaces').select('id').eq('owner_id', ownerId);
      const ownedIds = (owned ?? []).map((w) => w.id);
      if (ownedIds.length) {
        const { count } = await admin
          .from('connected_channels')
          .select('id', { count: 'exact', head: true })
          .in('workspace_id', ownedIds)
          // Only connected accounts hold a slot (p226), as the cap counts them.
          .eq('status', 'connected');
        out.channelsConnected = count ?? 0;
      }
    }
  } catch {
    // same, derived usage must not break the page
  }

  return out;
}

/** Does `cost` more credits fit in what is left? */
export function hasAiCredits(u: UsageSnapshot, cost: number): boolean {
  return u.aiCreditsRemaining === null || cost <= u.aiCreditsRemaining;
}

export function overAiLimit(u: UsageSnapshot): boolean {
  return u.aiCreditsRemaining !== null && u.aiCreditsRemaining <= 0;
}

/** Channels that have hit (or passed) the per-channel scheduled-post cap. */
export function channelsOverLimit(u: UsageSnapshot, atCapChannels: string[]): string[] {
  if (u.scheduledPerChannelLimit === null) return [];
  const full = new Set(atCapChannels);
  return u.channels.filter((c) => c.scheduled >= u.scheduledPerChannelLimit! || full.has(c.channelId)).map((c) => c.channelId);
}
