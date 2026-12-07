/**
 * X inbox switch (NEXT_PUBLIC_X_INBOX=1): show X DMs, replies and mentions in
 * the Community inbox, allow replies and DM sends to X, and ask X for the
 * dm.read / dm.write scopes when connecting.
 *
 * Off by default, and off on the hosted service: X bills every post and DM the API
 * returns, so the hosted service keeps X to publishing and analytics.
 * Self-hosted installs turn it on (selfhost/.env.example, X_INBOX=1) and pay
 * X themselves. NEXT_PUBLIC_ because client components read it too; it is
 * inlined at build time (a build arg in the Dockerfile).
 *
 * The worker, the edge functions and the database read the same switch
 * (apps/worker/src/xInbox.ts, public.x_inbox_enabled()).
 */
export const X_INBOX = /^(1|true|yes)$/i.test(process.env.NEXT_PUBLIC_X_INBOX ?? '');
