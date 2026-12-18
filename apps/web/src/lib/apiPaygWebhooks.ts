import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readOAuthAppSecret } from './apiOAuthApps';

export interface PaygWebhookState {
  callbackUrl: string;
  verifyToken: string;
  status: string;
  error: string | null;
  checkedAt: string | null;
}

export interface PaygOAuthAppWebhookRow {
  id: string;
  provider: string;
  client_id: string;
  client_secret_secret_id: string | null;
  webhook_verify_token: string | null;
  webhook_status: string | null;
  webhook_error: string | null;
  webhook_checked_at: string | null;
}

export function newWebhookVerifyToken(): string {
  return randomBytes(24).toString('hex');
}

/** Public function base for Meta's webhook callbacks. */
export function functionsBaseUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  return raw ? `${raw}/functions/v1` : '';
}

export function webhookCallbackUrl(appId: string): string {
  const base = functionsBaseUrl();
  return base ? `${base}/meta-webhook?app=${encodeURIComponent(appId)}` : '';
}

export function webhookStateFor(row: {
  id: string;
  webhook_verify_token: string | null;
  webhook_status: string | null;
  webhook_error: string | null;
  webhook_checked_at: string | null;
}): PaygWebhookState {
  return {
    callbackUrl: webhookCallbackUrl(row.id),
    verifyToken: row.webhook_verify_token ?? '',
    status: row.webhook_status ?? 'pending',
    error: row.webhook_error,
    checkedAt: row.webhook_checked_at,
  };
}

/**
 * Ask Meta to configure the app-level webhook subscription for a BYO
 * Instagram or Threads app. Some Meta API setups only allow this in the App
 * Dashboard; when the API refuses, the row records a manual setup state and
 * the PAYG page shows the exact callback URL and verify token to paste there.
 */
export async function configurePaygMetaWebhook(
  admin: SupabaseClient,
  app: PaygOAuthAppWebhookRow,
  verifyToken: string,
  secretOverride?: string | null,
): Promise<{ status: string; error: string | null; checkedAt: string }> {
  const checkedAt = new Date().toISOString();
  if (app.provider !== 'instagram' && app.provider !== 'threads' && app.provider !== 'facebook') {
    return { status: 'configured', error: null, checkedAt };
  }
  const callbackUrl = webhookCallbackUrl(app.id);
  const secret = secretOverride || (await readOAuthAppSecret(admin, app.client_secret_secret_id));
  if (!callbackUrl || !secret) {
    return {
      status: 'manual',
      error: !callbackUrl
        ? 'NEXT_PUBLIC_SUPABASE_URL is missing on the web server, add the callback URL manually in the Meta App Dashboard.'
        : 'Client secret is missing. Save the app credentials again.',
      checkedAt,
    };
  }

  const object = app.provider === 'instagram' ? 'instagram' : app.provider === 'facebook' ? 'page' : 'threads';
  const fields =
    app.provider === 'instagram'
      ? 'comments,messages'
      : app.provider === 'facebook'
        ? 'feed,messages,messaging_postbacks'
        : 'replies,mentions';
  const endpoints = [
    `https://graph.facebook.com/v21.0/${encodeURIComponent(app.client_id)}/subscriptions`,
    ...(app.provider === 'instagram'
      ? [`https://graph.instagram.com/v21.0/${encodeURIComponent(app.client_id)}/subscriptions`]
      : app.provider === 'threads'
        ? [`https://graph.threads.net/v1.0/${encodeURIComponent(app.client_id)}/subscriptions`]
        : []),
  ];
  const appToken = `${app.client_id}|${secret}`;
  let lastError = 'Meta did not accept the webhook subscription.';

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          object,
          callback_url: callbackUrl,
          fields,
          verify_token: verifyToken,
          access_token: appToken,
        }),
      });
      const json = (await res.json().catch(() => null)) as
        | { success?: boolean; error?: { message?: string } }
        | null;
      if (res.ok && json?.success !== false && !json?.error) {
        return { status: 'configured', error: null, checkedAt };
      }
      const msg = json?.error?.message || `HTTP ${res.status}`;
      lastError = String(msg).slice(0, 300);
      // A rejected token cannot succeed on the sibling host either.
      if (/access token|oauth/i.test(lastError)) break;
    } catch (e) {
      lastError = (e instanceof Error ? e.message : 'Could not reach Meta.').slice(0, 300);
    }
  }

  return { status: 'manual', error: lastError, checkedAt };
}
