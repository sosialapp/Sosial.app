// tiktok-token · a live TikTok access token for the app, from the cloud copy
//
// Why this exists: TikTok refresh tokens are single-use and rotate on every
// refresh. Once a TikTok account is in the cloud, the phone and the worker
// each held a copy of the same refresh token, so whichever refreshed second
// was signed out ("TikTok not connected" right after a reconnect). The phone
// now asks here instead of refreshing its own copy: the server is the only
// one that ever refreshes, under the same channel_tokens lease the worker
// uses (p121).
//
// POST { workspace_id, external_id }   (external_id = TikTok open_id)
// → 200 { access_token, expires_at }
// 401 unauthenticated · 403 not allowed · 404 { not_in_cloud: true } ·
// 409 the cloud session is dead (reconnect TikTok)

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TT_TOKEN_ENDPOINT = "https://open.tiktokapis.com/v2/oauth/token/";

function bad(msg: string, status = 400, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: msg, ...extra }, { status });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return bad("POST only", 405);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  const serviceKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  if (!supaUrl || !anonKey || !serviceKey) {
    return bad("Function misconfigured, missing Supabase env.", 500);
  }
  const envClientKey = Deno.env.get("TT_CLIENT_KEY") ?? "";
  const envClientSecret = Deno.env.get("TT_CLIENT_SECRET") ?? "";

  // Caller identity from their own JWT (never trust a body user_id).
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  const userClient = createClient(supaUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: ud, error: uErr } = await userClient.auth.getUser();
  const user = ud?.user;
  if (uErr || !user) return bad("Sign in first.", 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }
  const workspace_id = body["workspace_id"];
  const external_id = body["external_id"];
  if (typeof workspace_id !== "string" || !workspace_id) return bad("workspace_id required.");
  if (typeof external_id !== "string" || !external_id) return bad("external_id required.");

  const admin = createClient(supaUrl, serviceKey);

  const COLS = "id, workspace_id, status, connected_by, metadata, external_id, oauth_app_id";
  const { data: ch } = await admin
    .from("connected_channels")
    .select(COLS)
    .eq("workspace_id", workspace_id)
    .eq("provider", "tiktok")
    .eq("external_id", external_id)
    .maybeSingle();
  type Row = {
    id: string;
    workspace_id: string;
    status: string;
    connected_by: string | null;
    metadata: Record<string, unknown> | null;
    external_id: string;
    oauth_app_id: string | null;
  };
  let row = ch as Row | null;
  // Old app builds cache the TikTok open id and workspace. A web reconnect can
  // replace the id, and a team switch can leave the old workspace id, so every
  // refresh from that phone 404s ("cloud copy is gone") until it is updated.
  if (!row || row.status === "revoked") {
    const { data: rows } = await admin
      .from("connected_channels")
      .select(COLS)
      .eq("workspace_id", workspace_id)
      .eq("provider", "tiktok")
      .neq("status", "revoked");
    const live = ((rows ?? []) as Row[]).filter((r) => r.status !== "revoked");
    if (live.length === 1) row = live[0];
  }
  // Still nothing: the phone may carry a workspace the user has since left. If
  // the user has exactly ONE live TikTok across their active workspaces, that
  // is the same account; serve it, and check membership on the row instead.
  if (!row) {
    const { data: mems } = await admin
      .from("workspace_members")
      .select("workspace_id")
      .eq("user_id", user.id)
      .eq("status", "active");
    const ids = [...new Set(((mems ?? []) as { workspace_id: string }[]).map((m) => m.workspace_id).filter(Boolean))];
    if (ids.length) {
      const { data: rows } = await admin
        .from("connected_channels")
        .select(COLS)
        .in("workspace_id", ids)
        .eq("provider", "tiktok")
        .neq("status", "revoked");
      const live = ((rows ?? []) as Row[]).filter((r) => r.status !== "revoked");
      if (live.length === 1) row = live[0];
    }
  }
  if (!row || row.status === "revoked") {
    return bad("This TikTok account is not in the cloud.", 404, { not_in_cloud: true });
  }

  // Owners and admins only. The token posts to TikTok straight from the phone,
  // which would skip the approval a teammate's post needs (p343). Their posts
  // go out from the server, and the audience menu comes from tiktok-creator-info.
  const { data: mem } = await admin
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", row.workspace_id)
    .eq("user_id", user.id)
    .eq("status", "active")
    .maybeSingle();
  if (!mem) {
    return bad("You are not a member of this workspace.", 403);
  }
  if ((mem as { role?: string }).role === "member") {
    return bad("Your posts need approval first. Pick a time and save, and the post goes to an owner or admin of your team.", 403);
  }
  const { data: mayUse } = await admin.rpc("member_can_use_channel", { p_user: user.id, p_channel: row.id });
  if (mayUse !== true) return bad("You do not have access to this channel. Ask an owner or admin of your team.", 403);

  const readSecret = async (id: string | null | undefined): Promise<string> => {
    if (!id) return "";
    const { data } = await admin.rpc("vault_read_secret", { secret_id: id });
    return typeof data === "string" ? data : "";
  };
  const state = async () => {
    const { data } = await admin
      .from("channel_tokens")
      .select("access_token_secret_id, refresh_token_secret_id, expires_at")
      .eq("channel_id", row.id)
      .maybeSingle();
    return data as
      | { access_token_secret_id: string | null; refresh_token_secret_id: string | null; expires_at: string | null }
      | null;
  };
  const liveFor = (s: { expires_at: string | null } | null, ms: number) =>
    !!s?.expires_at && Date.parse(s.expires_at) > Date.now() + ms;

  let s = await state();
  if (!s?.access_token_secret_id) {
    return bad("This TikTok account is not in the cloud.", 404, { not_in_cloud: true });
  }
  if (liveFor(s, 5 * 60_000)) {
    const access = await readSecret(s.access_token_secret_id);
    if (access) return Response.json({ access_token: access, expires_at: s.expires_at, external_id: row.external_id });
  }

  // Refresh under the shared lease; if the worker holds it, wait for its
  // result instead of spending the same refresh token twice.
  const claim = async () => {
    const { data, error } = await admin.rpc("claim_token_refresh", { p_channel_id: row.id, p_seconds: 30 });
    return error ? true : data === true;
  };
  let held = await claim();
  for (let i = 0; !held && i < 30; i++) {
    await sleep(500);
    held = await claim();
  }
  try {
    s = await state();
    if (s && liveFor(s, 5 * 60_000)) {
      const access = await readSecret(s.access_token_secret_id);
      if (access) return Response.json({ access_token: access, expires_at: s.expires_at, external_id: row.external_id });
    }
    const refresh = await readSecret(s?.refresh_token_secret_id);
    let clientKey = envClientKey;
    let clientSecret = envClientSecret;
    if (row.oauth_app_id) {
      const { data: appData } = await admin
        .from("api_oauth_apps")
        .select("client_id, client_secret_secret_id")
        .eq("id", row.oauth_app_id)
        .maybeSingle();
      const app = appData as { client_id?: string; client_secret_secret_id?: string | null } | null;
      const secret = await readSecret(app?.client_secret_secret_id);
      if (!app?.client_id || !secret) return bad("TikTok custom OAuth app credentials are missing, reconnect TikTok.", 409);
      clientKey = app.client_id;
      clientSecret = secret;
    }
    if (!s || !refresh) return bad("TikTok session expired, reconnect TikTok.", 409);
    if (!clientKey || !clientSecret) return bad("TikTok is not configured on the server.", 500);
    const r = await fetch(TT_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refresh,
      }).toString(),
    });
    const j: Record<string, unknown> = await r.json().catch(() => ({}));
    if (typeof j.access_token !== "string" || !j.access_token) {
      return bad("TikTok session expired, reconnect TikTok.", 409);
    }
    const access = j.access_token;
    const expires_at = new Date(Date.now() + Number(j.expires_in ?? 86400) * 1000).toISOString();
    const refresh_expires_at =
      Number(j.refresh_expires_in) > 0
        ? new Date(Date.now() + Number(j.refresh_expires_in) * 1000).toISOString()
        : null;
    // Refresh token first: it is the one that can't be minted again.
    await admin.rpc("vault_update_secret", {
      secret_id: s.refresh_token_secret_id,
      secret: typeof j.refresh_token === "string" && j.refresh_token ? j.refresh_token : refresh,
    });
    await admin.rpc("vault_update_secret", { secret_id: s.access_token_secret_id, secret: access });
    await admin
      .from("channel_tokens")
      .update({
        expires_at,
        ...(refresh_expires_at ? { refresh_expires_at } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("channel_id", row.id);
    return Response.json({ access_token: access, expires_at, external_id: row.external_id });
  } finally {
    if (held) await admin.rpc("release_token_refresh", { p_channel_id: row.id });
  }
});
