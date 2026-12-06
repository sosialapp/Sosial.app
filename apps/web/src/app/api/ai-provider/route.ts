import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  AI_PROVIDERS, byoAiEnabled, cleanBaseUrl, customBaseUrlAllowed, keyHint, providerInfo, testAiProvider,
  type AiProviderId,
} from '@/lib/ai/providers';

export const dynamic = 'force-dynamic';

/**
 * Bring your own AI key (p202), Team settings. Owner/admin only, and only on
 * a server with AI_BYO_ENABLED=1 (self-hosted); 404 everywhere else.
 *
 *   GET     the workspace's provider (never the key, only "…a1B2")
 *   PUT     { provider, model, apiKey?, baseUrl? } test, then save
 *           (leave apiKey out to keep the saved key, e.g. to change model)
 *   DELETE  remove it; AI goes back to Sosial's key and credits
 *
 * The key is tested before anything is saved, stored in Supabase Vault, and
 * only ever decrypted by the edge functions (ai_provider_for_workspace).
 */

interface Row {
  provider: AiProviderId;
  model: string;
  base_url: string | null;
  key_secret_id: string | null;
  key_hint: string | null;
  enabled: boolean;
  updated_at: string;
}

function forbidden(): Response {
  return Response.json({ error: 'Only workspace owners and admins can change the AI key.' }, { status: 403 });
}

async function manager() {
  // Self-hosted only: hosted Sosial never accepts or stores provider keys.
  if (!byoAiEnabled()) {
    return { error: Response.json({ error: 'Own AI keys are not available on this server.' }, { status: 404 }) } as const;
  }
  const ctx = await getWorkspaceContext();
  if (!ctx) return { error: Response.json({ error: 'Sign in first.' }, { status: 401 }) } as const;
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') return { error: forbidden() } as const;
  return { ctx } as const;
}

async function currentRow(workspaceId: string): Promise<Row | null> {
  const { data } = await supabaseAdmin()
    .from('workspace_ai_providers')
    .select('provider, model, base_url, key_secret_id, key_hint, enabled, updated_at')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  return (data as Row | null) ?? null;
}

function publicView(row: Row | null) {
  return row
    ? {
        provider: row.provider,
        model: row.model,
        baseUrl: row.base_url,
        keyHint: row.key_hint,
        enabled: row.enabled,
        updatedAt: row.updated_at,
      }
    : null;
}

function providerList() {
  const custom = customBaseUrlAllowed();
  return AI_PROVIDERS.filter((p) => custom || p.id !== 'compatible');
}

export async function GET() {
  const m = await manager();
  if ('error' in m) return m.error;
  const row = await currentRow(m.ctx.workspace.id);
  return Response.json({ current: publicView(row), providers: providerList() });
}

export async function PUT(req: Request) {
  const m = await manager();
  if ('error' in m) return m.error;
  const { ctx } = m;

  let b: { provider?: unknown; model?: unknown; apiKey?: unknown; baseUrl?: unknown };
  try {
    b = (await req.json()) as typeof b;
  } catch {
    return Response.json({ error: 'Body must be JSON.' }, { status: 400 });
  }

  const info = providerInfo(String(b.provider ?? ''));
  if (!info || !providerList().some((p) => p.id === info.id)) {
    return Response.json({ error: 'Pick a provider.' }, { status: 400 });
  }
  const model = String(b.model ?? '').trim() || info.defaultModel;
  if (model.length > 120 || /\s/.test(model)) {
    return Response.json({ error: 'That model name looks wrong.' }, { status: 400 });
  }
  let baseUrl: string | null = null;
  if (info.needsBaseUrl) {
    baseUrl = cleanBaseUrl(b.baseUrl);
    if (!baseUrl) return Response.json({ error: 'Enter a base URL that starts with http:// or https://.' }, { status: 400 });
  }
  const typedKey = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
  if (typedKey.length > 400) return Response.json({ error: 'That key is too long.' }, { status: 400 });

  const admin = supabaseAdmin();
  const row = await currentRow(ctx.workspace.id);

  // No key typed: reuse the saved one, but only for the same provider.
  let apiKey = typedKey;
  if (!apiKey && row?.key_secret_id && row.provider === info.id) {
    const { data } = await admin.rpc('vault_read_secret', { secret_id: row.key_secret_id });
    apiKey = typeof data === 'string' ? data : '';
  }
  if (!apiKey && !info.needsBaseUrl) {
    return Response.json({ error: `Paste your ${info.label} API key.` }, { status: 400 });
  }

  const problem = await testAiProvider({ provider: info.id, model, apiKey, baseUrl: baseUrl ?? undefined });
  if (problem) return Response.json({ error: problem }, { status: 400 });

  // Store the key in Vault: update the existing secret, or create one.
  let secretId: string | null = row?.key_secret_id ?? null;
  if (apiKey) {
    if (secretId) {
      const { error } = await admin.rpc('vault_update_secret', { secret_id: secretId, secret: apiKey });
      if (error) return Response.json({ error: 'Could not save the key.' }, { status: 500 });
    } else {
      const { data, error } = await admin.rpc('vault_create_secret', {
        secret: apiKey,
        secret_name: `ai_key_${ctx.workspace.id}_${Date.now()}`,
        secret_description: `AI provider key for workspace ${ctx.workspace.id}`,
      });
      if (error || typeof data !== 'string') return Response.json({ error: 'Could not save the key.' }, { status: 500 });
      secretId = data;
    }
  } else if (secretId) {
    // A keyless local server replacing a keyed provider: drop the old key.
    await admin.rpc('vault_delete_secret', { secret_id: secretId });
    secretId = null;
  }

  const now = new Date().toISOString();
  const { error } = await admin.from('workspace_ai_providers').upsert(
    {
      workspace_id: ctx.workspace.id,
      provider: info.id,
      model,
      base_url: baseUrl,
      key_secret_id: secretId,
      key_hint: apiKey ? keyHint(apiKey) : null,
      enabled: true,
      last_checked_at: now,
      last_error: null,
      updated_by: ctx.user.id,
      updated_at: now,
    },
    { onConflict: 'workspace_id' },
  );
  if (error) return Response.json({ error: 'Could not save the AI settings.' }, { status: 500 });

  return Response.json({ current: publicView(await currentRow(ctx.workspace.id)) });
}

export async function DELETE() {
  const m = await manager();
  if ('error' in m) return m.error;
  // The delete trigger removes the Vault secret too.
  const { error } = await supabaseAdmin()
    .from('workspace_ai_providers')
    .delete()
    .eq('workspace_id', m.ctx.workspace.id);
  if (error) return Response.json({ error: 'Could not remove the AI key.' }, { status: 500 });
  return Response.json({ current: null });
}
