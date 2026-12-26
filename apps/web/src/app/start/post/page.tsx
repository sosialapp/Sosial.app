import Image from 'next/image';
import { redirect } from 'next/navigation';
import ThemeScope from '@/components/ThemeScope';
import { getLocale } from '@/lib/i18n/server';
import { messagesFor } from '@/lib/i18n/locales';
import { firstPostMessages } from '@/lib/i18n/firstPost';
import { appMessages } from '@/lib/i18n/app';
import { MessagesProvider } from '@/lib/i18n/client';
import { fetchPostingChannels } from '@/lib/posts';
import { isPublishableProvider } from '@/lib/providers';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import FirstPost from './FirstPost';

export const metadata = { title: 'Your first post', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * Last onboarding step, after /start and connecting channels: Sosial writes
 * the first post with the user and sends it out, so a new account ends its
 * first session with something published instead of an empty composer.
 */
export default async function FirstPostPage({ searchParams }: { searchParams: Promise<{ connected?: string }> }) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login?next=/start/post');
  const sb = await createClient();
  const channels = (await fetchPostingChannels(sb, ctx.workspace.id, ctx.workspace.role).catch(() => [])).filter((c) =>
    isPublishableProvider(c.provider),
  );
  // Nothing to post to yet: connecting comes first.
  if (!channels.length) redirect('/channels');
  const locale = await getLocale();
  const { connected } = await searchParams;
  // TikTok's settings read the app's texts; send only the ones they use.
  const ttCopy = Object.fromEntries(
    Object.entries(messagesFor(appMessages, locale)).filter(([k]) => /^tt[A-Z]/.test(k) || k === 'cpTtAudienceErr'),
  );

  return (
    <ThemeScope site>
      <main className="min-h-screen bg-bone px-4 py-10 text-ink sm:py-14">
        <div className="mx-auto w-full max-w-2xl">
          <div className="mb-8 flex items-center justify-center gap-2.5">
            <Image src="/bolt.png" alt="" width={30} height={30} />
            <span className="font-display text-xl font-extrabold tracking-tight">Sosial</span>
          </div>
          <MessagesProvider messages={ttCopy}>
          <FirstPost
            workspaceId={ctx.workspace.id}
            userId={ctx.user.id}
            role={ctx.workspace.role}
            channels={channels}
            locale={locale}
            copy={messagesFor(firstPostMessages, locale)}
            justConnected={channels.find((c) => c.provider === connected)?.provider ?? null}
          />
          </MessagesProvider>
        </div>
      </main>
    </ThemeScope>
  );
}
