import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

const h = vi.hoisted(() => ({ upsert: vi.fn(), retrieve: vi.fn(), list: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: () => ({ from: () => ({ upsert: h.upsert }) }) }));
vi.mock('@/lib/billing/trial', () => ({ claimOwnerTrial: async () => true }));
vi.mock('@/lib/billing/stripe', async (orig) => ({
  ...(await orig<typeof import('./stripe')>()),
  stripe: () => ({ subscriptions: { retrieve: h.retrieve }, invoices: { list: h.list } }),
}));

import { graceEnd, invoiceSubscriptionId } from './pastDue';
import { syncSubscription } from './stripeSync';

const DAY = 86_400;
const START = 1_798_194_720; // trial ended, annual period starts
const iso = (s: number) => new Date(s * 1000).toISOString();
const period = { currentPeriodStart: iso(START), currentPeriodEnd: iso(START + 365 * DAY) };
const inv = (finalized: number | null, attempted = true) =>
  ({ attempted, created: START, status_transitions: { finalized_at: finalized } }) as unknown as Stripe.Invoice;

describe('graceEnd', () => {
  it('gives 3 days from the failed charge, not the whole year', () => {
    expect(graceEnd([inv(START + 3600)], period)).toBe(iso(START + 3600 + 3 * DAY));
  });
  it('counts from the oldest unpaid invoice', () => {
    expect(graceEnd([inv(START + 31 * DAY), inv(START)], period)).toBe(iso(START + 3 * DAY));
  });
  it('ignores invoices Stripe has not tried to charge', () => {
    expect(graceEnd([inv(START - 90 * DAY, false), inv(START)], period)).toBe(iso(START + 3 * DAY));
  });
  it('falls back to the period start, and never passes the period end', () => {
    expect(graceEnd([], period)).toBe(iso(START + 3 * DAY));
    expect(graceEnd([inv(START)], { ...period, currentPeriodEnd: iso(START + DAY) })).toBe(iso(START + DAY));
  });
});

describe('invoiceSubscriptionId', () => {
  it('reads the old and the new Stripe invoice shape', () => {
    expect(invoiceSubscriptionId({ subscription: 'sub_1' } as unknown as Stripe.Invoice)).toBe('sub_1');
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: 'sub_2' } } } as unknown as Stripe.Invoice)).toBe('sub_2');
    expect(invoiceSubscriptionId({ parent: null } as unknown as Stripe.Invoice)).toBeNull();
  });
});

describe('syncSubscription with a failed payment', () => {
  const sub = (status: string) =>
    ({
      id: 'sub_1', status, customer: 'cus_1', metadata: { workspace_id: 'ws', plan: 'team', interval: 'annual' },
      items: { data: [{ price: { id: 'price_x' }, current_period_start: START, current_period_end: START + 365 * DAY }] },
    }) as unknown as Stripe.Subscription;
  beforeEach(() => {
    vi.clearAllMocks();
    h.list.mockResolvedValue({ data: [inv(START + 3600)] });
  });

  it('stores the end of the grace period and keeps the plan on the row', async () => {
    h.retrieve.mockResolvedValue(sub('past_due'));
    await syncSubscription(sub('past_due'), null);
    expect(h.upsert.mock.calls[0][0]).toMatchObject({
      plan: 'team', status: 'past_due', current_period_end: iso(START + 3600 + 3 * DAY),
    });
  });
  it('a late past-due event does not cut off somebody who has paid', async () => {
    h.retrieve.mockResolvedValue(sub('active'));
    await syncSubscription(sub('past_due'), null);
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ status: 'active', current_period_end: iso(START + 365 * DAY) });
  });
  it('paying gives the full period back', async () => {
    await syncSubscription(sub('active'), null);
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ status: 'active', current_period_end: iso(START + 365 * DAY) });
  });
});
