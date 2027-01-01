import { createClient as createSupabase } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { saveName } from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const no = (status: number, text: string) => new Response(text, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * A file a customer sent on WhatsApp (p364): ?message=<id>&file=<media id>,
 * and &save=1 to download it instead of showing it. The phone app asks with its
 * session token (Authorization: Bearer) and gets { url } back.
 * ?number=<channel>&template=<id> shows the photo on top of a template (p375).
 * The message is read as the signed-in person, so the database decides whether
 * they may see that chat; only then is the private file's short link made.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const id = q.get('message') ?? '';
  const media = q.get('file') ?? '';
  const template = q.get('template') ?? '';
  const number = q.get('number') ?? '';
  if (template ? !UUID.test(template) || !UUID.test(number) : !UUID.test(id) || !media) return no(400, 'Bad link.');
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const sb = token
    ? createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : await createClient();
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return no(401, 'Sign in first.');
  if (template) {
    const { data: all } = await sb.rpc('whatsapp_templates_get', { p_channel: number });
    const top = ((all as { templates?: { id: string; file?: { path?: string } | null }[] } | null)?.templates ?? []).find((t) => t.id === template)?.file?.path;
    return top ? give(user.id, { path: top }, !!token) : no(404, 'This file is gone.');
  }
  const { data } = await sb.from('messages').select('attachments,sent_at').eq('id', id).maybeSingle();
  const files = Array.isArray(data?.attachments) ? (data.attachments as { type?: string; media_id?: string; path?: string; name?: string }[]) : [];
  const f = files.find((a) => a?.media_id === media && a.path);
  if (!f?.path) return no(404, 'This file is gone.');
  return give(user.id, { path: f.path, ...(f.type === 'document' || q.get('save') === '1' ? { filename: saveName(f, String(data?.sent_at ?? '')) } : {}) }, !!token);
}

/** A short link to a private file, after the caller checked who asks. */
async function give(userId: string, item: { path: string; filename?: string }, asJson: boolean) {
  const { data: signed, error } = await supabaseAdmin().functions.invoke('media', {
    body: {
      action: 'sign',
      userId,
      expiresIn: 300,
      items: [{ bucket: 'chat-files', ...item }],
    },
  });
  const url = (signed as { urls?: string[] } | null)?.urls?.[0];
  if (error || !url) return no(502, 'Could not open the file. Try again.');
  if (asJson) return Response.json({ url }, { headers: { 'Cache-Control': 'no-store' } });
  return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'private, max-age=240', 'Referrer-Policy': 'no-referrer' } });
}
