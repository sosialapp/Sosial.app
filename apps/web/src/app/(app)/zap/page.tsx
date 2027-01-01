import { redirect } from 'next/navigation';
import type { ComponentProps } from 'react';
import ByWidth from '@/components/ByWidth';
import ZapScreen from '@/components/flow/ZapScreen';
import ZapPage from '@/components/zap/ZapPage';
import ZapPreview from '@/components/zap/ZapPreview';
import { trialAvailable } from '@/lib/billing/trial';
import { PREVIEW_COLUMNS, type PreviewItem } from '@/lib/zap/preview';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';
import { isAutomationAdmin } from '@/lib/automations';
import { zapEnabled, zapStatus } from '@/lib/zap/access';
import { FEED_KINDS, ZAP_ACTION_COLUMNS, type ZapActionRow } from '@/lib/zap/feed';
import { setupFromRow } from '@/lib/zap/settings';
import { ZAP_REPORT_COLUMNS, type ZapReportRow } from '@/lib/zap/report';
import { getEntitlement } from '@/lib/billing/entitlement';
import { RULE_COLUMNS, type AutoReplyChannel, type AutoReplyRule, type AutoReplySettings } from '@/lib/autoReply';

/** First word of the name the user signed up or signed in with, if any. */
function firstNameOf(user: { user_metadata?: Record<string, unknown> | null }): string | undefined {
  const m = user.user_metadata ?? {};
  const raw = [m.full_name, m.name, m.first_name].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  return raw?.trim().split(/\s+/)[0] || undefined;
}

export const metadata = { title: 'Zap' };
export const dynamic = 'force-dynamic';

/** Zap (docs/zap-plan.md): the activity feed, report and setup. Who gets it is
 *  set in zap_config (p304): the beta list or everyone, and which plans. */
export default async function ZapRoute({ searchParams }: { searchParams: Promise<{ tab?: string; chat?: string }> }) {
  const sp = await searchParams;
  const initialTab = sp.tab === 'report' || sp.tab === 'setup' || sp.tab === 'activity' || sp.tab === 'chat' || sp.tab === 'flows' ? sp.tab : undefined;
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect('/login');
  const sb = await createClient();
  const ws = ctx.workspace.id;

  if (!(await zapEnabled(sb, ws))) {
    const st = await zapStatus(sb, ws);
    if (st?.preview) {
      const trialEligible = ctx.workspace.role === 'owner' && st?.plan === 'free' ? await trialAvailable(ws) : false;
      // Visible, but the plan doesn't include Zap (p304): what it would have handled.
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const { data: items } = await sb.from('zap_preview_items').select(PREVIEW_COLUMNS).eq('workspace_id', ws)
        .gte('created_at', since).order('created_at', { ascending: false }).limit(300);
      return (
        <ZapPreview
          items={(items ?? []) as PreviewItem[]}
          plans={st.plans ?? ['ultimate']}
          cap={st.preview_cap ?? 0}
          used={st.preview_used ?? 0}
          trialEligible={trialEligible}
        />
      );
    }
    // Only workspaces with Zap (Ultimate today, p305) see it: everyone else
    // gets no Zap page at all.
    redirect('/dashboard');
  }

  const weekAgo = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const [settings, channels, status, waiting, recent, reports, rules, replySettings, ent] = await Promise.all([
    sb.from('zap_settings').select('enabled,paused,role,goals,guardrails,autonomy').eq('workspace_id', ws).maybeSingle(),
    sb.from('connected_channels').select('id,provider,handle,display_name,status,metadata').eq('workspace_id', ws).order('provider'),
    zapStatus(sb, ws),
    sb.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', ws).eq('status', 'proposed')
      .in('kind', [...FEED_KINDS]).order('created_at').limit(200),
    sb.from('zap_actions').select(ZAP_ACTION_COLUMNS).eq('workspace_id', ws).not('status', 'in', '(proposed,thinking)')
      .in('kind', [...FEED_KINDS]).gte('created_at', weekAgo).order('created_at', { ascending: false }).limit(100),
    sb.from('zap_reports').select(ZAP_REPORT_COLUMNS).eq('workspace_id', ws).order('week_start', { ascending: false }).limit(8),
    sb.from('auto_reply_rules').select(RULE_COLUMNS).eq('workspace_id', ws)
      .order('priority', { ascending: false }).order('created_at', { ascending: true }),
    sb.from('auto_reply_settings').select('workspace_id,paused,dry_run').eq('workspace_id', ws).maybeSingle(),
    getEntitlement(ws),
  ]);

  const canManage = isAutomationAdmin(ctx.workspace.role);
  const page: ComponentProps<typeof ZapPage> = {
    canManage,
    initialSetup: setupFromRow(settings.data),
    initialPaused: settings.data?.paused === true,
    // Zap does not answer on WhatsApp yet.
    channels: ((channels.data ?? []) as unknown as (AutoReplyChannel & { status: string })[]).filter((c) => c.provider !== 'whatsapp'),
    status,
    initialActions: [...((waiting.data ?? []) as unknown as ZapActionRow[]), ...((recent.data ?? []) as unknown as ZapActionRow[])],
    reports: (reports.data ?? []) as unknown as ZapReportRow[],
    initialTab,
    workspaceId: ws,
    firstName: firstNameOf(ctx.user),
  };
  // Building flows is for owners and admins; everyone else keeps the activity view.
  if (!canManage) return <ZapPage {...page} />;
  return (
    <ByWidth
      phone={<ZapPage {...page} />}
      wide={
        <ZapScreen
          page={page}
          plan={ent.plan}
          initialChat={typeof sp.chat === 'string' ? sp.chat : undefined}
          initialRules={(rules.data ?? []) as unknown as AutoReplyRule[]}
          initialSettings={(replySettings.data as AutoReplySettings | null) ?? { workspace_id: ws, paused: false, dry_run: false }}
        />
      }
    />
  );
}
