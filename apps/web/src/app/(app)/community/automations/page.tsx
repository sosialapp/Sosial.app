import { X_INBOX } from '@/lib/xInbox';
import { redirect } from 'next/navigation';
import AutomationsManager from '@/components/automations/AutomationsManager';
import AiRepliesPanel from '@/components/automations/AiRepliesPanel';
import ByWidth from '@/components/ByWidth';
import AutoRepliesHome from '@/components/flow/AutoRepliesHome';
import CommunitySections from '@/components/CommunitySections';
import { getEntitlement } from '@/lib/billing/entitlement';
import { getEffectiveLimits } from '@/lib/billing/effective';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { isAutomationAdmin } from '@/lib/automations';
import { RULE_COLUMNS, type AutoReplyChannel, type AutoReplyEventRow, type AutoReplyRule, type AutoReplySettings } from '@/lib/autoReply';
import {
  AI_DRAFT_COLUMNS,
  AI_SETTINGS_COLUMNS,
  defaultAiReplySettings,
  type AiReplyDraft,
  type AiReplySettings,
} from '@/lib/aiReplies';
import { draftIsOpen } from '@/lib/aiReplies';
import { listDrafts } from '@/lib/aiRepliesServer';
import { byoAiEnabled } from '@/lib/ai/providers';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const metadata = { title: 'Automation' };
export const dynamic = 'force-dynamic';

const EVENT_COLUMNS =
  'id,workspace_id,rule_id,channel_id,target_kind,target_id,conversation_id,external_post_id,' +
  'external_id,author_key,target_preview,status,reason,reply_text,job_id,created_at,sent_at';

const REPLY_PROVIDERS = [
  'facebook', 'instagram', 'threads', 'mastodon', 'bluesky', 'youtube', 'linkedin',
  'telegram', 'vk', 'wordpress', 'hashnode', 'gmb', 'tiktok_business',
  ...(X_INBOX ? ['x'] : []),
];

/**
 * Keyword auto-replies (p115). The rules are evaluated by the worker, so this
 * page is only the editor + the activity log that explains every decision.
 */
export default async function AutomationsPage() {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');

  const sb = await createClient();
  const [ent, settingsRes, rulesRes, channelsRes, eventsRes, aiSettingsRes, aiDrafts, ownKey] = await Promise.all([
    getEntitlement(ctx.workspace.id),
    sb
      .from('auto_reply_settings')
      .select('workspace_id,paused,dry_run')
      .eq('workspace_id', ctx.workspace.id)
      .maybeSingle(),
    sb
      .from('auto_reply_rules')
      .select(RULE_COLUMNS)
      .eq('workspace_id', ctx.workspace.id)
      .order('priority', { ascending: false })
      .order('created_at', { ascending: true }),
    sb
      .from('connected_channels')
      .select('id,provider,handle,display_name,status,metadata')
      .eq('workspace_id', ctx.workspace.id)
      // Only active channels can reply; parked inactive rows stay out of the
      // automation channel picker (revoked rows are history too).
      .eq('status', 'connected')
      .in('provider', REPLY_PROVIDERS)
      .order('provider'),
    sb
      .from('auto_reply_events')
      .select(EVENT_COLUMNS)
      .eq('workspace_id', ctx.workspace.id)
      .order('created_at', { ascending: false })
      .limit(60),
    sb
      .from('ai_reply_settings')
      .select(AI_SETTINGS_COLUMNS)
      .eq('workspace_id', ctx.workspace.id)
      .maybeSingle(),
    loadAiDrafts(sb, ctx.workspace.id, ctx.user.id),
    hasOwnAiKey(ctx.workspace.id),
  ]);

  const effective = await getEffectiveLimits(ctx.workspace.id, ent.plan);
  const settings: AutoReplySettings = settingsRes.data ?? {
    workspace_id: ctx.workspace.id,
    paused: false,
    dry_run: false,
  };

  const canEdit = isAutomationAdmin(ctx.workspace.role);
  const rules = (rulesRes.data ?? []) as unknown as AutoReplyRule[];
  const channels = (channelsRes.data ?? []) as unknown as AutoReplyChannel[];
  const events = (eventsRes.data ?? []) as unknown as AutoReplyEventRow[];
  const ai = (simple: boolean) => (
    <AiRepliesPanel
      simple={simple}
      canEdit={canEdit}
      ownKey={ownKey}
      initialSettings={(aiSettingsRes.data as AiReplySettings | null) ?? defaultAiReplySettings(ctx.workspace.id)}
      initialDrafts={aiDrafts}
    />
  );

  const phone = (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <CommunitySections value="auto" />
      </div>
      <div className="pt-2">
        {ai(false)}
      </div>
      <div className="pt-4">
        <AutomationsManager
          plan={ent.plan}
          autoReplyDailyCap={effective.limits.autoReplyDailyCap}
          canEdit={canEdit}
          initialSettings={settings}
          initialRules={rules}
          initialChannels={channels}
          initialEvents={events}
        />
      </div>
    </div>
  );

  return (
    <ByWidth
      phone={phone}
      wide={
        <AutoRepliesHome
          plan={ent.plan}
          dailyCap={effective.limits.autoReplyDailyCap}
          canEdit={canEdit}
          initialSettings={settings}
          initialRules={rules}
          channels={channels}
          initialEvents={events}
          aiWaiting={aiDrafts.filter((d) => draftIsOpen(d.status)).length}
          ai={ai(true)}
        />
      }
    />
  );
}

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Drafts through the service role (which also closes drafts answered
 * elsewhere); members can still read them under RLS if that is unavailable.
 */
async function loadAiDrafts(sb: ServerClient, workspaceId: string, userId: string): Promise<AiReplyDraft[]> {
  try {
    return await listDrafts(workspaceId, userId);
  } catch {
    const { data } = await sb
      .from('ai_reply_drafts')
      .select(AI_DRAFT_COLUMNS)
      .eq('workspace_id', workspaceId)
      .neq('status', 'dismissed')
      .order('created_at', { ascending: false })
      .limit(60);
    return (data ?? []) as unknown as AiReplyDraft[];
  }
}

/** Self-hosted installs with their own AI key (p202) use no credits. */
async function hasOwnAiKey(workspaceId: string): Promise<boolean> {
  if (!byoAiEnabled()) return false;
  try {
    const { data } = await supabaseAdmin()
      .from('workspace_ai_providers')
      .select('enabled')
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    return (data as { enabled?: boolean } | null)?.enabled === true;
  } catch {
    return false;
  }
}
