import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { ZAP_LIMITS } from '@/lib/zap/limits';
import { AUTO_REPLY_LIMITS, autoReplyTier } from '@/lib/autoReply';
import { selfHosted } from './entitlement';
import { isPlanKey, PLANS, type PlanKey, type PlanLimits } from './plans';

/**
 * Effective limits for a workspace or owner: plan limits with any active
 * admin-managed Custom limits override applied. The database resolver
 * (public.workspace_limits / public.owner_limits) is the source of truth; the
 * plan tables here are only the fallback if that RPC is unavailable.
 */
export interface EffectiveLimits extends Omit<PlanLimits, 'apiKeys' | 'whatsappNumbers'> {
  apiKeys: number | null;
  zapPosts: number | null;
  zapReplies: number | null;
  zapConversations: number | null;
  zapDms: number | null;
  xCreditMicros: number | null;
  autoReplyDailyCap: number | null;
  autoReplyHourlyCap: number | null;
}

export interface EffectiveLimitSnapshot {
  plan: PlanKey;
  custom: boolean;
  limits: EffectiveLimits;
}

const numeric = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function allUnlimited(): EffectiveLimits {
  return {
    channels: null,
    scheduledPostsPerChannel: null,
    aiCredits: null,
    users: null,
    workspaces: null,
    storageBytes: null,
    watermarkRequired: false,
    apiKeys: null,
    zapPosts: null,
    zapReplies: null,
    zapConversations: null,
    zapDms: null,
    xCreditMicros: null,
    autoReplyDailyCap: null,
    autoReplyHourlyCap: null,
  };
}

function baseSnapshot(plan: PlanKey, custom = false): EffectiveLimitSnapshot {
  if (selfHosted()) return { plan: 'ultimate', custom: false, limits: allUnlimited() };
  const p = PLANS[plan].limits;
  const z = ZAP_LIMITS[plan];
  const a = AUTO_REPLY_LIMITS[autoReplyTier(plan)];
  return {
    plan,
    custom,
    limits: {
      channels: p.channels,
      scheduledPostsPerChannel: p.scheduledPostsPerChannel,
      aiCredits: p.aiCredits,
      users: p.users,
      workspaces: p.workspaces,
      storageBytes: p.storageBytes,
      watermarkRequired: p.watermarkRequired,
      apiKeys: p.apiKeys,
      zapPosts: z.posts,
      zapReplies: z.replies,
      zapConversations: z.conversations,
      zapDms: z.dms,
      xCreditMicros: z.xCreditMicros,
      autoReplyDailyCap: a.dailyReplies,
      autoReplyHourlyCap: a.hourlyReplies,
    },
  };
}

function fromRpc(data: unknown, fallbackPlan: PlanKey): EffectiveLimitSnapshot {
  const d = (data ?? null) as {
    plan?: unknown;
    custom?: unknown;
    limits?: Record<string, unknown> | null;
  } | null;
  if (!d || typeof d !== 'object' || !d.limits || typeof d.limits !== 'object') {
    return baseSnapshot(fallbackPlan);
  }
  const plan = typeof d.plan === 'string' && isPlanKey(d.plan) ? d.plan : fallbackPlan;
  const base = baseSnapshot(plan, d.custom === true);
  const l = d.limits;
  return {
    plan,
    custom: d.custom === true,
    limits: {
      channels: numeric(l.channels),
      scheduledPostsPerChannel: numeric(l.scheduledPostsPerChannel),
      aiCredits: numeric(l.aiCredits),
      users: numeric(l.users),
      workspaces: numeric(l.workspaces),
      storageBytes: numeric(l.storageBytes),
      watermarkRequired: base.limits.watermarkRequired,
      apiKeys: numeric(l.apiKeys),
      zapPosts: numeric(l.zapPosts),
      zapReplies: numeric(l.zapReplies),
      zapConversations: numeric(l.zapConversations),
      zapDms: numeric(l.zapDms),
      xCreditMicros: numeric(l.xCreditMicros),
      autoReplyDailyCap: numeric(l.autoReplyDailyCap),
      autoReplyHourlyCap: numeric(l.autoReplyHourlyCap),
    },
  };
}

export async function getEffectiveLimits(
  workspaceId: string,
  fallbackPlan: PlanKey = 'free',
): Promise<EffectiveLimitSnapshot> {
  try {
    const { data, error } = await supabaseAdmin().rpc('workspace_limits', {
      p_workspace_id: workspaceId,
    });
    if (!error && data) return fromRpc(data, fallbackPlan);
  } catch {
    /* fall through to the plan tables */
  }
  return baseSnapshot(fallbackPlan);
}

export async function getOwnerLimits(
  ownerId: string,
  fallbackPlan: PlanKey = 'free',
): Promise<EffectiveLimitSnapshot> {
  try {
    const { data, error } = await supabaseAdmin().rpc('owner_limits', {
      p_owner_id: ownerId,
    });
    if (!error && data) return fromRpc(data, fallbackPlan);
  } catch {
    /* fall through to the plan tables */
  }
  return baseSnapshot(fallbackPlan);
}
