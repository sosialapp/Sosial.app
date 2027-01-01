// tiktok-photo-login: keep a TikTok channel's regular TikTok login for photos.
//
// TikTok's Business API refuses photo publishes, so TikTok channels (which
// connect through TikTok Business) also keep the same account's regular
// TikTok login. The worker publishes photos with it; it never shows up as a
// channel of its own (tiktok_photo_logins, p310).
//
// POST { workspace_id, channel_id, code, redirect_uri } with the user's JWT
// → 200 { ok: true, display_name } · 400 bad body / other account · 401 · 403 · 404
import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { logConnect } from "../_shared/connectLog.ts";
import { sameTikTokAccount } from "./match.ts";

const bad = (msg: string, status = 400) => Response.json({ error: msg }, { status });
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "POST") return bad("POST only.", 405);
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return bad("Sign in first.", 401);
  const admin = createClient(url, service, { auth: { persistSession: false } });
  const { data: who } = await admin.auth.getUser(jwt);
  const user = who?.user;
  if (!user) return bad("Sign in first.", 401);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch { /* empty */ }
  const workspaceId = str(body.workspace_id);
  const channelId = str(body.channel_id);
  const code = str(body.code);
  const redirectUri = str(body.redirect_uri);
  if (!workspaceId || !channelId || !code || !redirectUri) return bad("workspace_id, channel_id, code and redirect_uri required.");

  // Owners and admins only, like every other connect (the service client
  // bypasses RLS, so this check is the whole authorization).
  const { data: mem } = await admin
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", user.id)
    .eq("status", "active")
    .maybeSingle();
  const role = (mem as { role?: string } | null)?.role;
  if (role !== "owner" && role !== "admin") return bad("Only owners and admins can connect channels.", 403);

  const { data: ch } = await admin
    .from("connected_channels")
    .select("id, workspace_id, provider, display_name, handle, metadata")
    .eq("id", channelId)
    .eq("workspace_id", workspaceId)
    .eq("provider", "tiktok_business")
    .maybeSingle();
  if (!ch) return bad("That TikTok account is not connected in this team.", 404);
  const chan = ch as { id: string; display_name: string | null; handle: string | null; metadata: Record<string, unknown> | null };

  const fail = async (msg: string, status = 400, detail?: string) => {
    await logConnect(req, { provider: "tiktok", kind: status >= 500 ? "error" : "blocked", detail: `photo login: ${detail ?? msg}`.slice(0, 300), workspace_id: workspaceId });
    return bad(msg, status);
  };

  const key = Deno.env.get("TT_CLIENT_KEY") ?? "";
  const secret = Deno.env.get("TT_CLIENT_SECRET") ?? "";
  if (!key || !secret) return fail("TikTok is not configured yet.", 500);
  const tr = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: key, client_secret: secret, code, grant_type: "authorization_code", redirect_uri: redirectUri }).toString(),
  });
  const tj = (await tr.json().catch(() => ({}))) as Record<string, unknown>;
  const access = str(tj.access_token);
  if (!access) {
    const err = tj.error as { code?: string; message?: string } | string | undefined;
    const why = typeof err === "string" ? err : str(err?.code);
    return fail("TikTok refused the login, try again.", 502, `token ${tr.status} ${why} ${str(tj.error_description)}`);
  }
  const refresh = str(tj.refresh_token);
  let openId = str(tj.open_id);
  let name = "";
  try {
    const pr = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name", { headers: { Authorization: `Bearer ${access}` } });
    const u = ((await pr.json()) as { data?: { user?: { open_id?: string; display_name?: string } } })?.data?.user;
    if (u?.open_id) openId = String(u.open_id);
    if (u?.display_name) name = String(u.display_name);
  } catch { /* checked below */ }
  if (!openId) return fail("TikTok hid the account, try again.", 502);

  // Photos must go out as the very account the channel is: a different
  // TikTok login here would post to someone else's profile.
  const meta = chan.metadata ?? {};
  if (!sameTikTokAccount(name, [meta.displayName, meta.nickname, meta.username, chan.display_name, chan.handle])) {
    const want = str(meta.username) || str(chan.handle) || str(chan.display_name);
    return fail(
      `You signed in to TikTok as ${name ? `"${name}"` : "another account"}, not @${want.replace(/^@+/, "")}. Switch to that account in TikTok, then try again.`,
      400,
      `account mismatch (${name})`,
    );
  }

  // Fresh secrets every time (names are unique in Vault).
  const tag = `ttphoto/${channelId}`;
  for (const n of [`${tag}/access`, `${tag}/refresh`]) await admin.rpc("vault_delete_secret_by_name", { secret_name: n });
  const { data: accessId, error: aErr } = await admin.rpc("vault_create_secret", {
    secret: access,
    secret_name: `${tag}/access`,
    secret_description: "TikTok photo login access token",
  });
  if (aErr || !accessId) return fail("Could not save the login, try again.", 500, `vault access ${aErr?.message ?? ""}`);
  let refreshId: string | null = null;
  if (refresh) {
    const { data: rid } = await admin.rpc("vault_create_secret", {
      secret: refresh,
      secret_name: `${tag}/refresh`,
      secret_description: "TikTok photo login refresh token",
    });
    refreshId = (rid as string) ?? null;
  }
  const now = Date.now();
  const rx = Number(tj.refresh_expires_in);
  const { error: uErr } = await admin.from("tiktok_photo_logins").upsert({
    channel_id: channelId,
    open_id: openId,
    display_name: name || null,
    access_token_secret_id: accessId,
    refresh_token_secret_id: refreshId,
    expires_at: new Date(now + Number(tj.expires_in ?? 86400) * 1000).toISOString(),
    refresh_expires_at: rx > 0 ? new Date(now + rx * 1000).toISOString() : null,
    updated_at: new Date(now).toISOString(),
  });
  if (uErr) return fail("Could not save the login, try again.", 500, `upsert ${uErr.message}`);
  // The composers read this flag to know photos can go out. The open id tells
  // the phone which old TikTok login is this same account (shown once).
  await admin
    .from("connected_channels")
    .update({ metadata: { ...meta, ttPhotoLogin: true, ttPhotoOpenId: openId, ttPhotoLoginAt: new Date(now).toISOString() } })
    .eq("id", channelId);
  await logConnect(req, { provider: "tiktok", kind: "ok", detail: "photo login", workspace_id: workspaceId });
  return Response.json({ ok: true, display_name: name });
});
