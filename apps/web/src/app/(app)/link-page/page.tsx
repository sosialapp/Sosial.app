import { redirect } from 'next/navigation';
import LinkPageEditor from '@/components/LinkPageEditor';
import { getEntitlement } from '@/lib/billing/entitlement';
import { canHideBranding, LINK_PAGE_LIMITS, LINK_STATS_DAYS, type LinkBlock } from '@/lib/linkPage';
import { listBlocks, listPages } from '@/lib/linkPageClient';
import { SITE_URL } from '@/lib/seo';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Link page' };

export const dynamic = 'force-dynamic';

/** The workspace's link-in-bio page(s): <site>/@handle (p184). */
export default async function LinkPageRoute() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const [pages, ent] = await Promise.all([
    listPages(sb, ctx.workspace.id).catch(() => []),
    getEntitlement(ctx.workspace.id).catch(() => null),
  ]);
  const plan = ent?.plan ?? 'free';
  const blocks: LinkBlock[] = pages[0] ? await listBlocks(sb, ctx.workspace.id, pages[0].id).catch(() => []) : [];
  return (
    <div className="w-full pt-4 sm:px-6 sm:pt-6">
      {/* On a computer the editor fills the screen, so the heading is for screen readers only there. */}
      <p className="eyebrow lg:hidden">Link in bio</p>
      <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight sm:text-3xl lg:sr-only">Link page</h1>
      <LinkPageEditor
        workspaceId={ctx.workspace.id}
        initialPages={pages}
        initialBlocks={blocks}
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
