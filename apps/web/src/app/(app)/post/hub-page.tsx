import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import CreateHub, { type BankTabData, type Tab } from '@/components/CreateHub';
import { getEntitlement } from '@/lib/billing/entitlement';
import { BANK_ITEM_LIMITS, BANK_LEARN_WEEKLY, BANK_LIMITS, countItems, listBanks, listFolders, listItems } from '@/lib/contentBank';
import { fetchLiveChannels, fetchPosts } from '@/lib/posts';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const VALID_TABS: Tab[] = ['post', 'templates', 'ideas', 'import', 'bank'];

type Sb = Awaited<ReturnType<typeof createClient>>;

/** Content bank tab data: the banks (default first, created on first visit),
 *  the default bank's folders and items, and the plan's caps. */
async function loadBank(sb: Sb, workspaceId: string): Promise<BankTabData | undefined> {
  // One quick retry: a single dropped request shouldn't strand the tab.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await readBank(sb, workspaceId);
    } catch (e) {
      console.error(`[content-bank] load failed (attempt ${attempt})`, e instanceof Error ? e.message : e);
    }
  }
  return undefined;
}

async function readBank(sb: Sb, workspaceId: string): Promise<BankTabData> {
  const [banks, ent, itemCount] = await Promise.all([
    listBanks(sb, workspaceId),
    getEntitlement(workspaceId).catch(() => null),
    countItems(sb, workspaceId),
  ]);
  const plan = ent?.plan ?? 'free';
  const bankId = banks.find((b) => b.is_default)?.id ?? banks[0]?.id ?? null;
  const [folders, items] = bankId
    ? await Promise.all([listFolders(sb, workspaceId, bankId), listItems(sb, workspaceId, bankId)])
    : [[], []];
  return {
    banks,
    bankId,
    folders,
    items,
    itemCount,
    itemLimit: BANK_ITEM_LIMITS[plan],
    bankLimit: BANK_LIMITS[plan],
    learnWeekly: BANK_LEARN_WEEKLY[plan],
  };
}

/**
 * Mobile-style Post hub: composer, status lists (?filter=), templates,
 * ideas, bulk import and the content bank. One shared server component behind
 * five URLs, /post, /post-templates, /post-ideas, /post-import, /post-bank
 * (/post-publish redirects to /post?filter=all). The legacy ?tab= param still
 * works and only selects the initial tab; the path stays canonical.
 */
export default async function HubPage({ tab, searchTab }: { tab: Tab; searchTab?: string }) {
  const initialTab: Tab = (VALID_TABS as string[]).includes(searchTab ?? '')
    ? (searchTab as Tab)
    : tab;
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const [channels, allowed, posts, bankData] = await Promise.all([
    fetchLiveChannels(sb, ctx.workspace.id),
    ctx.workspace.role === 'member' ? sb.rpc('my_channel_ids') : null,
    // Unsigned: the list signs only the page on screen, the composer signs a
    // post when it is opened for editing.
    fetchPosts(sb, ctx.workspace.id, { sign: false }),
    initialTab === 'bank' ? loadBank(sb, ctx.workspace.id) : Promise.resolve(undefined),
  ]);
  // Create offers only the channels this person has in Team (p342). The post
  // lists keep every channel, for names and photos.
  const usable = !allowed || allowed.error ? null : new Set((allowed.data ?? []) as string[]);
  return (
    <Suspense
      fallback={
        <div className="w-full px-4 pt-6 sm:px-6 lg:p-0">
          <p className="eyebrow lg:hidden">Post</p>
          <h1 className="mt-1 lg:invisible font-display text-2xl font-extrabold tracking-tight sm:text-3xl">New post</h1>
        </div>
      }
    >
      <CreateHub
        channels={channels}
        postChannels={usable ? channels.filter((c) => usable.has(c.id)) : channels}
        workspaceId={ctx.workspace.id}
        userId={ctx.user.id}
        role={ctx.workspace.role}
        initialPosts={posts}
        initialTab={initialTab}
        bankData={bankData}
      />
    </Suspense>
  );
}
