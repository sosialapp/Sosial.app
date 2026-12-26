import PageHeader from '@/components/ui/page-header';
import { redirect } from 'next/navigation';
import AiProviderSection from '@/components/AiProviderSection';
import ApiKeysManager from '@/components/ApiKeysManager';
import McpSection from '@/components/McpSection';
import TeamManager from '@/components/TeamManager';
import TeamPicker from '@/components/TeamPicker';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { getEntitlement } from '@/lib/billing/entitlement';
import { byoAiEnabled } from '@/lib/ai/providers';
import { PLANS } from '@/lib/billing/plans';
import { getLocale } from '@/lib/i18n/server';
import { translator } from '@/lib/i18n/locales';
import { appMessages } from '@/lib/i18n/app';

export const metadata = { title: 'Team' };


export const dynamic = 'force-dynamic';

/** Workspace roster: members, pending invites, invite + remove (owner/admin). */
export default async function TeamPage() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const t = translator(appMessages, await getLocale());
  const sb = await createClient();
  // Entitlement resolution is independent of the roster read, so run them
  // together: this page is what a "switch team" refresh lands on, and the old
  // version serialised three entitlement queries before the batch below.
  const [ent, membersRes, invitesRes, grantsRes, channelsRes] = await Promise.all([
    getEntitlement(ctx.workspace.id),
    sb
      .from('workspace_members')
      .select('id, user_id, email, role, all_channels, can_manage_billing')
      .eq('workspace_id', ctx.workspace.id)
      .eq('status', 'active')
      .order('created_at', { ascending: true }),
    sb
      .from('invites')
      .select('id, email, role, all_channels, expires_at, token, emailed_at')
      .eq('workspace_id', ctx.workspace.id)
      .is('accepted_at', null)
      .order('created_at', { ascending: false }),
    sb.from('member_channel_grants').select('member_id, provider'),
    sb
      .from('connected_channels')
      .select('provider, external_id, display_name, handle, metadata')
      .eq('workspace_id', ctx.workspace.id)
      .eq('status', 'connected'),
  ]);

  const members = membersRes.data ?? [];
  const memberIds = members
    .map((m: { user_id: string | null }) => m.user_id)
    .filter((id): id is string => !!id);
  const [{ data: profRows }, { data: wsRow }, { data: memberships }] = await Promise.all([
    memberIds.length
      ? sb.from('profiles').select('id, avatar_url').in('id', memberIds)
      : Promise.resolve({ data: [] as { id: string; avatar_url: string | null }[] }),
    sb.from('workspaces').select('avatar_url').eq('id', ctx.workspace.id).maybeSingle(),
    sb
      .from('workspace_members')
      .select('role, workspaces!inner(id, name, avatar_url)')
      .eq('user_id', ctx.user.id)
      .eq('status', 'active'),
  ]);
  const memberAvatars: Record<string, string> = Object.fromEntries(
    ((profRows ?? []) as { id: string; avatar_url: string | null }[])
      .filter((p) => p.avatar_url)
      .map((p) => [p.id, p.avatar_url as string]),
  );
  const workspaces = (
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

  return (
    <div className="mx-auto w-full max-w-5xl pt-3 pb-4 sm:pt-6 lg:mx-0 lg:p-0">
      <PageHeader title={t('tmTeamH1')}>
      <header className="pb-6">
        <h1 className="font-display text-2xl font-extrabold tracking-tight sm:text-[28px]">{t('tmTeamH1')}</h1>
        <p className="mt-1 text-sm text-muted">{t('tmTeamSub')}</p>
      </header>
      </PageHeader>
      <TeamManager
        workspaceId={ctx.workspace.id}
        workspaceName={ctx.workspace.name}
        workspaceAvatar={(wsRow as { avatar_url?: string | null } | null)?.avatar_url ?? null}
        memberAvatars={memberAvatars}
        myUserId={ctx.user.id}
        myRole={ctx.workspace.role}
        planLabel={PLANS[ent.plan].label}
        switcher={
          <TeamPicker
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
                    ...workspaces,
                    { id: ctx.workspace.id, name: ctx.workspace.name, role: ctx.workspace.role },
                  ]
            }
          />
        }
        members={members}
        invites={invitesRes.data ?? []}
        grants={(grantsRes.data ?? []) as { member_id: string; provider: string }[]}
        channels={(channelsRes.data ?? []) as {
          provider: string;
          external_id: string;
          display_name: string | null;
          handle: string | null;
          metadata: Record<string, unknown> | null;
        }[]}
      />
      {byoAiEnabled() ? (
        <AiProviderSection
          canManage={ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin'}
        />
      ) : null}
      <McpSection
        canManage={ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin'}
      />
      <ApiKeysManager
        canManage={ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin'}
      />
    </div>
  );
}
