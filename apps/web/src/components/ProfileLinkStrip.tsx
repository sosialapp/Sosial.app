import Link from 'next/link';
import { SITE_HOST } from '@/lib/instance';
import { ArrowUpRight, Link2 } from '@/components/icons';
import { listPages, pageStats } from '@/lib/linkPageClient';
import { createClient } from '@/lib/supabase/server';

/**
 * Home's bridge to Profile link mode (lib/appMode): the page's address and
 * its last 7 days, one click from the editor. No page yet: an invitation to
 * claim one. Streams in on its own, so Home never waits for it.
 */
export default async function ProfileLinkStrip({ workspaceId }: { workspaceId: string }) {
  const sb = await createClient();
  const pages = await listPages(sb, workspaceId).catch(() => []);
  const page = pages[0];
  const stats = page ? await pageStats(sb, page.id, 7).catch(() => null) : null;
  return (
    <Link
      href="/link-page"
      className="mt-4 flex items-center gap-4 rounded-3xl border border-line bg-card p-4 transition hover:shadow-[0_2px_10px_rgba(28,26,20,0.1)] sm:p-5"
    >
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-accent-soft text-ink">
        <Link2 className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-bold text-muted">Profile link</span>
        <span className="block truncate font-display text-base font-extrabold tracking-tight">
          {page ? `${SITE_HOST}/@${page.handle}` : 'Claim your free link in bio'}
        </span>
        <span className="block truncate text-[11px] font-bold text-faint">
          {page
            ? page.published
              ? `${(stats?.views ?? 0).toLocaleString()} views · ${(stats?.clicks ?? 0).toLocaleString()} clicks in 7 days`
              : 'Not published yet'
            : 'One page for every link, your shop and your socials'}
        </span>
      </span>
      <span className="hidden items-center gap-1 text-xs font-bold text-soft sm:inline-flex">
        {page ? 'Open' : 'Start'}
        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
      </span>
    </Link>
  );
}
