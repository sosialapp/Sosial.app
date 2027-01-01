import { redirect } from 'next/navigation';
import LinkPagesDashboard from '@/components/LinkPagesDashboard';
import { getEntitlement } from '@/lib/billing/entitlement';
import { signPaths } from '@/lib/contentBank';
import { LINK_PAGE_LIMITS } from '@/lib/linkPage';
import { cleanProfile, isFormPage, pagePath } from '@/lib/linkProfile';
import { listPages, pagesOverview } from '@/lib/linkPageClient';
import { SITE_URL } from '@/lib/seo';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Link pages' };

export const dynamic = 'force-dynamic';

/** Addresses that belong to the editor (rail sections, templates, checkout returns). */
const EDITOR_PARAMS = ['view', 'template', 'handle', 'page'];

/**
 * Profile link home: every link page of the workspace with its last 7 days,
 * whether it is live, the plan's page allowance, and a new page. The editor
 * for one page is /link-page/edit.
 */
export default async function LinkPagesRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  // Older links (and Stripe's return) still point here: send them on to the editor.
  if (EDITOR_PARAMS.some((k) => typeof sp[k] === 'string')) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === 'string') q.set(k, v);
    redirect(`/link-page/edit?${q}`);
  }
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const [pages, ent] = await Promise.all([
    listPages(sb, ctx.workspace.id).catch(() => []),
    getEntitlement(ctx.workspace.id).catch(() => null),
  ]);
  const plan = ent?.plan ?? 'free';
  const avatarIds = pages.map((p) => p.avatar_media_id).filter((x): x is string => !!x);
  const [stats, avatars, responses] = await Promise.all([
    pagesOverview(sb, ctx.workspace.id, pages.map((p) => p.id), 7).catch(() => ({})),
    avatarIds.length
      ? (async () => {
          const { data } = await sb.from('media_assets').select('id,thumb_path,storage_path').eq('workspace_id', ctx.workspace.id).in('id', avatarIds);
          const rows = (data ?? []) as { id: string; thumb_path: string | null; storage_path: string }[];
          const signed = await signPaths(sb, rows.map((r) => r.thumb_path || r.storage_path)).catch(() => new Map<string, string>());
          return Object.fromEntries(rows.map((r) => [r.id, signed.get(r.thumb_path || r.storage_path) ?? '']).filter(([, u]) => u));
        })().catch(() => ({}))
      : Promise.resolve({}),
    // Form answers per page, so they can be found without opening each form.
    Promise.all(
      pages.map(async (p) => {
        const { count } = await sb.from('link_form_responses').select('id', { count: 'exact', head: true }).eq('workspace_id', ctx.workspace.id).eq('page_id', p.id);
        return [p.id, count ?? 0] as const;
      }),
    ).then((r) => Object.fromEntries(r.filter(([, n]) => n > 0))).catch(() => ({}) as Record<string, number>),
  ]);
  return (
    <LinkPagesDashboard
      workspaceId={ctx.workspace.id}
      pages={pages.map((p) => ({ id: p.id, handle: p.handle, title: p.title, published: p.published, avatarId: p.avatar_media_id, avatar: p.avatar_media_id ? (avatars as Record<string, string>)[p.avatar_media_id] ?? null : null, form: isFormPage(cleanProfile(p.profile)), path: pagePath(p) }))}
      stats={stats}
      responses={responses}
      plan={plan}
      pageLimit={LINK_PAGE_LIMITS[plan]}
      siteUrl={SITE_URL}
    />
  );
}
