import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { meterPaygCall } from '@/lib/apiPaygMeter';
import { isOAuthProvider } from '@/lib/oauth';
import { publicOrigin } from '@/lib/site';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SUPPORTED = new Set(['instagram', 'facebook', 'threads', 'tiktok', 'x', 'youtube', 'linkedin', 'pinterest']);

/**
 * POST /api/v1/connect/sessions
 * Creates a white-label connect session for one external profile.
 */
export async function POST(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;

  return meterPaygCall(req, ctx, 'profile_write', async () => {
    let b: Record<string, unknown>;
    try {
      b = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
    }
    const provider = typeof b.provider === 'string' ? b.provider : '';
    if (!isOAuthProvider(provider) || !SUPPORTED.has(provider)) {
      return NextResponse.json(
        { error: 'Unsupported provider. Use instagram, facebook, threads, tiktok, x, youtube, linkedin or pinterest.', code: 'validation_failed' },
        { status: 422 },
      );
    }
    const externalRef = typeof b.profileId === 'string'
      ? b.profileId.trim()
      : typeof b.profile_id === 'string'
        ? b.profile_id.trim()
        : '';
    if (!externalRef || externalRef.length > 200) {
      return NextResponse.json({ error: '`profileId` is required (1-200 characters).', code: 'validation_failed' }, { status: 422 });
    }
    const name = typeof b.name === 'string' ? b.name.trim().slice(0, 120) : null;
    const brandName = typeof b.brandName === 'string' ? b.brandName.trim().slice(0, 80) : null;
    const rawLogo = typeof b.logoUrl === 'string' ? b.logoUrl.trim() : '';
    const logoUrl = rawLogo && /^https:\/\//i.test(rawLogo) ? rawLogo.slice(0, 1000) : null;
    const rawRedirect = typeof b.redirectUrl === 'string' ? b.redirectUrl.trim() : '';
    let redirectUrl: string | null = null;
    if (rawRedirect) {
      try {
        const u = new URL(rawRedirect);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('bad');
        redirectUrl = u.toString().slice(0, 2000);
      } catch {
        return NextResponse.json({ error: '`redirectUrl` must be a valid URL.', code: 'validation_failed' }, { status: 422 });
      }
    }

    const admin = supabaseAdmin();
    // PAYG connect is white-label with the customer's own developer app. Plan
    // keys keep using the Sosial app.
    let oauthAppId: string | null = null;
    if (ctx.billingMode === 'payg') {
      const { data: app, error: appErr } = await admin
        .from('api_oauth_apps')
        .select('id')
        .eq('workspace_id', ctx.workspaceId)
        .eq('provider', provider)
        .maybeSingle();
      if (appErr) return NextResponse.json({ error: 'Could not check the OAuth app configuration.' }, { status: 500 });
      if (!app) {
        return NextResponse.json(
          {
            error: `Add your own ${provider} OAuth app in Community -> PAYG before creating a connect session.`,
            code: 'oauth_app_not_configured',
          },
          { status: 422 },
        );
      }
      oauthAppId = String((app as { id: string }).id);
    }

    const { data: profile, error: pErr } = await admin
      .from('api_profiles')
      .upsert({ workspace_id: ctx.workspaceId, external_ref: externalRef, name }, { onConflict: 'workspace_id,external_ref' })
      .select('id')
      .single();
    if (pErr || !profile) return NextResponse.json({ error: 'Could not create the profile.' }, { status: 500 });

    const state = randomBytes(24).toString('base64url');
    const { data: session, error: sErr } = await admin
      .from('api_connect_sessions')
      .insert({
        workspace_id: ctx.workspaceId,
        profile_id: (profile as { id: string }).id,
        api_key_id: ctx.keyId,
        provider,
        oauth_app_id: oauthAppId,
        state,
        brand_name: brandName,
        logo_url: logoUrl,
        redirect_url: redirectUrl,
      })
      .select('id, expires_at')
      .single();
    if (sErr || !session) return NextResponse.json({ error: 'Could not create the connect session.' }, { status: 500 });
    const row = session as { id: string; expires_at: string };
    return NextResponse.json(
      {
        id: row.id,
        provider,
        profileId: (profile as { id: string }).id,
        externalRef,
        status: 'pending',
        connectUrl: `${publicOrigin(req)}/connect/${row.id}`,
        expiresAt: row.expires_at,
        customOAuth: Boolean(oauthAppId),
      },
      { status: 201 },
    );
  });
}
