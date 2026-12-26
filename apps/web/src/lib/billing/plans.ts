/**
 * Canonical billing configuration, the ONE source of truth for plans,
 * prices, billing intervals and feature limits across the whole product.
 *
 * Rules encoded here (do not violate downstream):
 * - A plan and its billing interval are SEPARATE concepts (plan = "team",
 *   billingInterval = "annual", never "team_annual").
 * - Annual prices are explicit values (billed once a year; Solo $12/mo,
 *   Team $32/mo, Business $82/mo). NEVER derive one interval from the other.
 * - Feature limits are identical between monthly and annual of the same
 *   plan. The interval changes price + renewal period only.
 * - Unlimited is `null`, never 999999.
 * - Scheduled posts are limited PER CONNECTED CHANNEL, not globally.
 * - The billing period (Stripe renewal) is distinct from the usage period
 *   (calendar month). AI credits reset every calendar month even for annual
 *   subscribers; scheduled-post slots free up when a post is published.
 * - Ultimate is a LIFETIME plan: one $1 payment, no interval, never on
 *   public pricing. PLAN_ORDER deliberately excludes it, only the in-app
 *   profile plan sections (admin-gated) may offer it.
 */

import { FREE_POSTS_PER_MONTH } from '@/lib/freePlan';

export type BillingInterval = 'monthly' | 'annual';

export type PlanKey = 'free' | 'solo' | 'team' | 'business' | 'ultimate';

export interface PlanLimits {
  /** connectable channels (one per connected social account); null = unlimited */
  channels: number | null;
  /** scheduled (not yet published) posts allowed PER connected channel; null = unlimited */
  scheduledPostsPerChannel: number | null;
  /** AI credits granted per calendar month; null = unlimited */
  aiCredits: number | null;
  /** team seats including the owner; null = unlimited */
  users: number | null;
  /** workspaces (brands) the user may own; null = unlimited */
  workspaces: number | null;
  /** total bytes of media a workspace may store; null = unlimited. Media is
   *  retained permanently, this caps how much can be uploaded, never expiry. */
  storageBytes: number | null;
  /** true ⇒ the Sosial watermark is forced ON and cannot be disabled */
  watermarkRequired: boolean;
  /** API keys a workspace may have active at once (not revoked, not expired) */
  apiKeys: number;
  /** WhatsApp numbers (p338); each one also uses a channel. null = unlimited.
   *  Nothing uses this yet. */
  whatsappNumbers: number | null;
}

export interface PlanPrice {
  /** whole USD amount billed at this interval */
  price: number;
}

export interface PlanDef {
  key: PlanKey;
  label: string;
  /** short positioning line used on cards */
  blurb: string;
  /** who it is for, used as the card badge */
  badge: string;
  featured?: boolean;
  monthly: PlanPrice;
  annual: PlanPrice;
  /** one-time lifetime price, set only for Ultimate (never interval-billed) */
  lifetime?: PlanPrice;
  limits: PlanLimits;
  points: string[];
  /** What runs by itself on this plan (pricing cards' Automate list). Auto-reply
   *  figures mirror the worker's TIER_LIMITS (p170 / a7c131ba). */
  automate: string[];
}

const MCP_LINE = 'Schedule from Claude, ChatGPT and other AI apps (MCP)';
const IMPORT_LINE = 'Bulk-import posts from Notion and Google Sheets';
const paidReplies = (perDay: string) => `Unlimited keyword auto-reply rules, up to ${perDay} replies a day, sent in 10 seconds`;

/** 1 GiB in bytes, storage quotas are written in whole GiB. */
export const GiB = 1024 ** 3;

/** The canonical price book. Prices are explicit, never derived. */
/** Free's monthly post limit (accounts created since p324; older ones have none). */
export const FREE_POSTS_POINT = `${FREE_POSTS_PER_MONTH} published posts a month`;

