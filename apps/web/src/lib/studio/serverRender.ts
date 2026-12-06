import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getEntitlement } from '@/lib/billing/entitlement';
import { PLANS } from '@/lib/billing/plans';
import type { StudioProject } from './model';

/**
 * Server-side Studio renders (design_renders → apps/renderer headless browser →
 * /render/design). Used by Studio downloads on watermark-required plans and by
 * the MCP render_design / post_design tools.
 *
 * The watermark is decided HERE from the plan, never from the design: the
 * Studio's per-card Watermark switch and a saved showWatermark:false are both
 * overridden on plans that require the mark. Paid plans keep their choice.
 */

export async function watermarkRequired(workspaceId: string): Promise<boolean> {
  const ent = await getEntitlement(workspaceId);
  return PLANS[ent.plan]?.limits.watermarkRequired ?? true;
}

export async function withPlanWatermark(
  admin: SupabaseClient,
  workspaceId: string,
  project: StudioProject,
): Promise<StudioProject> {
  const [required, ws] = await Promise.all([
    watermarkRequired(workspaceId),
    admin.from('workspaces').select('show_watermark').eq('id', workspaceId).maybeSingle(),
  ]);
  if (required) return { ...project, pages: project.pages.map((p) => ({ ...p, showWatermark: true })) };
  // Paid: the workspace switch (Billing) turns the mark off everywhere; with
  // it on, each card's own switch decides.
  if ((ws.data as { show_watermark?: boolean } | null)?.show_watermark === false) {
    return { ...project, pages: project.pages.map((p) => ({ ...p, showWatermark: false })) };
  }
  return project;
}

export type RenderResult = { ok: true; urls: string[] } | { ok: false; code: 'internal_error'; message: string };

/**
 * Queue a render and wait for it. `scale` 2 matches the Studio's own 2x PNG
 * download (2160 px wide for a 1080 design). The caller has already applied
 * withPlanWatermark.
 */
export async function renderProject(
  admin: SupabaseClient,
  workspaceId: string,
  project: StudioProject,
  opts: { scale?: 1 | 2; timeoutMs?: number } = {},
): Promise<RenderResult> {
  const pages = project.pages.slice(0, 10);
  const { data: job, error } = await admin
    .from('design_renders')
    .insert({ workspace_id: workspaceId, project: { ...project, pages, _scale: opts.scale ?? 1 } })
    .select('id')
    .single();
  if (error || !job) return { ok: false, code: 'internal_error', message: 'Could not start rendering the design.' };
  const id = (job as { id: string }).id;
  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  for (;;) {
    await new Promise((r) => setTimeout(r, 1200));
    const { data: st } = await admin.from('design_renders').select('status, image_urls, error').eq('id', id).maybeSingle();
    const s = st as { status: string; image_urls: string[] | null; error: string | null } | null;
    if (s?.status === 'done') {
      const urls = s.image_urls ?? [];
      return urls.length ? { ok: true, urls } : { ok: false, code: 'internal_error', message: 'Rendering produced no images.' };
    }
    if (s?.status === 'failed') return { ok: false, code: 'internal_error', message: `Rendering failed: ${s.error ?? 'unknown error'}` };
    if (Date.now() > deadline) return { ok: false, code: 'internal_error', message: 'Rendering is taking longer than usual. Try again in a minute.' };
  }
}
