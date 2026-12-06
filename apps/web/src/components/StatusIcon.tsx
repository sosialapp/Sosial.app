import { CircleCheck, CircleX, Clock, PencilLine, Send, ShieldCheck, TriangleAlert, type LucideIcon } from '@/components/icons';

/**
 * A post's status as an icon, not a coloured dot: same meaning, readable
 * without telling shades apart. Colours match the old dots.
 */
const BY_STATUS: Record<string, { icon: LucideIcon; tone: string; label: string }> = {
  draft: { icon: PencilLine, tone: 'text-[#9A958B]', label: 'Draft' },
  approval: { icon: ShieldCheck, tone: 'text-[#B45309]', label: 'Waiting for approval' },
  queued: { icon: Clock, tone: 'text-[#B45309]', label: 'Queued' },
  publishing: { icon: Send, tone: 'text-[#B45309]', label: 'Publishing' },
  partial: { icon: TriangleAlert, tone: 'text-[#B45309]', label: 'Partly sent' },
  sent: { icon: CircleCheck, tone: 'text-[#12914A]', label: 'Sent' },
  failed: { icon: CircleX, tone: 'text-[#E5484D]', label: 'Failed' },
};

export default function StatusIcon({
  status,
  className = 'h-3.5 w-3.5',
  title,
}: {
  status: string | null | undefined;
  className?: string;
  title?: string;
}) {
  const m = BY_STATUS[status ?? ''] ?? BY_STATUS.draft;
  const Icon = m.icon;
  return <Icon className={`shrink-0 ${m.tone} ${className}`} strokeWidth={2.2} aria-label={title ?? m.label} role="img" />;
}
