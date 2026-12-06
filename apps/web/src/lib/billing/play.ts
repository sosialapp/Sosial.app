import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';

/**
 * True when this workspace's plan is billed by Google Play (Android app) and
 * still in force. Stripe checkout, portal and cancel must leave it alone:
 * Google owns that subscription, only the Play app can change or cancel it.
 */
export async function livePlaySubscription(workspaceId: string): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin()
      .from('subscriptions')
      .select('billing_provider, status, current_period_end')
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    const s = data as { billing_provider?: string; status?: string; current_period_end?: string | null } | null;
    return (
      s?.billing_provider === 'google_play' &&
      ['active', 'trialing', 'past_due'].includes(s.status ?? '') &&
      (!s.current_period_end || Date.parse(s.current_period_end) > Date.now())
    );
  } catch {
    return false;
  }
}
