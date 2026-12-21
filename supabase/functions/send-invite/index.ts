// send-invite · workspace invite delivery (owner/admin only)
//
// POST { workspace_id, email, role? ('admin'|'member'), all_channels?,
//        providers? (provider_key[]) }
// → 200 { invite_id, token } · 401 unauthenticated · 403 not owner/admin
//
// providers scopes the invite to specific accounts; it is ignored by the RPC
// when all_channels is true. Values are filtered to the provider_key enum so
// an unknown string can't blow up the create_invite cast.
//
// Flow: creates (or refreshes) the invite row through the create_invite RPC
// as the CALLER (single source of truth, the RPC enforces the role check),
// then sends a personal email ("<inviter> invited you to <team>", Reply-To
// the inviter) through _shared/email.ts with a sign-in link from auth.admin
// generateLink. Existing users get the redeem link by email too. Without an
// email provider it falls back to Supabase Auth's invite email. A failed send
// enqueues a job_queue send_invite job so the worker retries delivery.
// The emailed link points at the web redeem page: {SITE_URL}/invite/<token>.
//
// Secrets (supabase secrets set): SITE_URL (public web origin, e.g.
// https://social.example.com). Supabase URL/keys are injected by the platform.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendEmail } from "../_shared/email.ts";
import { inviteEmail } from "../_shared/inviteEmail.ts";

const ROLES = new Set(["admin", "member"]);

/** provider_key enum values (supabase/migrations/p1_identity_tenancy). */
const PROVIDERS = new Set([
  "facebook", "instagram", "threads", "tiktok", "x",
  "bluesky", "linkedin", "mastodon", "pinterest", "youtube",
]);

// Browser preflight must pass before supabase-js can POST at all, without
// these headers fetch throws and the client sees "Failed to send a request
// to the Edge Function" (native apps don't preflight, which is why mobile
// never noticed).
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status, headers: CORS });
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return bad("POST only", 405);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  const serviceKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  const siteUrl = (Deno.env.get("SITE_URL") ?? "").replace(/\/+$/, "");
  if (!supaUrl || !anonKey || !serviceKey) {
    return bad("Function misconfigured, missing Supabase env.", 500);
  }

  // Caller identity from their own JWT (never trust a body user_id).
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  const userClient = createClient(supaUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: ud, error: uErr } = await userClient.auth.getUser();
  if (uErr || !ud?.user) return bad("Sign in first.", 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }
  const workspace_id = body["workspace_id"];
  const email = body["email"];
  const role = typeof body["role"] === "string" && ROLES.has(body["role"]) ? body["role"] : "member";
  const all_channels = body["all_channels"] === true;
  const providers = (Array.isArray(body["providers"]) ? body["providers"] : [])
    .filter((p): p is string => typeof p === "string" && PROVIDERS.has(p));
  if (typeof workspace_id !== "string" || !workspace_id) return bad("workspace_id required.");
  if (typeof email !== "string" || !email.includes("@")) return bad("Valid email required.");

  // Invite row via the RPC as the caller, the function itself enforces
  // owner/admin, so a 428 here means "not allowed", surfaced as 403.
  const { data: invite, error: invErr } = await userClient.rpc("create_invite", {
    p_workspace_id: workspace_id,
    p_email: email.trim(),
    p_role: role,
    p_all_channels: all_channels,
    p_providers: all_channels ? [] : providers,
  });
  if (invErr || !invite?.id || !invite?.token) {
    const msg = String(invErr?.message ?? "Could not create the invite.");
    const status = /only owners and admins|cannot invite/i.test(msg) ? 403 : 400;
    return bad(msg, status);
  }

  const admin = createClient(supaUrl, serviceKey);
  const redeemUrl = `${siteUrl}/invite/${invite.token}`;

  // Personal email first: names who invited whom to which team.
  const personal = await sendPersonalInvite(admin, {
    email: String(invite.email),
    workspaceId: workspace_id,
    inviterId: ud.user.id,
    inviterEmail: ud.user.email ?? "",
    role,
    redeemUrl,
    expiresAt: (invite as { expires_at?: string }).expires_at,
    data: { workspace_id, invite_id: invite.id },
    siteUrl,
  });
  if (personal) {
    await admin.from("invites").update({ emailed_at: new Date().toISOString() }).eq("id", invite.id);
    return Response.json({ invite_id: invite.id, token: invite.token }, { headers: CORS });
  }

  // No email provider here (or it refused): Supabase Auth's invite email.
  const { error: mailErr } = await admin.auth.admin.inviteUserByEmail(String(invite.email), {
    redirectTo: `${siteUrl}/invite/${invite.token}`,
    data: { workspace_id, invite_id: invite.id },
  });
  if (mailErr) {
    const msg = String((mailErr as { message?: unknown })?.message ?? mailErr);
    // Already on Sosial: Supabase will never email an existing user, and a
    // retry could never succeed, hand the invite link back instead so the
    // inviter can share it directly. Never queue a retry for this case.
    if (/already (been )?registered|already exists/i.test(msg)) {
      return Response.json(
        {
          invite_id: invite.id,
          token: invite.token,
          already_registered: true,
          invite_url: `${siteUrl}/invite/${invite.token}`,
        },
        { headers: CORS },
      );
    }
    // Row exists, mail failed: enqueue the retry job and tell the caller -
    // the worker re-sends until delivery succeeds or the invite expires.
    await admin.from("job_queue").upsert(
      {
        kind: "send_invite",
        payload: { invite_id: invite.id },
        run_at: new Date().toISOString(),
        idempotency_key: `send_invite:${invite.id}`,
      },
      { onConflict: "idempotency_key" },
    );
    return bad(`Invite saved but the email failed (${mailErr.message}), retry queued.`, 502);
  }
  await admin.from("invites").update({ emailed_at: new Date().toISOString() }).eq("id", invite.id);

  return Response.json({ invite_id: invite.id, token: invite.token }, { headers: CORS });
});

