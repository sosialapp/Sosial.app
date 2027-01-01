import type { Tone } from '@/lib/templates';

const TONES: Record<Tone, string> = {
  good: 'bg-[var(--wa-tint)] text-[#146c3b] dark:text-[#7fe0a8]',
  wait: 'bg-[#fdf0cf] text-[#7a5200] dark:bg-[#3d3012] dark:text-[#f2cf7d]',
  bad: 'bg-[#fbe3e1] text-[#9F2F2D] dark:bg-[#43211f] dark:text-[#f2a8a8]',
  off: 'bg-surface text-muted',
};

/** One small word about how something stands. */
export default function TonePill({ tone, children }: { tone: Tone; children: string }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${TONES[tone]}`}>{children}</span>;
}
