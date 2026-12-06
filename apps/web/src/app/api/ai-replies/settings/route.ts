import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireAutomationAdmin } from '@/lib/automations';
import { AI_SETTINGS_COLUMNS, validateAiSettingsPatch } from '@/lib/aiReplies';

export const dynamic = 'force-dynamic';

/**
 * Inbox copilot switches (p203): on/off, comments and/or DMs, Draft or Auto
 * mode, team instructions and the daily limit for automatic replies. Owners
 * and admins only. The worker re-reads these before every automatic send, so
 * turning the copilot off also stops replies already waiting to go out.
 */
export async function PATCH(req: Request) {
  const caller = await requireAutomationAdmin();
  if ('error' in caller) return caller.error;
  const { ctx } = caller;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Body must be JSON.' }, { status: 400 });
  }
  if (!body || typeof body !== 'object') {
    return Response.json({ error: 'Body must be a JSON object.' }, { status: 400 });
  }

  const checked = validateAiSettingsPatch(body);
  if ('error' in checked) return Response.json({ error: checked.error }, { status: 400 });

  const { data, error } = await supabaseAdmin()
    .from('ai_reply_settings')
    .upsert(
      { workspace_id: ctx.workspace.id, ...checked.patch, updated_by: ctx.user.id },
      { onConflict: 'workspace_id' },
    )
    .select(AI_SETTINGS_COLUMNS)
    .single();

  if (error || !data) {
    return Response.json({ error: 'Could not save the AI reply settings.' }, { status: 500 });
  }
  return Response.json({ settings: data });
}
