/**
 * Price comparison (landing + /pricing). This file quotes exact prices, so
 * every figure was read off the tool's own pricing page on CHECKED and must
 * be re-checked when that date gets old.
 *
 * Basis: billed MONTHLY (month to month), one user, the cheapest published
 * plan that holds N channels, with add-ons only where their monthly price is
 * published. The steps are Sosial's own plan sizes (Solo 10, Team 25,
 * Business 100). A tool without a published monthly price for a step is not
 * charted there; `note` says why, under the chart.
 *
 *   Buffer     buffer.com/pricing.md   Essentials, monthly billing, per channel: $6 for 1-10,
 *                                      $4 for 11-25, $3 for 26-50, $1 for 51+.
 *   Later      later.com/pricing       Yearly $18.75 / $37.50 / $82.50 a month, labelled "25% off",
 *                                      so monthly is Starter $25 (8 profiles), Growth $50 (16),
 *                                      Scale $110 (48). Extra social sets have no monthly price.
 *   Postiz     postiz.com/pricing      Standard $29 (5), Team $39 (10), Pro $49 (30), Ultimate $99 (100).
 *   Hootsuite  hootsuite.com/plans     Billed monthly: Standard $149 (10 accounts), Professional $299 (unlimited).
 *   Sprout     sproutsocial.com/pricing Monthly is published for Essentials only ($99, 5 profiles).
 */
import { PLANS } from '@/lib/billing/plans';

export const CHECKED = '2026-11-24';
/** Sosial's plan sizes: Solo, Team, Business. */
export const CHANNEL_STEPS = [10, 25, 100] as const;
export type ChannelStep = (typeof CHANNEL_STEPS)[number];

/** includes: channels the plan holds (null = unlimited). */
export type Quote = { price: number; plan: string; includes: number | null };
/** quote null = no published monthly price at that size; `note` explains. */
export type Tool = { id: string; name: string; logo?: string; note?: string; quote: Record<ChannelStep, Quote | null> };

const monthly = (key: 'solo' | 'team' | 'business') => PLANS[key].monthly.price;

/** Buffer Essentials, billed monthly: the published per-channel tiers. */
function bufferMonthly(n: number): number {
  const tiers: [upTo: number, rate: number][] = [
    [10, 6],
    [25, 4],
    [50, 3],
    [Infinity, 1],
  ];
  let total = 0;
  let from = 0;
  for (const [upTo, rate] of tiers) {
    if (n <= from) break;
    total += (Math.min(n, upTo) - from) * rate;
    from = upTo;
  }
  return total;
}

// simple-icons (CC0) artwork, copied verbatim. Later and Sprout Social are not in simple-icons.
const LOGO = {
  buffer:
    'M1.371 5.476L11.943 0l10.686 5.476-10.686 5.495zm3.36 4.81l7.212 3.547 7.288-3.547 3.398 1.655-10.686 5.202L1.371 11.94zm0 6.171l7.212 3.911 7.288-3.91 3.398 1.815L11.943 24 1.371 18.273z',
  hootsuite:
    'M11.417 11.14c.505.75.28 1.572-.38 2.017-.66.444-1.505.343-2.01-.407-.506-.75-.282-1.572.378-2.017.66-.444 1.506-.343 2.012.407zm5.017-.274c-.66.444-.884 1.266-.379 2.016.506.75 1.352.852 2.012.407.66-.444.884-1.266.379-2.016-.506-.75-1.352-.852-2.012-.407zm7.422-7.086L19.03 6.638l.236.272c2.224 2.613 3.591 6.409 4.247 8.606a4.362 4.362 0 0 1-.638 3.8C21.449 21.295 18.398 24 12.369 24c-6.58 0-10-3.25-11.644-5.251a3.117 3.117 0 0 1-.51-3.067c.909-2.444 2.766-7.126 4.257-8.825a13.158 13.158 0 0 1 2.897-2.478L2.4.534c-.27-.208-.034-.632.285-.513l8.077 3.006c.38-.066.758-.1 1.13-.1 1.407 0 2.737.307 4.074 1.084l7.744-.695c.266-.024.378.331.147.464zm-8.218 13.656a4.126 4.126 0 0 1-3.316-.232c-.073-.037-.143.055-.087.115.457.49 1.273 1.35 1.766 1.775.102.088.259.077.35-.023l1.369-1.512c.053-.059-.008-.15-.082-.123zm.24-1.156-1.796-2.018a.34.34 0 0 0-.513.008l-1.44 1.716a.18.18 0 0 0 .031.262c.333.239 1.148.76 1.942.76.734 0 1.402-.285 1.724-.447a.18.18 0 0 0 .052-.281zm1.616-8.409c-.3-.034-.603.035-.862.188l-1.808 1.07c-.45.268-1.02.231-1.432-.091L11.819 7.82a4.669 4.669 0 0 0-1.776-.858c-2.698-.638-4.532.78-5.914 3.44-1.32 2.539-.583 6.184 2.672 7.05 3.438.914 5.71-2.903 6.618-4.175a.439.439 0 0 1 .712-.002c1.408 1.916 3.306 3.968 5.34 3.557 2.656-.535 2.342-3.905 1.512-5.7-.735-1.588-1.83-3.074-3.49-3.262z',
  postiz:
    'M19.902 0a15 15 0 0 0-1.123.063L8.165.886C7.21.96 6.731.996 6.38 1.21a1.72 1.72 0 0 0-.69.805c-.157.38-.12.857-.046 1.814l1.049 13.546c.074.956.111 1.435.326 1.786.188.308.469.55.803.688.38.158.859.121 1.815.047l10.613-.82c.957-.075 1.434-.112 1.785-.327.308-.188.55-.469.688-.803.158-.38.122-.859.047-1.815L21.722 2.585c-.074-.957-.11-1.435-.325-1.786a1.7 1.7 0 0 0-.804-.689c-.19-.079-.404-.109-.69-.11M4.852 3.472l-.293.067c-1.37.316-2.054.474-2.516.86a2.5 2.5 0 0 0-.822 1.317c-.146.584.013 1.27.329 2.639l2.825 12.252c.316 1.37.474 2.054.86 2.516.341.406.802.694 1.317.822.584.146 1.269-.011 2.639-.327l9.384-2.165c1.37-.316 2.054-.475 2.515-.862.305-.255.542-.577.697-.938-.46.11-1.073.157-1.982.227l-9.603.743c-1.4.109-2.101.163-2.658-.069a2.5 2.5 0 0 1-1.178-1.009c-.314-.514-.368-1.214-.477-2.615L4.92 4.393c-.026-.348-.05-.652-.067-.921m7.976.277.091 1.188q.247-.306.645-.528.395-.238.981-.282.538-.043 1.03.126.506.168.907.6.414.412.693 1.14.28.728.361 1.789a8.3 8.3 0 0 1-.024 1.532q-.069.77-.354 1.398-.287.627-.827 1.051-.526.408-1.366.472-.601.045-.962-.085a1.5 1.5 0 0 1-.554-.356l.299 3.85-2.237.745-.963-12.463zm1.077 1.573a.9.9 0 0 0-.538.25q-.255.21-.35.617l.341 4.417q.09.121.272.235a.85.85 0 0 0 .469.075.98.98 0 0 0 .675-.323q.264-.308.388-.764.14-.457.161-1 .037-.56-.006-1.098-.066-.871-.264-1.366-.182-.496-.405-.717-.225-.237-.436-.285a1 1 0 0 0-.307-.04',
} as const;

