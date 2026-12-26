import type { ReactNode } from 'react';

/**
 * The top of every signed-in page on computers: what it is on the left, what
 * you can do on the right. One size, one place, so the title never jumps
 * between pages. Phones keep the header they had, passed as children.
 */
export default function PageHeader({
  title,
  sub,
  actions,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  /** The page's phone header. */
  children?: ReactNode;
}) {
  return (
    <>
      <header className="hidden items-center gap-6 pt-8 pb-6 lg:flex">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[22px] leading-tight font-medium tracking-[-0.02em]">{title}</h1>
          {sub ? <p className="mt-1 text-sm text-muted">{sub}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      {children ? <div className="lg:hidden">{children}</div> : null}
    </>
  );
}
