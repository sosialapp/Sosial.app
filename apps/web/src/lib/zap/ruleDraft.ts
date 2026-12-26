import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelInfo, readRuleCards } from '@/lib/zap/ruleCards';
import { providerCanReply, type AutoReplyChannel } from '@/lib/autoReply';

export type RuleDraft =
  | { ok: true; cards: ReturnType<typeof readRuleCards>['cards']; question: ReturnType<typeof readRuleCards>['question']; dropped: ReturnType<typeof readRuleCards>['dropped']; ids: string[]; costMicros: number }
  | { ok: false; status: number; error: string };

/**
 * Plain words → auto-reply rule cards (Phase 3), stored as proposals in
 * zap_actions. Nothing is saved as a rule or switched on here. Used by
 * /api/zap/automation and by the Zap chat (Phase 7). The caller checks who
 * may ask and the daily cap.
 */
export async function draftRules(ws: string, text: string, opts: { runId: string | null; source: 'automation' | 'chat'; chatMessageId?: string }): Promise<RuleDraft> {
  const admin = supabaseAdmin();
  const [chs, rules, voice, facts] = await Promise.all([
    admin.from('connected_channels').select('id,provider,handle,display_name,status').eq('workspace_id', ws).eq('status', 'connected').order('provider'),
    admin.from('auto_reply_rules').select('name,keywords').eq('workspace_id', ws).limit(40),
    admin.from('zap_voice').select('profile').eq('workspace_id', ws).maybeSingle(),
    admin.rpc('zap_workspace_facts', { p_workspace_id: ws }),
  ]);
  const channels = ((chs.data ?? []) as AutoReplyChannel[])
    .filter((c) => c.provider !== 'x' && (providerCanReply('comment', c.provider) || providerCanReply('message', c.provider)))
    .map((c) => ({ ...c, ...channelInfo(c) }));
  if (!channels.length) return { ok: false, status: 400, error: 'Connect a channel that can reply to comments or messages first.' };
  const pageFacts = JSON.stringify(facts.data ?? []).slice(0, 6000);

  let ai: { ok?: boolean; result?: unknown; error?: string; model?: string; prompt_chars?: number; byo?: boolean } | null = null;
  try {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/zap-agent`, {
      method: 'POST',
      headers: { apikey: key ?? '', Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'rule',
        workspace_id: ws,
        text,
        channels: channels.map(({ label, comments, messages, dm_commenter }) => ({ label, comments, messages, dm_commenter })),
        existing: (rules.data ?? []).map((r) => `${r.name}: ${(r.keywords as string[] | null)?.join(', ') ?? ''}`),
        page_facts: pageFacts,
        voice: { profile: voice.data?.profile ?? '', examples: [] },
      }),
      signal: AbortSignal.timeout(75_000),
    });
    ai = await r.json().catch(() => null);
  } catch {
    ai = null;
  }
  if (!ai?.ok) return { ok: false, status: 502, error: String(ai?.error ?? 'Zap could not draft that right now. Try again in a minute.').slice(0, 300) };

  const { cards, question, dropped } = readRuleCards(ai.result, channels, `${text}\n${pageFacts}`);
  // "My newest post": pin it to the post it is today.
  await Promise.all(
    cards.map(async (c) => {
      if (c.posts !== 'latest' || !c.rule.channel_id) return;
      const { data } = await admin
        .from('channel_posts')
        .select('external_id')
        .eq('channel_id', c.rule.channel_id)
        .is('deleted_at', null)
        .not('posted_at', 'is', null)
        .order('posted_at', { ascending: false })
        .limit(1);
      const id = (data?.[0] as { external_id: string } | undefined)?.external_id;
      // Not read yet: let the owner pick it instead of answering everywhere.
      if (id) c.rule.only_posts = [id];
      else c.posts = 'choose';
    }),
  );
  let ids: string[] = [];
  if (cards.length) {
    const { data } = await admin
      .from('zap_actions')
      .insert(
        cards.map((c) => ({
          workspace_id: ws,
          run_id: opts.runId,
          skill: 'automation',
          kind: 'rule',
          channel_id: c.rule.channel_id,
          status: 'proposed',
          reason: text.slice(0, 300),
          payload: {
            rule: c.rule, channel_label: c.channel_label, posts: c.posts, request: text, mode: 'suggest', model: ai?.model ?? null,
            source: opts.source, ...(opts.chatMessageId ? { chat_message_id: opts.chatMessageId } : {}),
          },
        })),
      )
      .select('id');
    ids = (data ?? []).map((r) => String(r.id));
  }
  // Same estimate as the worker (zapGuard.estimateCost): about 4 characters a token.
  const tokensIn = Math.ceil((Number(ai.prompt_chars) || text.length + 4000) / 4);
  const tokensOut = Math.ceil(JSON.stringify(ai.result ?? {}).length / 4);
  const costMicros = ai.byo ? 0 : Math.ceil(tokensIn * 0.1 + tokensOut * 0.5);
  return { ok: true, cards, question, dropped, ids, costMicros };
}
