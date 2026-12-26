import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import WorkspaceSwitcher, { type WorkspaceOption } from '@/components/WorkspaceSwitcher';
import ContentArea from '@/components/ContentArea';
import SwitchTransition from '@/components/SwitchTransition';
import Sidebar from '@/components/Sidebar';
import Tour from '@/components/tour/Tour';
import AnnouncementPopup from '@/components/AnnouncementPopup';
import NotificationBell from '@/components/NotificationBell';
import ChannelWatch from '@/components/ChannelWatch';
// Link, Image, ThemeScope, ThemeToggle and MessagesProvider come through
// AppShellClient so public pages don't download this layout's chunks (see there).
import { Image, Link, MessagesProvider, ThemeScope, ThemeToggle } from '@/components/AppShellClient';
import { appMessages } from '@/lib/i18n/app';
import { messagesFor } from '@/lib/i18n/locales';
import { getLocale } from '@/lib/i18n/server';
import { providerMeta } from '@/lib/providers';
import { countReconnect, fetchChannels } from '@/lib/posts';
import { getOwnerLimits } from '@/lib/billing/effective';
import { createClient, getWorkspaceContext, hasSupabaseEnv } from '@/lib/supabase/server';
import { cookies, headers } from 'next/headers';
import { cleanMode, MODE_COOKIE } from '@/lib/appMode';
import { recordSigninCountry } from '@/lib/signinCountry';
import { isNewAccount, isReturning } from '@/lib/offers';
import type { ConnectedChannel } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * Masthead Connect pill, same as the mobile app: card pill with a stacked
 * row of brand tiles (20px colour disc + white glyph, 3px apart so each
 * mark shows whole and centred, max 4 then +n) and
 * "Connect". deliberately photo-free, profile pictures with corner badges
 * turn to clutter at this size. Stack shows only when channels are connected.
 */