export const PLANS: Record<PlanKey, PlanDef> = {
  free: {
    key: 'free',
    automate: ['Keyword auto-replies: 2 rules, 100 replies a day, sent after 30 seconds', MCP_LINE, IMPORT_LINE],
    label: 'Free',
    blurb: 'Plan, create and publish your first posts.',
    badge: 'For getting started',
    monthly: { price: 0 },
    annual: { price: 0 },
    limits: {
      channels: 3,
      scheduledPostsPerChannel: 10,
      aiCredits: 20,
      users: 1,
      workspaces: 1,
      storageBytes: 2 * GiB,
      watermarkRequired: true,
      apiKeys: 1,
      whatsappNumbers: 0,
    },
    points: [
      '3 connected channels',
      FREE_POSTS_POINT,
      '10 scheduled posts per channel',
      '20 AI credits a month',
      'Calendar, queue and auto-publishing',
      'Basic analytics',
      '1 active API key',
      'X (Twitter) needs a paid plan',
    ],
  },
  solo: {
    key: 'solo',
    automate: [paidReplies('1,000'), MCP_LINE, IMPORT_LINE],
    label: 'Solo',
    blurb: 'For creators and individuals.',
    badge: 'For creators & individuals',
    monthly: { price: 15 },
    annual: { price: 144 },
    limits: {
      channels: 10,
      scheduledPostsPerChannel: null,
      aiCredits: 500,
      users: 1,
      workspaces: 1,
      storageBytes: 25 * GiB,
      watermarkRequired: false,
      apiKeys: 3,
      whatsappNumbers: 1,
    },
    points: [
      '10 connected channels',
      'Unlimited posts, scheduled or published',
      '500 AI credits a month',
      'Media library and content organization',
      'Analytics with reach, engagement and top posts',
      '3 active API keys',
    ],
  },
  team: {
    key: 'team',
    automate: [paidReplies('5,000'), MCP_LINE, IMPORT_LINE],
    label: 'Team',
    blurb: 'For growing teams.',
    badge: 'For growing teams',
    featured: true,
    monthly: { price: 39 },
    annual: { price: 384 },
    limits: {
      channels: 25,
      scheduledPostsPerChannel: null,
      aiCredits: 1500,
      users: 5,
      workspaces: 3,
      storageBytes: 100 * GiB,
      watermarkRequired: false,
      apiKeys: 10,
      whatsappNumbers: 3,
    },
    points: [
      '25 connected channels',
      'Unlimited scheduled posts',
      '1,500 AI credits a month',
      '5 team members and 3 workspaces',
      'Approval workflows and roles',
      '10 active API keys',
    ],
  },
  business: {
    key: 'business',
    automate: [paidReplies('15,000'), MCP_LINE, IMPORT_LINE],
    label: 'Business',
    blurb: 'For agencies and businesses.',
    badge: 'For agencies & businesses',
    monthly: { price: 99 },
    annual: { price: 984 },
    limits: {
      channels: 100,
      scheduledPostsPerChannel: null,
      aiCredits: 5000,
      users: null,
      workspaces: 10,
      storageBytes: 500 * GiB,
      watermarkRequired: false,
      apiKeys: 25,
      whatsappNumbers: 10,
    },
    points: [
      '100 connected channels',
      'Unlimited scheduled posts',
      '5,000 AI credits a month',
      'Unlimited team members, 10 workspaces',
      '25 active API keys',
    ],
  },
  ultimate: {
    key: 'ultimate',
    automate: ['Unlimited auto-replies, no daily cap, sent in 10 seconds', MCP_LINE, IMPORT_LINE],
    label: 'Ultimate',
    blurb: 'Everything, forever. One payment.',
    badge: 'Lifetime · admins only',
    // Interval prices are placeholders so interval-shaped helpers stay total;
    // the only real charge is lifetime ($1 once). Never list on intervals.
    monthly: { price: 1 },
    annual: { price: 1 },
    lifetime: { price: 1 },
    limits: {
      channels: null,
      scheduledPostsPerChannel: null,
      // Fair use (p205): a ceiling on AI cost for lifetime accounts.
      aiCredits: 10000,
      users: null,
      workspaces: null,
      storageBytes: null,
      watermarkRequired: false,
      apiKeys: 25,
      whatsappNumbers: null,
    },
    points: [
      'Unlimited connected channels',
      'Unlimited scheduled posts',
      '10,000 AI credits a month (fair use)',
      'Unlimited team members and workspaces',
      'No watermark, ever',
      '25 active API keys',
      'Pay once, yours for life',
    ],
  },
};