type Admin = ReturnType<typeof createClient>;

/**
 * Sends the personal invite email. A new address gets a one-time sign-in link
 * (auth.admin.generateLink, no Auth email) that lands on the redeem page; an
 * address already on Sosial gets the redeem page itself. False when no email
 * provider is set up or the send failed, so the caller falls back.
 */
async function sendPersonalInvite(
  admin: Admin,
  o: {
    email: string;
    workspaceId: string;
    inviterId: string;
    inviterEmail: string;
    role: string;
    redeemUrl: string;
    expiresAt?: string;
    data: Record<string, unknown>;
    siteUrl: string;
  },
): Promise<boolean> {
  const [{ data: prof }, { data: ws }] = await Promise.all([
    admin.from("profiles").select("full_name").eq("id", o.inviterId).maybeSingle(),
    admin.from("workspaces").select("name").eq("id", o.workspaceId).maybeSingle(),
  ]);
  const fullName = String((prof as { full_name?: string } | null)?.full_name ?? "").trim();
  const inviterName = fullName || o.inviterEmail.split("@")[0] || "A teammate";
  const teamName = String((ws as { name?: string } | null)?.name ?? "").trim();

  // The link needs the site's address: without SITE_URL, Auth sends the email.
  if (!o.siteUrl) return false;
  let link = o.redeemUrl;
  const { data: gen, error: genErr } = await admin.auth.admin.generateLink({
    type: "invite",
    email: o.email,
    options: { redirectTo: o.redeemUrl, data: o.data },
  });
  // Link to the web's /auth/confirm with the hashed token, never the raw
  // action_link: that one returns the session in a #fragment the server-side
  // invite page cannot read, so the invitee arrived signed out (or as
  // whoever was signed in on that browser) and the invite failed.
  const hashed = (gen as { properties?: { hashed_token?: string } } | null)?.properties?.hashed_token;
  if (hashed) {
    const redeem = new URL(o.redeemUrl);
    link = `${redeem.origin}/auth/confirm?token_hash=${encodeURIComponent(hashed)}&type=invite&next=${encodeURIComponent(redeem.pathname)}`;
  } else if (genErr && !/already (been )?registered|already exists/i.test(String(genErr.message ?? genErr))) {
    console.error("[send-invite] generateLink failed", genErr.message ?? genErr);
    return false;
  }

  const days = o.expiresAt ? Math.ceil((new Date(o.expiresAt).getTime() - Date.now()) / 86_400_000) : undefined;
  const mail = inviteEmail({ inviterName, teamName, role: o.role, link, expiresInDays: days });
  // Sender: INVITE_FROM, else EMAIL_FROM's address, else no-reply@<site>.
  let host = "";
  try {
    host = new URL(o.siteUrl).hostname.replace(/^www\./, "");
  } catch { /* no SITE_URL */ }
  const envFrom = (Deno.env.get("EMAIL_FROM") ?? "").trim();
  const fromAddr = (Deno.env.get("INVITE_FROM") ?? "").trim() ||
    (envFrom.match(/<([^>]+)>/)?.[1] ?? envFrom) ||
    (host ? `no-reply@${host}` : "");
  if (!fromAddr) return false;
  const displayName = `${inviterName.replace(/["<>\r\n]/g, "").slice(0, 60)} via Sosial`;
  return await sendEmail({
    to: o.email,
    from: fromAddr.includes("<") ? fromAddr : `"${displayName}" <${fromAddr}>`,
    replyTo: o.inviterEmail || undefined,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
  });
}
