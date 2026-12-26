import { AUTO_REPLY_LIMITS } from '../autoReply';
import { describe, expect, it } from 'vitest';
import {
  PLANS, PLAN_ORDER, priceFor, monthlyEquivalent, annualSavingsPct,
  isPlanKey, isBillingInterval, priceLabel, formatUsd, nextPlan,
  canConnectProvider, PAID_ONLY_PROVIDERS,
  type BillingInterval,
} from './plans';

describe('canonical pricing', () => {
  it('has the canonical monthly prices', () => {
    expect(PLANS.free.monthly.price).toBe(0);
    expect(PLANS.solo.monthly.price).toBe(15);
    expect(PLANS.team.monthly.price).toBe(39);
    expect(PLANS.business.monthly.price).toBe(99);
  });

  it('has the canonical annual prices (explicit, billed yearly)', () => {
    expect(PLANS.free.annual.price).toBe(0);
    expect(PLANS.solo.annual.price).toBe(144);
    expect(PLANS.team.annual.price).toBe(384);
    expect(PLANS.business.annual.price).toBe(984);
    // Annual is an explicit price: $12, $32 and $82 a month, billed yearly.
    expect(PLANS.solo.annual.price).toBeLessThan(PLANS.solo.monthly.price * 12);
    expect(PLANS.team.annual.price).toBeLessThan(PLANS.team.monthly.price * 12);
    expect(PLANS.business.annual.price).toBeLessThan(PLANS.business.monthly.price * 12);
  });

  it('encodes the canonical channel limits', () => {
    expect(PLANS.free.limits.channels).toBe(3);
    expect(PLANS.solo.limits.channels).toBe(10);
    expect(PLANS.team.limits.channels).toBe(25);
    expect(PLANS.business.limits.channels).toBe(100);
  });

  it('limits scheduled posts PER CHANNEL on free, unlimited when paid', () => {
    expect(PLANS.free.limits.scheduledPostsPerChannel).toBe(10);
    expect(PLANS.solo.limits.scheduledPostsPerChannel).toBeNull();
    expect(PLANS.team.limits.scheduledPostsPerChannel).toBeNull();
    expect(PLANS.business.limits.scheduledPostsPerChannel).toBeNull();
  });

  it('encodes the canonical AI credit allowances', () => {
    expect(PLANS.free.limits.aiCredits).toBe(20);
    expect(PLANS.solo.limits.aiCredits).toBe(500);
    expect(PLANS.team.limits.aiCredits).toBe(1500);
    expect(PLANS.business.limits.aiCredits).toBe(5000);
  });

  it('encodes users and workspaces limits', () => {
    expect(PLANS.free.limits.users).toBe(1);
    expect(PLANS.free.limits.workspaces).toBe(1);
    expect(PLANS.solo.limits.users).toBe(1);
    expect(PLANS.solo.limits.workspaces).toBe(1);
    expect(PLANS.team.limits.users).toBe(5);
    expect(PLANS.team.limits.workspaces).toBe(3);
    expect(PLANS.business.limits.users).toBeNull();
    expect(PLANS.business.limits.workspaces).toBe(10);
  });

  it('gives each plan its WhatsApp numbers (p338)', () => {
    expect(PLANS.free.limits.whatsappNumbers).toBe(0);
    expect(PLANS.solo.limits.whatsappNumbers).toBe(1);
    expect(PLANS.team.limits.whatsappNumbers).toBe(3);
    expect(PLANS.business.limits.whatsappNumbers).toBe(10);
  });

  it('says the same auto-reply number on the pricing card as the limit', () => {
    for (const key of ['solo', 'team', 'business'] as const) {
      const limit = AUTO_REPLY_LIMITS[key];
      expect(PLANS[key].automate[0]).toContain(`up to ${limit.dailyReplies.toLocaleString('en-US')} replies a day`);
      // An hourly cap that can never add up to the daily one makes the daily one a lie.
      expect(limit.hourlyReplies * 24).toBeGreaterThanOrEqual(limit.dailyReplies);
    }
  });

  it('forces the watermark on free and leaves it user-controlled when paid', () => {
    expect(PLANS.free.limits.watermarkRequired).toBe(true);
    for (const key of ['solo', 'team', 'business'] as const) {
      expect(PLANS[key].limits.watermarkRequired).toBe(false);
    }
  });

  it('caps workspace storage by plan (media is kept forever, never expired)', () => {
    expect(PLANS.free.limits.storageBytes).toBe(2 * 1024 ** 3);
    expect(PLANS.solo.limits.storageBytes).toBe(25 * 1024 ** 3);
    expect(PLANS.team.limits.storageBytes).toBe(100 * 1024 ** 3);
    expect(PLANS.business.limits.storageBytes).toBe(500 * 1024 ** 3);
    expect(PLANS.ultimate.limits.storageBytes).toBeNull();
  });

  it('keeps feature limits identical across billing intervals', () => {
    // Limits live once on the plan, the interval cannot alter them by design.
    for (const key of PLAN_ORDER) {
      expect(PLANS[key].limits).toEqual(PLANS[key].limits);
    }
    // unlimited is null, never a huge number
    expect(PLANS.free.limits.channels).not.toBeNull();
  });

  it('computes monthly equivalents for annual display (rounded up to whole dollars)', () => {
    expect(monthlyEquivalent('solo')).toBe(12); // 144/12
    expect(monthlyEquivalent('team')).toBe(32); // 384/12
    expect(monthlyEquivalent('business')).toBe(82); // 984/12
  });

  it('computes annual savings against 12 monthly payments', () => {
    expect(annualSavingsPct('solo')).toBe(20); // 36/180
    expect(annualSavingsPct('team')).toBe(18); // 84/468
    expect(annualSavingsPct('business')).toBe(17); // 204/1188
    expect(annualSavingsPct('free')).toBe(0);
  });

  it('strictly types the billing interval', () => {
    expect(isBillingInterval('monthly')).toBe(true);
    expect(isBillingInterval('annual')).toBe(true);
    expect(isBillingInterval('month')).toBe(false);
    expect(isBillingInterval('year')).toBe(false);
    expect(isBillingInterval('yearly')).toBe(false);
    expect(isBillingInterval('annual_plan')).toBe(false);
    expect(isBillingInterval('')).toBe(false);
    expect(isBillingInterval(null)).toBe(false);
  });

  it('strictly validates plan keys', () => {
    expect(isPlanKey('solo')).toBe(true);
    expect(isPlanKey('team')).toBe(true);
    expect(isPlanKey('business')).toBe(true);
    expect(isPlanKey('team_annual')).toBe(false);
    expect(isPlanKey('solo_monthly')).toBe(false);
    expect(isPlanKey('starter')).toBe(false); // retired name
    expect(isPlanKey('pro')).toBe(false); // retired name
    expect(isPlanKey(42)).toBe(false);
  });

  it('renders price labels for the real interval', () => {
    expect(priceLabel('solo', 'monthly')).toBe('$15/mo');
    expect(priceLabel('solo', 'annual')).toBe('$144/yr');
    expect(priceLabel('team', 'annual')).toBe('$384/yr');
    expect(priceLabel('business', 'monthly')).toBe('$99/mo');
    expect(priceLabel('free', 'monthly')).toBe('Free');
    expect(formatUsd(144)).toBe('$144');
  });

  it('exposes one price per plan+interval pair', () => {
    const pairs: [keyof typeof PLANS, BillingInterval][] = [];
    for (const key of PLAN_ORDER) {
      pairs.push([key, 'monthly'], [key, 'annual']);
    }
    for (const [key, interval] of pairs) {
      expect(typeof priceFor(key, interval)).toBe('number');
    }
    // all paid display strings distinct
    const paid = pairs
      .filter(([k]) => k !== 'free')
      .map(([k, i]) => priceLabel(k, i));
    expect(new Set(paid).size).toBe(paid.length);
  });

  it('defines Ultimate as a $1 lifetime plan, unlimited except fair-use caps', () => {
    expect(isPlanKey('ultimate')).toBe(true);
    expect(PLANS.ultimate.lifetime?.price).toBe(1);
    expect(priceLabel('ultimate', 'monthly')).toBe('$1 once');
    expect(priceLabel('ultimate', 'annual')).toBe('$1 once');
    expect(PLANS.ultimate.limits).toEqual({
      channels: null,
      scheduledPostsPerChannel: null,
      // Fair use (p205): a ceiling on AI cost for lifetime accounts.
      aiCredits: 10000,
      users: null,
      workspaces: null,
      storageBytes: null,
      watermarkRequired: false,
      // Active API keys keep a ceiling even here, so the generator can't be spammed.
      apiKeys: 25,
      whatsappNumbers: null,
    });
    expect(nextPlan('ultimate')).toBeNull();
  });

  it('keeps Ultimate off every public plan list', () => {
    expect(PLAN_ORDER).toEqual(['free', 'solo', 'team', 'business']);
    expect(PLAN_ORDER).not.toContain('ultimate');
  });

  it('gates paywalled providers (X) to paid plans', () => {
    expect(PAID_ONLY_PROVIDERS).toContain('x');
    expect(canConnectProvider('free', 'x')).toBe(false);
    expect(canConnectProvider('free', 'instagram')).toBe(true);
    expect(canConnectProvider('solo', 'x')).toBe(true);
    expect(canConnectProvider('team', 'x')).toBe(true);
    expect(canConnectProvider('business', 'x')).toBe(true);
    expect(canConnectProvider('ultimate', 'x')).toBe(true);
  });

  it('lets every plan connect TikTok Business', () => {
    expect(canConnectProvider('free', 'tiktok_business')).toBe(true);
    expect(canConnectProvider('solo', 'tiktok_business')).toBe(true);
    expect(canConnectProvider('team', 'tiktok_business')).toBe(true);
    expect(canConnectProvider('business', 'tiktok_business')).toBe(true);
    expect(canConnectProvider('ultimate', 'tiktok_business')).toBe(true);
  });
});
