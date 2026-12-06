import { NextResponse } from 'next/server';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { renderProject, watermarkRequired, withPlanWatermark } from '@/lib/studio/serverRender';
import type { StudioProject } from '@/lib/studio/model';

export const runtime = 'nodejs';
export const maxDuration = 120;

/** Uploaded photos travel inside the design as data URLs. */
const MAX_BODY = 12 * 1024 * 1024;
/** Server renders per workspace per minute (each one is a headless browser). */
const PER_MINUTE = 30;

/** Does this workspace export through the server? (Studio asks once.) */
export async function GET() {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  return NextResponse.json({ server: await watermarkRequired(ctx.workspace.id) }, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Studio download for plans that require the watermark (Free).
 *
 * The browser sends the design (one card), not pixels. The server forces the
 * watermark from the plan, draws the card with the same /render/design page
 * apps/renderer uses, and returns the PNG. The un-watermarked image is never
 * produced, so there is nothing to intercept or edit on the way out: hiding
 * the mark in the page or flipping the card's Watermark switch changes
 * nothing in the download.
 */
export async function POST(req: Request) {
  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });

  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BODY) return NextResponse.json({ error: 'This design is too large to export. Use smaller photos.' }, { status: 413 });

  let body: { project?: StudioProject; page?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }
  const project = body.project;
  const pages = Array.isArray(project?.pages) ? project.pages : [];
  const index = Number(body.page ?? 0);
  if (!project || !pages.length || !Number.isInteger(index) || index < 0 || index >= pages.length) {
    return NextResponse.json({ error: 'Nothing to export.' }, { status: 400 });
  }

  const admin = supabaseAdmin();
  const workspaceId = ctx.workspace.id;

  const since = new Date(Date.now() - 60_000).toISOString();
  const { count } = await admin
    .from('design_renders')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .gte('created_at', since);
  if ((count ?? 0) >= PER_MINUTE) {
    return NextResponse.json({ error: 'Too many exports at once. Wait a minute and try again.' }, { status: 429 });
  }

  const one: StudioProject = {
    id: String(project.id ?? 'export'),
    name: String(project.name ?? 'design').slice(0, 120),
    sizeId: project.sizeId,
    font: project.font,
    createdAt: Number(project.createdAt) || Date.now(),
    pages: [pages[index]],
  };
  const stamped = await withPlanWatermark(admin, workspaceId, one);
  const r = await renderProject(admin, workspaceId, stamped, { scale: 2 });
  if (!r.ok) return NextResponse.json({ error: r.message }, { status: 502 });

  const img = await fetch(r.urls[0], { signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!img || !img.ok) return NextResponse.json({ error: 'Could not read the rendered card. Try again.' }, { status: 502 });
  return new NextResponse(new Uint8Array(await img.arrayBuffer()), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
  });
}
