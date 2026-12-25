import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { channelLimit } from '@/lib/chatAccess';
import { AI_DRAFT_COLUMNS, draftIsOpen, type AiReplyDraft } from '@/lib/aiReplies';

const OPEN = ['pending', 'needs_human', 'failed'] as const;

/**
 * Drafts for the copilot panel: open ones first, then the latest sent. Open
 * drafts whose comment or DM was already answered elsewhere are dismissed
 * on the way, so nobody is asked to answer twice. Only drafts on channels
 * this person has in Team (p339).
 */
export async function listDrafts(workspaceId: string, userId: string): Promise<AiReplyDraft[]> {
  const admin = supabaseAdmin();
  const limit = await channelLimit(admin, workspaceId, userId);
  const scoped = () => {
    const q = admin.from('ai_reply_drafts').select(AI_DRAFT_COLUMNS).eq('workspace_id', workspaceId);
    return limit ? q.in('channel_id', limit) : q;
  };
  const [openRes, sentRes] = await Promise.all([
    scoped()
      .in('status', [...OPEN, 'sending', 'generating'])
      .order('created_at', { ascending: false })
      .limit(100),
    scoped()
      .eq('status', 'sent')
      .order('sent_at', { ascending: false })
      .limit(15),
  ]);
  let open = (openRes.data ?? []) as unknown as AiReplyDraft[];
  const answered = await alreadyAnswered(open.filter((d) => draftIsOpen(d.status)));
  if (answered.size) {
    await admin
      .from('ai_reply_drafts')
      .update({ status: 'dismissed', reason: 'Answered somewhere else.' })
      .in('id', [...answered])
      .in('status', [...OPEN]);
    open = open.filter((d) => !answered.has(d.id));
  }
  return [...open, ...((sentRes.data ?? []) as unknown as AiReplyDraft[])];
}

/** Open drafts whose comment was replied to / DM got a newer outbound message. */
async function alreadyAnswered(drafts: AiReplyDraft[]): Promise<Set<string>> {
  const done = new Set<string>();
  if (!drafts.length) return done;
  const admin = supabaseAdmin();

  const comments = drafts.filter((d) => d.target_kind === 'comment');
  if (comments.length) {
    const { data } = await admin
      .from('comments')
      .select('id,status')
      .in('id', comments.map((d) => d.target_id));
    const status = new Map((data ?? []).map((r: { id: string; status: string }) => [r.id, r.status]));
    for (const d of comments) {
      const s = status.get(d.target_id);
      // Gone, or a teammate already replied / hid / archived it.
      if (s === undefined || s !== 'new') done.add(d.id);
    }
  }

  const messages = drafts.filter((d) => d.target_kind === 'message' && d.conversation_id);
  if (messages.length) {
    const { data } = await admin
      .from('messages')
      .select('conversation_id,sent_at')
      .in('conversation_id', [...new Set(messages.map((d) => d.conversation_id as string))])
      .eq('direction', 'out')
      .order('sent_at', { ascending: false })
      .limit(500);
    const lastOut = new Map<string, string>();
    for (const r of (data ?? []) as { conversation_id: string; sent_at: string }[]) {
      if (!lastOut.has(r.conversation_id)) lastOut.set(r.conversation_id, r.sent_at);
    }
    for (const d of messages) {
      const out = lastOut.get(d.conversation_id as string);
      if (out && Date.parse(out) > Date.parse(d.created_at)) done.add(d.id);
    }
  }
  return done;
}
