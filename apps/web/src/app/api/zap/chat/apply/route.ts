import { supabaseAdmin } from '@/lib/supabase/admin';
import { zapChatCaller } from '@/lib/zap/chatServer';
import { readSetup, setupFromRow, setupToRow } from '@/lib/zap/settings';
import type { ChatCard } from '@/lib/zap/chat';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { message_id, index, workspace_id? }: apply a settings or pause card
 * Zap put in the chat. Only the person whose chat it is; once only.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { message_id?: unknown; index?: unknown; workspace_id?: unknown } | null;
  const caller = await zapChatCaller(req, typeof body?.workspace_id === 'string' ? body.workspace_id : null);
  if ('error' in caller) return caller.error;
  const messageId = typeof body?.message_id === 'string' && UUID.test(body.message_id) ? body.message_id : '';
  const index = Number(body?.index);
  if (!messageId || !Number.isInteger(index) || index < 0) return Response.json({ error: 'Which card?' }, { status: 400 });

  const admin = supabaseAdmin();
  const { data: msg } = await admin.from('zap_chat_messages').select('id,cards,zap_chats!inner(user_id,workspace_id)')
    .eq('id', messageId).eq('workspace_id', caller.ws).maybeSingle();
  const owner = (msg as unknown as { zap_chats?: { user_id?: string } } | null)?.zap_chats?.user_id;
  if (!msg || owner !== caller.userId) return Response.json({ error: 'Card not found.' }, { status: 404 });
  const cards = (Array.isArray(msg.cards) ? msg.cards : []) as ChatCard[];
  const card = cards[index];
  if (!card || (card.type !== 'setting' && card.type !== 'pause')) return Response.json({ error: 'This card has nothing to apply.' }, { status: 400 });
  if (card.applied) return Response.json({ error: 'Already applied.' }, { status: 409 });

  if (card.type === 'pause') {
    const { error } = await caller.sb.rpc('zap_set_paused', { p_workspace_id: caller.ws, p_paused: card.paused });
    if (error) return Response.json({ error: 'Could not change it. Try again.' }, { status: 500 });
  } else {
    const [{ data: row }, { data: chs }] = await Promise.all([
      admin.from('zap_settings').select('enabled,role,goals,guardrails,autonomy').eq('workspace_id', caller.ws).maybeSingle(),
      admin.from('connected_channels').select('id').eq('workspace_id', caller.ws),
    ]);
    const ids = new Set((chs ?? []).map((c) => String(c.id)));
    if (card.channel !== '*' && !ids.has(card.channel)) return Response.json({ error: 'That channel is not connected any more.' }, { status: 400 });
    const setup = setupFromRow(row);
    setup.autonomy[card.skill] = { ...setup.autonomy[card.skill], [card.channel]: card.level };
    const checked = readSetup(setup, ids);
    if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
    const { error } = await admin.from('zap_settings').upsert(
      { workspace_id: caller.ws, ...setupToRow(checked.value), updated_at: new Date().toISOString(), updated_by: caller.userId },
      { onConflict: 'workspace_id' },
    );
    if (error) return Response.json({ error: 'Could not save. Try again.' }, { status: 500 });
  }
  const next = cards.map((c, i) => (i === index ? { ...c, applied: true } : c));
  await admin.from('zap_chat_messages').update({ cards: next }).eq('id', messageId);
  return Response.json({ ok: true, cards: next });
}
