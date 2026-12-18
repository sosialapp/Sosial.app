import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { meterPaygCall } from '@/lib/apiPaygMeter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  const { id } = await params;
  return meterPaygCall(req, ctx, 'read', async () => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found.', code: 'not_found' }, { status: 404 });
    const { data, error } = await supabaseAdmin()
      .from('api_connect_sessions')
      .select('id, profile_id, provider, status, channel_id, error, brand_name, logo_url, redirect_url, expires_at, consumed_at, created_at, pending_pages_secret_id')
      .eq('id', id)
      .eq('workspace_id', ctx.workspaceId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: 'Could not load connect session.' }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'Not found.', code: 'not_found' }, { status: 404 });
    const s = data as Record<string, unknown>;
    return NextResponse.json({
      id: s.id,
      provider: s.provider,
      profileId: s.profile_id,
      status: s.status,
      awaitingPage: Boolean(s.pending_pages_secret_id),
      channelId: s.channel_id,
      error: s.error,
      brandName: s.brand_name,
      logoUrl: s.logo_url,
      redirectUrl: s.redirect_url,
      expiresAt: s.expires_at,
      consumedAt: s.consumed_at,
      createdAt: s.created_at,
    });
  });
}
