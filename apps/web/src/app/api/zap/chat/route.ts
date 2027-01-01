import { supabaseAdmin } from '@/lib/supabase/admin';
import { cardActions, chatTurn, zapChatCaller, type ZapChatCaller } from '@/lib/zap/chatServer';
import type { ChatEvent, ChatMessageRow } from '@/lib/zap/chat';

export const dynamic = 'force-dynamic';
export const maxDuration = 180;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MSG_COLUMNS = 'id,chat_id,role,text,cards,created_at';

/**
 * The Zap chat (Phase 7, p306). Web: cookies. Phone: Authorization: Bearer
 * <session token> and workspace_id.
 *   GET ?workspace_id=            your chats, newest first
 *   GET ?chat_id=&workspace_id=   its messages and the cards' Zap actions
 *   POST { chat_id?, text, workspace_id? } → { chat_id, user, zap, actions }
 *        with stream: true, one JSON object a line as Zap works (ChatEvent)
 *   DELETE ?chat_id=              delete one of your chats
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const caller = await zapChatCaller(req, url.searchParams.get('workspace_id'));
  if ('error' in caller) return caller.error;
  const chatId = url.searchParams.get('chat_id');
  if (chatId) {
    if (!UUID.test(chatId)) return Response.json({ error: 'Which chat?' }, { status: 400 });
    // RLS: only your own chats come back.
    const { data: chat } = await caller.sb.from('zap_chats').select('id,title,updated_at').eq('id', chatId).eq('workspace_id', caller.ws).maybeSingle();
    if (!chat) return Response.json({ error: 'Chat not found.' }, { status: 404 });
    const { data } = await caller.sb.from('zap_chat_messages').select(MSG_COLUMNS).eq('chat_id', chatId).order('created_at').limit(300);
    const messages = (data ?? []) as ChatMessageRow[];
    return Response.json({ chat, messages, actions: await cardActions(caller.sb, caller.ws, messages) });
  }
  const { data } = await caller.sb.from('zap_chats').select('id,title,updated_at').eq('workspace_id', caller.ws).eq('user_id', caller.userId)
    .order('updated_at', { ascending: false }).limit(50);
  return Response.json({ chats: data ?? [] });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { chat_id?: unknown; text?: unknown; workspace_id?: unknown; stream?: unknown } | null;
  if (!body) return Response.json({ error: 'Body must be JSON.' }, { status: 400 });
  const caller = await zapChatCaller(req, typeof body.workspace_id === 'string' ? body.workspace_id : null);
  if ('error' in caller) return caller.error;
  const chatId = typeof body.chat_id === 'string' ? body.chat_id : null;
  const text = typeof body.text === 'string' ? body.text : '';
  if (body.stream === true) return streamTurn(caller, chatId, text);
  const r = await chatTurn(caller, chatId, text);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
  return Response.json({ chat_id: r.chatId, user: r.user, zap: r.zap, actions: await cardActions(caller.sb, caller.ws, [r.zap]) });
}

/** The same turn, told step by step. Someone who closes the page still finds the answer in Past chats. */
function streamTurn(caller: ZapChatCaller, chatId: string | null, text: string): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(out) {
      const tell = (e: ChatEvent) => {
        try {
          out.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
        } catch {
          /* nobody is listening any more */
        }
      };
      try {
        const r = await chatTurn(caller, chatId, text, tell);
        if (!r.ok) tell({ t: 'error', error: r.error });
        else tell({ t: 'done', chat_id: r.chatId, user: r.user, zap: r.zap, actions: await cardActions(caller.sb, caller.ws, [r.zap]) });
      } catch {
        tell({ t: 'error', error: 'Zap could not answer. Try again.' });
      }
      try {
        out.close();
      } catch {
        /* already closed */
      }
    },
  });
  // no-transform and X-Accel-Buffering: nothing in between may hold lines back.
  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' },
  });
}

export async function DELETE(req: Request) {
  const url = new URL(req.url);
  const caller = await zapChatCaller(req, url.searchParams.get('workspace_id'));
  if ('error' in caller) return caller.error;
  const chatId = url.searchParams.get('chat_id') ?? '';
  if (!UUID.test(chatId)) return Response.json({ error: 'Which chat?' }, { status: 400 });
  const { error } = await supabaseAdmin().from('zap_chats').delete().eq('id', chatId).eq('workspace_id', caller.ws).eq('user_id', caller.userId);
  if (error) return Response.json({ error: 'Could not delete the chat.' }, { status: 500 });
  return Response.json({ ok: true });
}
