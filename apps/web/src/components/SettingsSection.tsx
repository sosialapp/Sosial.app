import type { ReactNode } from 'react';

/**
 * One settings block on the Team page: a short label rail on the left, the
 * working area on the right, a hairline above. The page used to be a stack of
 * four identical rounded cards, which is why members, an AI connector and API
 * keys all read as the same thing at a glance — the rail separates them by
 * position instead of by another border.
 *
 * One column below sm: the rail collapses to a header line and the action
 * moves under it.
 */
export default function SettingsSection({
  title,
  description,
  aside,
  action,
  tour,
  children,
}: {
  title: string;
  description?: string;
  /** Quiet meta under the description (counts, limits, marks). */
  aside?: ReactNode;
  /** The section's single primary control. */
  action?: ReactNode;
  /** Spot a page walkthrough can point at (components/tour): the title and description. */
  tour?: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-5 border-t border-line-soft py-8 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)] sm:gap-10">
      <header className="min-w-0 self-start" data-tour={tour}>
        <div className="flex items-center justify-between gap-3 sm:block">
          <h2 className="font-display text-[15px] font-extrabold leading-tight tracking-tight text-ink">
            {title}
          </h2>
          {action ? <div className="shrink-0 sm:hidden">{action}</div> : null}
        </div>
        {description ? (
          <p className="mt-2 max-w-[24ch] text-xs leading-relaxed text-muted">{description}</p>
        ) : null}
        {aside ? <div className="mt-3">{aside}</div> : null}
        {action ? <div className="mt-4 hidden sm:block">{action}</div> : null}
      </header>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
