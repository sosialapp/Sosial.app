import { NextResponse } from 'next/server';
import { createClient, getWorkspaceContext } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/** Substack connect passthrough: the public profile name, no login (p349). */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { handle?: unknown };
  const handle = typeof body.handle === 'string' ? body.handle.trim() : '';
  if (!handle) return NextResponse.json({ error: 'Type your Substack name, like @yourname.' }, { status: 400 });

  const ctx = await getWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (ctx.workspace.role !== 'owner' && ctx.workspace.role !== 'admin') {
    return NextResponse.json({ error: 'Only workspace owners and admins can connect channels.' }, { status: 403 });
  }

  const sb = await createClient();
  const { data, error } = await sb.functions.invoke('connect-substack', {
    body: { workspace_id: ctx.workspace.id, handle },
  });
  const out = (data ?? {}) as { ok?: boolean; error?: string; title?: string };
  if (error || !out.ok) {
    const context = (error as { context?: unknown } | null)?.context;
    const parsed = context instanceof Response
      ? ((await context.json().catch(() => null)) as { error?: string } | null)
      : null;
    const msg = out.error ?? parsed?.error ?? 'Could not connect Substack.';
    console.warn('substack connect failed:', msg);
    return NextResponse.json({ error: msg }, { status: 502 });
  }
  return NextResponse.json(out);
}