export const TOOLS: Tool[] = [
  {
    id: 'sosial',
    name: 'Sosial',
    quote: {
      10: { price: monthly('solo'), plan: 'Solo · 10 channels', includes: PLANS.solo.limits.channels },
      25: { price: monthly('team'), plan: 'Team · 25 channels', includes: PLANS.team.limits.channels },
      100: { price: monthly('business'), plan: 'Business · 100 channels', includes: PLANS.business.limits.channels },
    },
  },
  {
    id: 'buffer',
    name: 'Buffer',
    logo: LOGO.buffer,
    quote: {
      10: { price: bufferMonthly(10), plan: 'Essentials · per channel', includes: 10 },
      25: { price: bufferMonthly(25), plan: 'Essentials · per channel', includes: 25 },
      100: { price: bufferMonthly(100), plan: 'Essentials · per channel', includes: 100 },
    },
  },
  {
    id: 'later',
    name: 'Later',
    note: 'Later does not publish a monthly price for extra social sets, so it is not charted at 100.',
    quote: {
      10: { price: 50, plan: 'Growth · 16 profiles', includes: 16 },
      25: { price: 110, plan: 'Scale · 48 profiles', includes: 48 },
      100: null,
    },
  },
  {
    id: 'postiz',
    name: 'Postiz',
    logo: LOGO.postiz,
    quote: {
      10: { price: 39, plan: 'Team · 10 accounts', includes: 10 },
      25: { price: 49, plan: 'Pro · 30 channels', includes: 30 },
      100: { price: 99, plan: 'Ultimate · 100 channels', includes: 100 },
    },
  },
  {
    id: 'hootsuite',
    name: 'Hootsuite',
    logo: LOGO.hootsuite,
    quote: {
      10: { price: 149, plan: 'Standard · 10 accounts', includes: 10 },
      25: { price: 299, plan: 'Professional · unlimited', includes: null },
      100: { price: 299, plan: 'Professional · unlimited', includes: null },
    },
  },
  {
    id: 'sprout',
    name: 'Sprout Social',
    note: 'Sprout Social publishes a monthly price only for its 5-profile plan, so it is not charted.',
    quote: { 10: null, 25: null, 100: null },
  },
];

/** Head-to-head slugs that differ from the tool id used above. */
const TOOL_BY_SLUG: Record<string, string> = { 'sprout-social': 'sprout' };

/** The charted tool for a /compare/<slug> page, or null when it is not in TOOLS. */
export function toolForCompetitor(slug: string): Tool | null {
  const id = TOOL_BY_SLUG[slug] ?? slug;
  return TOOLS.find((t) => t.id === id) ?? null;
}
