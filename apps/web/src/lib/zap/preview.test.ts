import { describe, expect, it } from 'vitest';
import { planList, previewCta, summarize, type PreviewItem } from './preview';

const item = (intent: string | null, preview = 'Hi', at = '2026-12-18T10:00:00Z'): PreviewItem => ({
  id: Math.random().toString(36), target_kind: 'comment', provider: 'tiktok', author_name: 'Ann', preview, intent, created_at: at,
});

describe('summarize', () => {
  it('counts what Zap would have handled and shows sales first', () => {
    const s = summarize([item('praise'), item('spam', 'buy followers'), item('buying', 'How much?'), item('question'), item(null), item('booking', 'Saturday?', '2026-12-18T11:00:00Z')]);
    expect(s).toMatchObject({ total: 6, sales: 2, questions: 1, complaints: 0, answerable: 4 });
    expect(s.highlights.map((h) => h.intent)).toEqual(['booking', 'buying', 'question', 'praise']);
  });
});

describe('plans and the button', () => {
  it('names the plans', () => {
    expect(planList(['ultimate'])).toBe('Ultimate');
    expect(planList(['ultimate', 'solo', 'team', 'business'])).toBe('Solo, Team, Business and Ultimate');
  });
  it('offers nothing while Zap is Ultimate only, a trial or an upgrade once it is on sale', () => {
    expect(previewCta(['ultimate'], true)).toBeNull();
    expect(previewCta(['solo', 'team', 'business', 'ultimate'], true)).toEqual({ href: '/trial/start', label: 'Try Zap free for 7 days' });
    expect(previewCta(['business', 'ultimate'], true)).toEqual({ href: '/billing', label: 'Upgrade to Business' });
    expect(previewCta(['team', 'business', 'ultimate'], false)?.label).toBe('Upgrade to Team and Business');
  });
});