/** Canonical display order, cheapest first. Ultimate is intentionally absent -
 *  public pricing, comparison tables and change-plan lists iterate this. */
/**
 * Paid plans are on sale on the web (Stripe checkout). false greys out every
 * paid plan button (UI only, billing is untouched). The mobile copy in
 * src/utils/plans.ts stays false on purpose: the apps sell nothing until
 * Play / App Store billing exists, and a plan bought here unlocks there.
 */
export const PAID_PLANS_OPEN = true;

export const PLAN_ORDER: PlanKey[] = ['free', 'solo', 'team', 'business'];

export const BILLING_INTERVALS: BillingInterval[] = ['monthly', 'annual'];

export function isPlanKey(v: unknown): v is PlanKey {
  return typeof v === 'string' && v in PLANS;
}

export function isBillingInterval(v: unknown): v is BillingInterval {
  return v === 'monthly' || v === 'annual';
}

/** Price billed at the given interval (never computed from the other one). */
export function priceFor(plan: PlanKey, interval: BillingInterval): number {
  return PLANS[plan][interval].price;
}

/** What the annual price works out to per month (display only, the charge is
 *  annual). Rounded UP to the next whole dollar so the shown per-month is never
 *  lower than what is actually charged (e.g. $384/yr → $32/mo). */
export function monthlyEquivalent(plan: PlanKey): number {
  if (plan === 'ultimate') return 1;
  return Math.ceil(PLANS[plan].annual.price / 12);
}

/** Percent saved on annual vs paying monthly for 12 months. */
export function annualSavingsPct(plan: PlanKey): number {
  if (plan === 'ultimate') return 0;
  const full = PLANS[plan].monthly.price * 12;
  if (full === 0) return 0;
  return Math.round(((full - PLANS[plan].annual.price) / full) * 100);
}

/** "$15" / "$144", whole dollars, no decimals needed at these price points. */
export function formatUsd(amount: number): string {
  return `$${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

/** "$384/year · billed annually" display strings. */
export function intervalLabel(interval: BillingInterval): string {
  return interval === 'monthly' ? 'month' : 'year';
}

export function priceLabel(plan: PlanKey, interval: BillingInterval): string {
  if (plan === 'ultimate') return '$1 once';
  const p = PLANS[plan][interval].price;
  if (plan === 'free') return 'Free';
  return `${formatUsd(p)}/${interval === 'monthly' ? 'mo' : 'yr'}`;
}

/** The plan the user would move up to next (for upgrade CTAs), or null. */
export function nextPlan(plan: PlanKey): Exclude<PlanKey, 'free' | 'ultimate'> | null {
  if (plan === 'ultimate') return null;
  const i = PLAN_ORDER.indexOf(plan);
  const next = PLAN_ORDER[i + 1];
  return next && next !== 'free' ? (next as Exclude<PlanKey, 'free' | 'ultimate'>) : null;
}

/** Limits for a plan (interval-independent). */
export function limitsFor(plan: PlanKey): PlanLimits {
  return PLANS[plan].limits;
}

/** Providers whose API bills Sosial per connected account, X's posting API
 *  is paywalled, so free plans cannot connect it. Existing connections keep
 *  working; only new connects are gated. */
export const PAID_ONLY_PROVIDERS: string[] = ['x'];

/** Providers limited to the lifetime Ultimate plan. None today: TikTok Business
 *  opened to every plan on 2026-12-19 once it could post. */
export const ULTIMATE_ONLY_PROVIDERS: string[] = [];

/** Whether a plan may start a new connection to a provider. */
export function canConnectProvider(plan: PlanKey, provider: string): boolean {
  if (ULTIMATE_ONLY_PROVIDERS.includes(provider)) return plan === 'ultimate';
  if (plan !== 'free') return true;
  return !PAID_ONLY_PROVIDERS.includes(provider);
}
