import PageHeader from '@/components/ui/page-header';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from '@/components/icons';
import ChannelPostsView from '@/components/ChannelPostsView';
import { fetchPostingChannels } from '@/lib/posts';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { getLocale } from '@/lib/i18n/server';
import { channelPostMessages } from '@/lib/i18n/channelPosts';

export const metadata = { title: 'Posts' };
export const dynamic = 'force-dynamic';

/** Latest 50 posts per channel, made in Sosial or not, with delete on the network (p248). */
export default async function ChannelPostsPage({ searchParams }: { searchParams: Promise<{ channel?: string }> }) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const channels = await fetchPostingChannels(sb, ctx.workspace.id, ctx.workspace.role);
  const params = await searchParams;
  const locale = await getLocale();
  const m = channelPostMessages[locale] ?? channelPostMessages.en;

  return (
    <div className="flex min-h-screen flex-col lg:block">
      <PageHeader title={m.title}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div className="flex items-center gap-3">
          <Link href="/channels" aria-label="Channels" className="rounded-full p-1.5 text-muted transition hover:bg-paper-dim hover:text-ink">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Link>
          <div>
            <p className="eyebrow">Channels</p>
            <h1 className="font-display text-xl font-extrabold tracking-tight">{m.title}</h1>
          </div>
        </div>
        <p className="max-w-md text-xs text-muted">{m.subtitle}</p>
      </header>
      </PageHeader>
      <div className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6 sm:py-6 lg:mx-0 lg:max-w-none lg:p-0">
        <ChannelPostsView
          channels={channels}
          initialChannelId={params.channel ?? null}
          canDelete={ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin'}
        />
      </div>
    </div>
  );
}
