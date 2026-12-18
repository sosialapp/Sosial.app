/**
 * The Zap preview on the web (docs/zap-plan.md, Phase 6, p304). Rows come
 * from zap_preview_items: incoming comments and DMs Zap sorted by intent for
 * a workspace whose plan doesn't include Zap. Nothing was sent.
 */

export interface PreviewItem {
  id: string;
  target_kind: 'comment' | 'message';
  provider: string | null;
  author_name: string | null;
  preview: string | null;
  intent: string | null;
  created_at: string;
}

export const PREVIEW_COLUMNS = 'id,target_kind,provider,author_name,preview,intent,created_at';

const PLAN_NAMES: Record<string, string> = { solo: 'Solo', team: 'Team', business: 'Business', ultimate: 'Ultimate' };
const ORDER = ['solo', 'team', 'business', 'ultimate'];

/** "Solo, Team, Business and Ultimate" / "Ultimate". */
export function planList(plans: readonly string[] | undefined): string {
  const names = ORDER.filter((p) => (plans ?? ['ultimate']).includes(p)).map((p) => PLAN_NAMES[p]);
  if (names.length <= 1) return names[0] ?? 'Ultimate';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export interface PreviewSummary {
  total: number;
  sales: number;
  questions: number;
  complaints: number;
  /** what Zap would have answered: everything but spam */
  answerable: number;
  /** the ones worth showing first: buying and booking, then questions and complaints */
  highlights: PreviewItem[];
}

const RANK: Record<string, number> = { buying: 0, booking: 0, complaint: 1, question: 2, support: 2, praise: 3, other: 4, spam: 9 };

export function summarize(items: PreviewItem[]): PreviewSummary {
  const n = (f: (i: PreviewItem) => boolean) => items.filter(f).length;
  const highlights = [...items]
    .filter((i) => i.intent && i.intent !== 'spam' && (i.preview ?? '').trim())
    .sort((a, b) => (RANK[a.intent ?? 'other'] ?? 4) - (RANK[b.intent ?? 'other'] ?? 4) || b.created_at.localeCompare(a.created_at))
    .slice(0, 6);
  return {
    total: items.length,
    sales: n((i) => i.intent === 'buying' || i.intent === 'booking'),
    questions: n((i) => i.intent === 'question' || i.intent === 'support'),
    complaints: n((i) => i.intent === 'complaint'),
    answerable: n((i) => !!i.intent && i.intent !== 'spam'),
    highlights,
  };
}

/** Where the button goes. Only Ultimate (test period, not on sale): none. */
export function previewCta(plans: readonly string[] | undefined, trialEligible: boolean): { href: string; label: string } | null {
  const buyable = (plans ?? []).some((p) => p === 'solo' || p === 'team' || p === 'business');
  if (!buyable) return null;
  if (trialEligible && (plans ?? []).includes('solo')) return { href: '/trial/start', label: 'Try Zap free for 7 days' };
  return { href: '/billing', label: `Upgrade to ${planList((plans ?? []).filter((p) => p !== 'ultimate'))}` };
}
