import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import LinkPageEditor from '@/components/LinkPageEditor';
import { getEntitlement } from '@/lib/billing/entitlement';
import { canHideBranding, LINK_PAGE_COOKIE, LINK_PAGE_LIMITS, LINK_STATS_DAYS, type LinkBlock } from '@/lib/linkPage';
import { listBlocks, listPages } from '@/lib/linkPageClient';
import { SITE_URL } from '@/lib/seo';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Edit link page' };

export const dynamic = 'force-dynamic';

/**
 * The link page editor (p184) for one page: ?page=<id>, else the page last
 * opened (cookie), else the first. The list of pages is /link-page.
 */
export default async function LinkPageEditRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sp = await searchParams;
  const sb = await createClient();
  const [pages, ent, jar] = await Promise.all([
    listPages(sb, ctx.workspace.id).catch(() => []),
    getEntitlement(ctx.workspace.id).catch(() => null),
    cookies(),
  ]);
  // No page yet, and not arriving from a template: claim one on the list.
  if (!pages.length && typeof sp.template !== 'string') redirect('/link-page');
  const plan = ent?.plan ?? 'free';
  const asked = typeof sp.page === 'string' ? sp.page : jar.get(LINK_PAGE_COOKIE)?.value;
  const page = pages.find((p) => p.id === asked) ?? pages[0];
  const blocks: LinkBlock[] = page ? await listBlocks(sb, ctx.workspace.id, page.id).catch(() => []) : [];
  return (
    <div className="w-full pt-4 sm:px-6 sm:pt-6 lg:px-0">
      {/* On a computer the editor fills the screen, so the heading is for screen readers only there. */}
      <p className="eyebrow lg:hidden">Link in bio</p>
      <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight sm:text-3xl lg:sr-only">Link page</h1>
      <LinkPageEditor
        workspaceId={ctx.workspace.id}
        initialPages={pages}
        initialPageId={page?.id ?? null}
        initialBlocks={blocks}
        plan={plan}
        pageLimit={LINK_PAGE_LIMITS[plan]}
        statsDays={LINK_STATS_DAYS[plan]}
        canHideBranding={canHideBranding(plan)}
        // The full analytics dashboard (p196) is Ultimate-only for now; every plan still records the data.
        fullAnalytics={plan === 'ultimate'}
        // Selling is on every paid plan, trials included (the entitlement counts a trial as its plan).
        canShop={!!ent && ent.plan !== 'free'}
        siteUrl={SITE_URL}
      />
    </div>
  );
}
