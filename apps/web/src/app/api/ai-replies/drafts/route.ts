import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelAllowed, channelLimit } from '@/lib/chatAccess';
import { requireAutomationMember } from '@/lib/automations';
import { replyLimit } from '@/lib/autoReply';
import { AI_DRAFT_COLUMNS, draftIsOpen, type AiReplyDraft } from '@/lib/aiReplies';
import { listDrafts } from '@/lib/aiRepliesServer';

export const dynamic = 'force-dynamic';

const OPEN = ['pending', 'needs_human', 'failed'] as const;
const MAX_TEXT = 2000;

/**
 * Inbox copilot drafts (p203).
 *
 * GET lists what needs a person (drafts waiting for approval, messages the AI
 * left for a human, failed sends), what is on its way, and the latest sent.
 * Drafts whose comment or DM was already answered somewhere else are closed
 * here, so the list never asks someone to answer twice.
 *
 * POST { id, action: "send" | "dismiss", text? } sends a draft (optionally
 * edited) through the same reply_comment / send_message jobs the inbox uses,
 * or dismisses it. Any workspace member can do this on the channels they have
 * in Team, like replying in the inbox; the settings themselves are owners and admins only.
 */
export async function GET() {
  const caller = await requireAutomationMember();
  if ('error' in caller) return caller.error;
  return Response.json({ drafts: await listDrafts(caller.ctx.workspace.id, caller.ctx.user.id) });
}

export async function POST(req: Request) {
  const caller = await requireAutomationMember();
  if ('error' in caller) return caller.error;
  const { ctx } = caller;

  let body: { id?: unknown; action?: unknown; text?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'Body must be JSON.' }, { status: 400 });
  }
  const id = typeof body.id === 'string' ? body.id : '';
  const action = body.action === 'send' || body.action === 'dismiss' ? body.action : null;
  if (!id || !action) return Response.json({ error: 'Send id and action (send or dismiss).' }, { status: 400 });

  const admin = supabaseAdmin();
  const { data: row } = await admin
    .from('ai_reply_drafts')
    .select(AI_DRAFT_COLUMNS)
    .eq('id', id)
    .eq('workspace_id', ctx.workspace.id)
    .maybeSingle();
  const draft = row as unknown as AiReplyDraft | null;
  if (!draft || !channelAllowed(await channelLimit(admin, ctx.workspace.id, ctx.user.id), draft.channel_id)) return Response.json({ error: 'Draft not found. Refresh the list.' }, { status: 404 });
  if (!draftIsOpen(draft.status)) {
    return Response.json({ error: `This draft is already ${draft.status.replace('_', ' ')}.` }, { status: 409 });
  }

  const decided = { decided_by: ctx.user.id, decided_at: new Date().toISOString() };

  if (action === 'dismiss') {
    const { data } = await admin
      .from('ai_reply_drafts')
      .update({ status: 'dismissed', ...decided })
      .eq('id', id)
      .in('status', [...OPEN])
      .select(AI_DRAFT_COLUMNS)
      .maybeSingle();
    if (!data) return Response.json({ error: 'Someone else already handled this draft.' }, { status: 409 });
    return Response.json({ draft: data });
  }

  // ---- send ----
  const text = (typeof body.text === 'string' ? body.text : draft.draft_text).trim();
  const limit = Math.min(replyLimit(draft.target_kind, draft.platform), MAX_TEXT);
  if (!text) return Response.json({ error: 'Write a reply first.' }, { status: 400 });
  if (text.length > limit) {
    return Response.json({ error: `Replies here are limited to ${limit} characters.` }, { status: 400 });
  }

  const { data: ch } = await admin
    .from('connected_channels')
    .select('id,status')
    .eq('id', draft.channel_id)
    .eq('workspace_id', ctx.workspace.id)
    .maybeSingle();
  if (!ch) return Response.json({ error: 'That channel was removed from this workspace.' }, { status: 409 });
  if ((ch as { status: string }).status !== 'connected') {
    return Response.json({ error: 'That channel is disconnected. Reconnect it in Connect.' }, { status: 409 });
  }

  if (draft.target_kind === 'message') {
    const { data: plan } = await admin.rpc('workspace_plan', { p_workspace_id: ctx.workspace.id });
    if (!plan || plan === 'free') {
      return Response.json({ error: 'Direct messages are available on paid plans.' }, { status: 402 });
    }
    if (!draft.conversation_id) return Response.json({ error: 'The conversation is gone.' }, { status: 409 });
  }

  // Claim first (only one click wins), then queue. The job's completion
  // trigger moves a 'sending' draft to sent or failed.
  const { data: claimed } = await admin
    .from('ai_reply_drafts')
    .update({ status: 'sending', draft_text: text, auto: false, reason: null, ...decided })
    .eq('id', id)
    .in('status', [...OPEN])
    .select('id')
    .maybeSingle();
  if (!claimed) return Response.json({ error: 'Someone else already handled this draft.' }, { status: 409 });

  const payload =
    draft.target_kind === 'comment'
      ? { channel_id: draft.channel_id, comment_id: draft.target_id, text, ai_draft_id: id }
      : { channel_id: draft.channel_id, conversation_id: draft.conversation_id, text, ai_draft_id: id };
  const { data: job, error: jobErr } = await admin
    .from('job_queue')
    .insert({
      kind: draft.target_kind === 'comment' ? 'reply_comment' : 'send_message',
      payload,
      run_at: new Date().toISOString(),
      idempotency_key: `ai_send:${id}:${Date.now()}`,
    })
    .select('id')
    .single();

  if (jobErr || !job) {
    await admin
      .from('ai_reply_drafts')
      .update({ status: 'pending', reason: 'Could not queue the reply. Try again.' })
      .eq('id', id);
    return Response.json({ error: 'Could not queue the reply. Try again.' }, { status: 500 });
  }

  const { data: updated } = await admin
    .from('ai_reply_drafts')
    .update({ job_id: (job as { id: number }).id })
    .eq('id', id)
    .select(AI_DRAFT_COLUMNS)
    .single();
  return Response.json({ draft: updated });
}
