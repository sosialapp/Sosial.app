import { env } from './env';

/**
 * X inbox switch (X_INBOX=1): read and reply to X DMs, replies and mentions.
 *
 * Off by default, and off on the hosted service: X bills every post and DM the API
 * returns, so the hosted service keeps X to publishing and analytics.
 * Self-hosted installs turn it on (selfhost/.env.example sets X_INBOX=1) and
 * pay X themselves; DMs need an X API plan that includes messaging.
 *
 * The same switch lives in the web app (lib/xInbox.ts), the edge functions
 * and the database (public.x_inbox_enabled(), the scheduled sync sweeps).
 */
export function xInboxEnabled(): boolean {
  return /^(1|true|yes)$/i.test(env('X_INBOX'));
}
