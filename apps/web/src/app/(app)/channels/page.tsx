import { getLocale } from '@/lib/i18n/server';
import { navMessages } from '@/lib/i18n/nav';
import PageHeader from '@/components/ui/page-header';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import AvatarSync from '@/components/AvatarSync';
import { channelAvatar } from '@/lib/channelAvatar';
import ConnectPanel, { type FbPickPage, type GmbPickLocation } from '@/components/ConnectPanel';
import { fetchChannels } from '@/lib/posts';
import { FIRST_POST_SKIP_COOKIE, goToFirstPost } from '@/lib/firstPost';
import { isPublishableProvider } from '@/lib/providers';
import { getEntitlement } from '@/lib/billing/entitlement';
import type { ChatChannelsData } from '@/components/ChatChannels';
import type { WhatsappOverview } from '@/lib/whatsapp';
import { whatsappOpenTo } from '@/lib/whatsappServer';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const metadata = { title: 'Channels' };


export const dynamic = 'force-dynamic';

/** Mobile-style Connect list: one row per provider, expanding into accounts. */
export default async function ChannelsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; already?: string; error?: string; connect?: string; setup?: string }>;
}) {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const locale = await getLocale();
  const sb = await createClient();
  const params = await searchParams;
  const channels = await fetchChannels(sb, ctx.workspace.id);

  // Every way of connecting ends here with ?connected=. A workspace that has
  // never posted goes on to its first post: most people who stopped on this
  // list never started one.
  if (params.connected && !params.error) {
    const posted = await sb.from('posts').select('id').eq('workspace_id', ctx.workspace.id).neq('status', 'draft').limit(1);
    const go = goToFirstPost({
      connected: params.connected,
      error: params.error,
      hasLiveChannel: channels.some((c) => c.status === 'connected' && isPublishableProvider(c.provider)),
      hasPosted: !!posted.error || !!posted.data?.length,
      skipped: (await cookies()).get(FIRST_POST_SKIP_COOKIE)?.value === ctx.workspace.id,
    });
    if (go) redirect(`/start/post?connected=${encodeURIComponent(params.connected.slice(0, 40))}`);
  }
  const entitlement = await getEntitlement(ctx.workspace.id);
  let channelPool: {
    cap: number | null;
    used: number;
    active_cap?: number | null;
    active_used?: number;
    switch_enabled?: boolean;
    plan_paused?: number;
  } | null = null;
  try {
    const { data } = await sb.rpc('channel_pool', { p_workspace_id: ctx.workspace.id });
    if (data && typeof data === 'object') {
      const p = data as {
        cap?: unknown;
        used?: unknown;
        active_cap?: unknown;
        active_used?: unknown;
        switch_enabled?: unknown;
        plan_paused?: unknown;
      };
      if (typeof p.used === 'number') {
        channelPool = {
          cap: typeof p.cap === 'number' ? p.cap : null,
          used: p.used,
          active_cap: typeof p.active_cap === 'number' ? p.active_cap : null,
          active_used: typeof p.active_used === 'number' ? p.active_used : undefined,
          switch_enabled: p.switch_enabled === true,
          plan_paused: typeof p.plan_paused === 'number' ? p.plan_paused : 0,
        };
      }
    }
  } catch {
    channelPool = null;
  }

  // WhatsApp Business: only on Ultimate, where the CRM is. Other plans see it
  // with "Included in Ultimate" once WhatsApp is open to everyone. When it
  // cannot be read the group is left out, and the page still works.
  let chats: ChatChannelsData | null = null;
  if (whatsappOpenTo(ctx.user)) {
    const [allowed, overview] = await Promise.all([
      sb.rpc('crm_allowed', { p_workspace: ctx.workspace.id }),
      sb.rpc('whatsapp_overview', { p_workspace: ctx.workspace.id }),
    ]);
    if (allowed.data === true) {
      if (!overview.error) chats = { whatsapp: overview.data as WhatsappOverview };
    } else if (!allowed.error && process.env.WHATSAPP_OPEN === '1') chats = { whatsapp: null };
  }

  // Facebook Page pick pending from the OAuth callback (httpOnly cookie).
  let fbPick: FbPickPage[] | null = null;
  let fbOmitted = 0;
  if (params.connect === 'facebook') {
    try {
      const jar = await cookies();
      const raw = jar.get('sosial_fb_pick')?.value;
      const pick = raw
        ? (JSON.parse(Buffer.from(raw, 'base64url').toString()) as {
            workspace_id?: string;
            pages?: FbPickPage[];
            omitted?: number;
          })
        : null;
      if (pick?.workspace_id === ctx.workspace.id && Array.isArray(pick.pages)) {
        fbPick = pick.pages;
        fbOmitted = typeof pick.omitted === 'number' ? pick.omitted : 0;
      }
    } catch {
      fbPick = null;
    }
  }

  // GBP location pick pending from the OAuth callback (httpOnly cookie).
  let gmbPick: GmbPickLocation[] | null = null;
  if (params.connect === 'gmb') {
    try {
      const jar = await cookies();
      const raw = jar.get('sosial_fb_pick')?.value;
      const pick = raw
        ? (JSON.parse(Buffer.from(raw, 'base64url').toString()) as {
            workspace_id?: string;
            gmb?: { locations?: GmbPickLocation[] };
          })
        : null;
      if (pick?.workspace_id === ctx.workspace.id && Array.isArray(pick.gmb?.locations)) {
        gmbPick = pick.gmb!.locations;
      }
    } catch {
      gmbPick = null;
    }
  }

  // Disconnected accounts are revoked, not deleted: the row stays so old posts
  // keep their destination, but it is no longer a connected account to show.
  // (Delete data is the separate opt-in path that removes the row for good.)
  // They still drive a "needs reconnect" warning on the provider tile: a dead
  // YouTube/Facebook login must be visible even though the account row is gone.
  const visibleChannels = channels.filter((c) => c.status !== 'revoked');
  const revokedChannels = channels.filter((c) => c.status === 'revoked');

  const missingAvatars = visibleChannels.filter(
    (c) => c.status === 'connected' && !channelAvatar(c.metadata),
  ).length;

  return (
    <div className="flex min-h-screen flex-col lg:block">
      <AvatarSync workspaceId={ctx.workspace.id} missing={missingAvatars} />
      <PageHeader title={navMessages[locale].channels}>
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div>
          <p className="eyebrow">Channels</p>
          <h1 className="font-display text-xl font-extrabold tracking-tight">Connected accounts</h1>
        </div>
      </header>
      </PageHeader>

      <div className="mx-auto w-full max-w-5xl px-4 pt-4 sm:px-6 sm:pt-6 lg:mx-0 lg:max-w-none lg:p-0">
        <ConnectPanel
          workspaceId={ctx.workspace.id}
          channels={visibleChannels}
          revoked={revokedChannels}
          fbPick={fbPick}
          fbOmitted={fbOmitted}
          gmbPick={gmbPick}
          status={{ connected: params.connected, already: params.already, error: params.error }}
          canManage={ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin'}
          plan={entitlement.plan}
          channelPool={channelPool}
          chats={chats}
          setup={(params.setup ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 30)}
        />
      </div>

      <p className="mx-auto w-full max-w-5xl px-6 py-6 text-xs text-faint lg:mx-0 lg:px-0 lg:pt-10">
        Owners and admins can disconnect an account here: disconnecting deletes its tokens from the
        vault and pauses anything scheduled for it, while Delete data also erases the history Sosial
        kept for it. Members see the accounts they are assigned on the Team page.
      </p>
    </div>
  );
}