function ConnectHeader({ channels }: { channels: ConnectedChannel[] }) {
  const MAX_LOGOS = 4;
  const shown = channels.slice(0, MAX_LOGOS);
  const extra = channels.length - shown.length;
  return (
    <Link
      href="/channels"
      aria-label={channels.length ? `${channels.length} channels, manage` : 'Connect channels'}
      className="flex h-9 shrink-0 items-center gap-2 rounded-full border border-line bg-card pl-2 pr-3 transition hover:shadow-[0_2px_8px_rgba(28,26,20,0.12)]"
    >
      {shown.length > 0 ? (
        <span className="flex items-center gap-[3px]">
          {shown.map((c) => (
            <span
              key={c.id}
              className="flex shrink-0 rounded-full"
              title={providerMeta(c.provider).label}
            >
              <BrandIcon provider={c.provider as BrandProvider} className="h-5 w-5" />
            </span>
          ))}
          {extra > 0 ? (
            <span className="ml-1 text-xs font-bold text-muted">+{extra}</span>
          ) : null}
        </span>
      ) : null}
      <span className="text-sm font-bold text-soft">Connect</span>
    </Link>
  );
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  if (!hasSupabaseEnv()) redirect('/login');
  const locale = await getLocale();
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  // Social media or Profile link (lib/appMode): the last one used, for pages both share.
  const jar = await cookies();
  const lastMode = cleanMode(jar.get(MODE_COOKIE)?.value);
  // Owner reports: the country this user signs in from (Cloudflare header,
  // throttled, fire-and-forget, never blocks the page).
  recordSigninCountry(sb, ctx.user.id, (await headers()).get('cf-ipcountry'));
  // Fire the masthead's two reads together: they're independent, and on every
  // workspace switch this layout re-renders, so the serial hop was felt.
  const [allChannels, { data: memberships }, prevSeen, ownerLimits, ownedCountRes, zapOn] = await Promise.all([
    fetchChannels(sb, ctx.workspace.id),
    sb
      .from('workspace_members')
      .select('role, workspaces!inner(id, name, avatar_url)')
      .eq('user_id', ctx.user.id)
      .eq('status', 'active'),
    // Records this visit and returns the one before (p246): 14+ days away
    // shows the Welcome back card. Never blocks or breaks the page.
    Promise.resolve(sb.rpc('mark_seen'))
      .then((r) => (r.error ? null : (r.data as string | null)))
      .catch(() => null),
    getOwnerLimits(ctx.user.id).catch(() => null),
    sb
      .from('workspaces')
      .select('id', { count: 'exact', head: true })
      .eq('owner_id', ctx.user.id)
      .eq('is_payg', false),
    // Zap (p304): 'on', 'preview' (plan without Zap) or 'off'.
    Promise.resolve(sb.rpc('zap_nav', { p_workspace_id: ctx.workspace.id })).then((r) => (r.error ? 'off' : String(r.data ?? 'off'))).catch(() => 'off'),
  ]);
  // null is unlimited, so do not collapse it with ?? 1; only fall back when
  // the limits lookup itself failed.
  const workspaceLimit = ownerLimits ? ownerLimits.limits.workspaces : 1;
  const ownedWorkspaces = ownedCountRes.count ?? 0;
  const canCreateTeam = workspaceLimit === null || ownedWorkspaces < workspaceLimit;
  const workspaces: WorkspaceOption[] = (
    ((memberships ?? []) as unknown as {
      role: string;
      workspaces: { id: string; name: string | null; avatar_url: string | null };
    }[])
  )
    .map((m) => ({
      id: String(m.workspaces.id),
      name: String(m.workspaces.name ?? 'My team'),
      role: String(m.role),
      avatar_url: (m.workspaces.avatar_url ?? null) as string | null,
    }))
    .sort((a, b) => (b.id === ctx.workspace.id ? 1 : 0) - (a.id === ctx.workspace.id ? 1 : 0));

  const channels = allChannels.filter((c) => c.status === 'connected');

  return (
    <MessagesProvider messages={messagesFor(appMessages, locale)}>
      <ThemeScope className="app-shell min-h-screen bg-bone text-ink">
        <SwitchTransition currentId={ctx.workspace.id}>
          {/* Floating pill masthead: detached look, aligned to the content
              column. The sticky zone itself is opaque theme background (the
              document body is hardwired white, which would bleed through a
              transparent zone) and uses padding, not margin, so no gap can
              show through. Left clearance keeps it clear of the fixed rail.
              On computers the same bar (team and bell only) is the top of the
              menu, see `.app-top` in globals.css. */}
          <div className="app-top sticky top-0 z-30 bg-bone pt-3 pr-4 pb-2 pl-[76px] sm:pr-6 sm:pl-24">
            <header className="app-top-bar mx-auto flex h-12 w-full max-w-7xl items-center gap-2.5 rounded-full border border-line bg-card/95 pr-2 pl-4 shadow-[0_8px_30px_rgba(28,26,20,0.12)] backdrop-blur-sm">
              <Image src="/bolt.png" alt="Sosial" width={24} height={24} className="lg:hidden" />
              <span className="min-w-0 flex-1 lg:hidden" aria-hidden="true" />
              <WorkspaceSwitcher
                canCreateTeam={canCreateTeam}
                current={{
                  id: ctx.workspace.id,
                  name: ctx.workspace.name,
                  role: ctx.workspace.role,
                  avatar_url: workspaces.find((w) => w.id === ctx.workspace.id)?.avatar_url ?? null,
                }}
                workspaces={
                  workspaces.some((w) => w.id === ctx.workspace.id)
                    ? workspaces
                    : [
                        {
                          id: ctx.workspace.id,
                          name: ctx.workspace.name,
                          role: ctx.workspace.role,
                        },
                        ...workspaces,
                      ]
                }
              />
              <span className="contents lg:hidden">
                <ConnectHeader channels={channels} />
                <ThemeToggle />
              </span>
              <NotificationBell />
            </header>
          </div>
          {/* Left clearance for the fixed rail on every breakpoint; no bottom dock anymore. */}
          <main className="app-main mx-auto min-w-0 w-full max-w-7xl flex-1 pr-4 pb-14 pl-[76px] sm:pl-24 sm:pr-6">
            <div className="app-width">
              <ContentArea>{children}</ContentArea>
            </div>
          </main>
          <Sidebar
            workspaceId={ctx.workspace.id}
            zap={zapOn === 'on'}
            zapPreview={zapOn === 'preview'}
            reconnect={countReconnect(allChannels)}
            initialMini={jar.get('sosial_nav')?.value === 'mini'}
            initialMode={lastMode}
          />
          <ChannelWatch
            workspaceId={ctx.workspace.id}
            signature={channels.map((c) => c.id).sort().join(',')}
          />
          {/* New accounts get the one-time "What Sosial offers" card before the first tour;
              anyone back after 14+ days gets its Welcome back version. */}
          <Tour newUser={isNewAccount(ctx.user.created_at)} returning={isReturning(prevSeen)} />
          <AnnouncementPopup />
        </SwitchTransition>
      </ThemeScope>
    </MessagesProvider>
  );
}
