import { rest, readSecret } from './db';

interface AppRow {
  client_id: string;
  client_secret_secret_id: string | null;
}

/**
 * Resolve a BYO developer OAuth app for a PAYG channel. Returns null when the
 * channel uses Sosial's shared app (oauth_app_id is null).
 */
export async function byoOAuthApp(
  appId: string | null | undefined,
): Promise<{ id: string; secret: string } | null> {
  if (!appId) return null;
  const rows = await rest<AppRow[]>(
    `/rest/v1/api_oauth_apps?id=eq.${encodeURIComponent(appId)}&select=client_id,client_secret_secret_id&limit=1`,
  ).catch(() => null);
  const app = rows?.[0];
  const secret = app?.client_secret_secret_id ? await readSecret(app.client_secret_secret_id) : null;
  if (!app?.client_id || !secret) {
    throw new Error('This channel uses a custom OAuth app whose credentials are missing. Reconnect it in Connect.');
  }
  return { id: app.client_id, secret };
}
