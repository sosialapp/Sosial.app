// import-channel-token · device → Vault bridge (opt-in cloud publishing)
//
// Why this exists: channel_tokens has NO RLS policies (service_role only, by
// design) and Vault helpers are service_role-only. The app's anon key can
// never write tokens directly, it calls this function with the user's JWT,
// and the function enforces workspace membership before touching secrets.
//
// POST { workspace_id, provider, external_id, display_name?, handle?,
//        instance_url?, scopes?[], metadata?{}, access_token, refresh_token?,
//        token_type?, expires_at?, refresh_expires_at? }
// → 200 { channel_id, kept? } · 401 unauthenticated · 403 not a member · 400 bad body
//   kept: nothing was replaced, the server already holds this login or a newer
//   one, or the one sent is dead (Threads, Instagram)

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { logConnect } from "../_shared/connectLog.ts";
import { instagramVerdict } from "./loginVerdict.ts";

const PROVIDERS = new Set([
  "facebook", "instagram", "threads", "tiktok", "tiktok_business", "x",
  "bluesky", "linkedin", "mastodon", "pinterest", "youtube",
  "telegram", "discord", "wordpress", "devto", "hashnode", "ghost", "vk", "gmb", "substack", "whatsapp",
]);

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status });
}

async function sha256(v: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Connect funnel (p244): what handle() learned about the call, so the wrapper
// can log the outcome once the answer is known.
interface ImportLog {
  authed: boolean;
  provider: string;
  workspace_id: string | null;
  /** status of an existing row for this account, null when it is new */
  prior: string | null;
  /** server-side cause behind a generic error answer (never sent to the client) */
  internal?: string;
}

serve(async (req: Request): Promise<Response> => {
  const ev: ImportLog = { authed: false, provider: "?", workspace_id: null, prior: null };
  const res = await handle(req, ev);
  // Unauthenticated calls can't be attributed to anyone, so they are skipped.
  if (ev.authed) {
    try {
      const j = await res.clone().json() as { error?: unknown; channel_id?: unknown; kept?: unknown };
      if (res.status >= 400 && typeof j?.error === "string") {
        // 402 = channel cap or paid-only network, 403 = not an owner/admin:
        // Sosial's own rules, not a failure.
        const kind = res.status === 402 || res.status === 403 ? "blocked" : "error";
        // The real cause goes to the log only, the user sees the plain message.
        const detail = (ev.internal ? `${j.error} [${ev.internal}]` : j.error).slice(0, 300);
        await logConnect(req, { provider: ev.provider, kind, detail, workspace_id: ev.workspace_id });
      } else if (typeof j?.channel_id === "string" && j.kept !== true) {
        // A phone re-sending a token the server already holds answers kept:
        // that is a sync, not a connect, so only fresh tokens are logged.
        await logConnect(req, {
          provider: ev.provider,
          kind: "ok",
          detail: ev.prior === null ? "new" : `reconnect (was ${ev.prior})`,
          workspace_id: ev.workspace_id,
        });
      }
    } catch {
      /* analytics only */
    }
  }
  return res;
});

async function handle(req: Request, ev: ImportLog): Promise<Response> {
  if (req.method !== "POST") return bad("POST only", 405);

  // Env fallbacks: newer projects inject SB_* instead of SUPABASE_*.
  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  const serviceKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  if (!supaUrl || !anonKey || !serviceKey) {
    return bad("Function misconfigured, missing Supabase env.", 500);
  }

  // Caller identity from their own JWT (never trust a body user_id).
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  const internal = authHeader === `Bearer ${serviceKey}`;
  let user: { id: string } | null = null;
  if (!internal) {
    const userClient = createClient(supaUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: ud, error: uErr } = await userClient.auth.getUser();
    user = ud?.user ?? null;
    if (uErr || !user) return bad("Sign in first.", 401);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }
  const workspace_id = body["workspace_id"];
  const provider = body["provider"];
  const external_id = body["external_id"];
  const access_token = body["access_token"];
  if (typeof workspace_id !== "string" || !workspace_id) return bad("workspace_id required.");
  if (typeof provider !== "string" || !PROVIDERS.has(provider)) return bad("Unknown provider.");
  if (typeof external_id !== "string" || !external_id) return bad("external_id required.");
  if (typeof access_token !== "string" || !access_token) return bad("access_token required.");
  ev.authed = true;
  ev.provider = provider;
  ev.workspace_id = workspace_id;
  // A WhatsApp number opens its chats, so only whatsapp-connect may save one,
  // after Meta confirmed the number belongs to that login.
  if (provider === "whatsapp" && !internal) return bad("Connect WhatsApp from the WhatsApp page.", 403);
  const refresh_token = typeof body["refresh_token"] === "string" ? body["refresh_token"] : null;
  const metadata =
    body["metadata"] && typeof body["metadata"] === "object" && !Array.isArray(body["metadata"])
      ? (body["metadata"] as Record<string, unknown>)
      : {};

  const admin = createClient(supaUrl, serviceKey);

  let oauthAppId: string | null = null;
  const rawOauthAppId = typeof body["oauth_app_id"] === "string" ? body["oauth_app_id"].trim() : "";
  if (rawOauthAppId) {
    if (!/^[0-9a-f-]{36}$/i.test(rawOauthAppId)) return bad("Invalid oauth_app_id.");
    const { data: oauthApp } = await admin
      .from("api_oauth_apps")
      .select("id")
      .eq("id", rawOauthAppId)
      .eq("workspace_id", workspace_id)
      .eq("provider", provider)
      .maybeSingle();
    if (!oauthApp) return bad("OAuth app not found for this workspace and provider.", 422);
    oauthAppId = String((oauthApp as { id: string }).id);
  }

  if (internal) {
    const { data: ws } = await admin
      .from("workspaces")
      .select("owner_id")
      .eq("id", workspace_id)
      .maybeSingle();
    const ownerId = (ws as { owner_id?: string } | null)?.owner_id;
    if (!ownerId) return bad("Workspace not found.", 404);
    user = { id: ownerId };
  } else {
    // Role gate: owners and admins only (service client bypasses RLS, so
    // this check is the entire authorization, never skip it). Ordinary
    // members can neither connect channels nor push device tokens upward.
    const { data: mem } = await admin
      .from("workspace_members")
      .select("id, role")
      .eq("workspace_id", workspace_id)
      .eq("user_id", user!.id)
      .eq("status", "active")
      .maybeSingle();
    const role = (mem as { role?: string } | null)?.role;
    if (!mem || (role !== "owner" && role !== "admin")) {
      return bad("Only owners and admins can connect channels.", 403);
    }
  }

  // Effective plan, resolved by the canonical DB function so teams inherit
  // their owner's plan here exactly as the enforce_channel_limit trigger and
  // the web entitlement resolver do.
  const { data: planRow } = await admin.rpc("workspace_plan", {
    p_workspace_id: workspace_id,
  });
  const activePlan = typeof planRow === "string" && planRow ? planRow : "free";

  // Paywalled providers (X's posting API bills per account): free plans
  // can't import NEW channels. Re-imports of an already-connected account
  // always pass (refresh/reconnect must never strand a live channel).
  if (provider === "x") {
    const { data: existing } = await admin
      .from("connected_channels")
      .select("id")
      .eq("workspace_id", workspace_id)
      .eq("provider", "x")
      .eq("external_id", external_id)
      .in("status", ["connected", "inactive"])
      .limit(1);
    if ((!existing || existing.length === 0) && activePlan === "free") {
      return bad("X needs a paid plan, its posting API is paywalled. Upgrade to connect it.", 402);
    }
  }

  // TikTok Business is open to every plan (it posts since 2026-12-19); the
  // channel cap below still applies.

  // Channel cap: channel_pool resolves the plan limit, the free channel-switch
  // beta and any active Custom limits override through channel_total_limit.
  // Pre-checking gives mobile and the oauth-exchange path the same clean "at
  // the cap" error the web OAuth start route produces; the INSERT trigger
  // remains the backstop if this read fails.
  const { data: poolData } = await admin.rpc("channel_pool", {
    p_workspace_id: workspace_id,
  });
  const pool = (poolData ?? null) as { cap?: unknown; used?: unknown } | null;
  // Said here and again after the save, where the database has the last word.
  const planCap = typeof pool?.cap === "number" ? pool.cap : null;
  const atCap = (whose: string) =>
    `${whose} connects ${planCap === null ? "a limited number of" : `up to ${planCap}`} channels across your teams, you're at the cap. Disconnect one or upgrade to add more.`;
  if (pool && (typeof pool.cap === "number" || pool.cap === null)) {
    const totalInPool = typeof pool.used === "number" ? pool.used : 0;
    if (planCap !== null) {
      // Signing a connected or parked account in again never counts against
      // the cap. An expired, errored or disconnected one needs a free slot.
      const { data: same } = await admin
        .from("connected_channels")
        .select("id")
        .eq("workspace_id", workspace_id)
        .eq("provider", provider)
        .eq("external_id", external_id)
        .in("status", ["connected", "inactive"])
        .limit(1);
      if (!same || same.length === 0) {
        if (totalInPool >= planCap) {
          return bad(
            atCap("Your account"),
            402,
          );
        }
      }
    }
  }

  // X refresh tokens are single-use, and the phone re-sends its copy every
  // time Connect syncs. Once the worker has refreshed, that copy is dead, and
  // storing it over the live one broke publishing until the next reconnect.
  // Same token as the last upload: keep the server's tokens, update only the
  // profile. A different token (new sign-in, or a refresh on the phone) is
  // newer than what the server has and replaces it as before.
  const fingerprint = refresh_token ? await sha256(refresh_token) : null;
  if (provider === "x" && fingerprint) {
    const { data: cur } = await admin
      .from("connected_channels")
      .select("id, status, channel_tokens(refresh_token_secret_id, refresh_fingerprint)")
      .eq("workspace_id", workspace_id)
      .eq("provider", provider)
      .eq("external_id", external_id)
      .maybeSingle();
    const row = cur as
      | { id: string; status: string; channel_tokens: { refresh_token_secret_id: string | null; refresh_fingerprint: string | null } | null }
      | null;
    const tok = Array.isArray(row?.channel_tokens) ? row?.channel_tokens[0] : row?.channel_tokens;
    if (row && row.status === "connected" && tok?.refresh_token_secret_id && tok.refresh_fingerprint === fingerprint) {
      await admin
        .from("connected_channels")
        .update({
          display_name: typeof body["display_name"] === "string" ? body["display_name"] : undefined,
          handle: typeof body["handle"] === "string" ? body["handle"] : undefined,
          metadata: metadata as never,
        })
        .eq("id", row.id);
      return Response.json({ channel_id: row.id, kept: true });
    }
  }

  // A token granted without the comments scope (the worker sets
  // metadata.commentsBlocked) stays that way, and the phone re-sends its copy
  // every time Connect syncs. Re-sending it must not reset the worker's backoff
  // or the prompt, and once a new sign-in has replaced it, it must not come back.
  const { data: prior } = await admin
    .from("connected_channels")
    .select("id, status, metadata, scopes, channel_tokens(access_token_secret_id, refresh_token_secret_id, refresh_fingerprint)")
    .eq("workspace_id", workspace_id)
    .eq("provider", provider)
    .eq("external_id", external_id)
    .maybeSingle();
  type PriorTok = { access_token_secret_id: string | null; refresh_token_secret_id: string | null; refresh_fingerprint: string | null };
  const priorRow = prior as
    | {
      id: string;
      status: string;
      metadata: Record<string, unknown> | null;
      scopes: string[] | null;
      channel_tokens: PriorTok | PriorTok[] | null;
    }
    | null;
  ev.prior = priorRow?.status ?? null;
  const priorMeta = priorRow?.metadata ?? {};
  const priorTok = Array.isArray(priorRow?.channel_tokens) ? priorRow?.channel_tokens[0] : priorRow?.channel_tokens;
  const priorFingerprint = priorTok?.refresh_fingerprint ?? null;
  const blocked = priorMeta["commentsBlocked"] === true;
  const retired = Array.isArray(priorMeta["retiredTokenFingerprints"])
    ? (priorMeta["retiredTokenFingerprints"] as string[])
    : [];
  if (
    priorRow?.status === "connected" && fingerprint &&
    (retired.includes(fingerprint) || (blocked && priorFingerprint === fingerprint))
  ) {
    await admin
      .from("connected_channels")
      .update({
        display_name: typeof body["display_name"] === "string" ? body["display_name"] : undefined,
        handle: typeof body["handle"] === "string" ? body["handle"] : undefined,
        metadata: { ...priorMeta, ...metadata } as never,
      })
      .eq("id", priorRow.id);
    return Response.json({ channel_id: priorRow.id, kept: true });
  }
  // The phone re-sends every stored token each time Connect opens. Replacing
  // the Vault secret for a token the server already holds deleted the secret a
  // running job had just loaded (it then read nothing and marked the channel
  // expired) and wiped Threads' expiry stamp. Same token as the one stored:
  // keep the server's tokens, update only the profile.
  const keepServerTokens = async (): Promise<Response> => {
    await admin
      .from("connected_channels")
      .update({
        display_name: typeof body["display_name"] === "string" ? body["display_name"] : undefined,
        handle: typeof body["handle"] === "string" ? body["handle"] : undefined,
        metadata: { ...priorMeta, ...metadata } as never,
      })
      .eq("id", priorRow!.id);
    return Response.json({ channel_id: priorRow!.id, kept: true });
  };
  if (priorRow?.status === "connected" && priorTok?.access_token_secret_id) {
    const { data: stored } = await admin.rpc("vault_read_secret", {
      secret_id: priorTok.access_token_secret_id,
    });
    const sameRefresh = !fingerprint || fingerprint === priorFingerprint;
    if (typeof stored === "string" && stored === access_token && sameRefresh) {
      return await keepServerTokens();
    }
    // Threads: never swap a working login for a dead one. A stale device copy
    // (Meta stopped honouring it) would otherwise overwrite the live token the
    // worker keeps extending. A real reconnect sends a token that reads /me.
    if (provider === "threads" && typeof stored === "string" && stored) {
      const alive = async (tok: string): Promise<boolean | null> => {
        try {
          const r = await fetch("https://graph.threads.net/v1.0/me?fields=id", {
            headers: { Authorization: `Bearer ${tok}` },
          });
          const j = await r.json().catch(() => ({})) as { id?: unknown; error?: { code?: number } };
          if (r.ok && typeof j.id === "string" && j.id) return true;
          if (r.status === 401 || j.error?.code === 190) return false;
          return null; // unknown (outage, rate limit): no verdict
        } catch {
          return null;
        }
      };
      if ((await alive(access_token)) === false) return await keepServerTokens();
    }
  }
  // Instagram: the phone re-sends its saved login each time Channels opens,
  // also after Meta stopped honouring it. Saving that one again showed the
  // channel as connected until the next health check, over and over. A dead
  // login changes nothing: the channel keeps its status and its reconnect prompt.
  if (provider === "instagram") {
    let verdict: boolean | null = null;
    try {
      const r = await fetch("https://graph.instagram.com/v27.0/me?fields=id", {
        headers: { Authorization: `Bearer ${access_token}` },
        signal: AbortSignal.timeout(8000),
      });
      verdict = instagramVerdict(r.status, await r.json().catch(() => null));
    } catch {
      /* no verdict: save it as before, the health check decides */
    }
    if (verdict === false) {
      if (priorRow) return await keepServerTokens();
      return bad("Instagram no longer accepts this login. Connect Instagram again.", 422);
    }
  }

  // Past here the token is replaced. The channel's own settings survive (a
  // picked LinkedIn Page, Pinterest board, TikTok defaults…): only the flags
  // that described the OLD token are dropped, and the incoming metadata wins
  // on any key it sets. last_error goes with the old token.
  const nextRetired = blocked && priorFingerprint && priorFingerprint !== fingerprint
    ? [...retired, priorFingerprint].slice(-5)
    : retired;
  const keptMeta: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(priorMeta)) {
    if (key === "retiredTokenFingerprints" || key.startsWith("commentsBlocked")) continue;
    keptMeta[key] = val;
  }
  const merged = { ...keptMeta, ...metadata };
  const nextMetadata = nextRetired.length ? { ...merged, retiredTokenFingerprints: nextRetired } : merged;

  // Every import stores under its own names. With shared names, two imports of
  // one account at the same moment collided ("secrets_name_idx") or deleted
  // each other's new token. The replaced secrets go once the new ones are linked.
  const tag = `ch/${workspace_id}/${provider}/${external_id}/${crypto.randomUUID()}`;

  // Secrets (ids only ever stored, ciphertext never leaves Vault).
  const { data: accessId, error: aErr } = await admin.rpc("vault_create_secret", {
    secret: access_token,
    secret_name: `${tag}/access`,
    secret_description: "channel access token (Sosial cloud publishing)",
  });
  // TEMP DEBUG: raw Vault error surfaced until re-import is proven.
  if (aErr || !accessId) {
    return bad(`Could not store the access token [${aErr?.message ?? "no id returned"}].`, 500);
  }

  let refreshId: string | null = null;
  if (refresh_token) {
    const { data: rid, error: rErr } = await admin.rpc("vault_create_secret", {
      secret: refresh_token,
      secret_name: `${tag}/refresh`,
      secret_description: "channel refresh token (Sosial cloud publishing)",
    });
    if (rErr || !rid) {
      await admin.rpc("vault_delete_secret", { secret_id: accessId });
      return bad("Could not store the refresh token.", 500);
    }
    refreshId = rid as string;
  }

  // Channel row (idempotent per workspace+provider+account).
  const { data: ch, error: cErr } = await admin
    .from("connected_channels")
    .upsert(
      {
        workspace_id,
        connected_by: user!.id,
        provider,
        external_id,
        display_name: typeof body["display_name"] === "string" ? body["display_name"] : null,
        handle: typeof body["handle"] === "string" ? body["handle"] : null,
        instance_url: typeof body["instance_url"] === "string" ? body["instance_url"] : null,
        scopes: Array.isArray(body["scopes"])
          ? body["scopes"].map((s) => String(s)).filter(Boolean)
          : (priorRow?.scopes ?? []),
        // Re-sending credentials for a parked account must not switch it back
        // on; only the explicit channel switch does that.
        status: priorRow?.status === "inactive" ? "inactive" : "connected",
        last_error: null,
        metadata: nextMetadata as never,
        ...(oauthAppId ? { oauth_app_id: oauthAppId } : {}),
      },
      { onConflict: "workspace_id,provider,external_id" },
    )
    .select("id, status")
    .single();
  if (cErr || !ch) {
    ev.internal = cErr
      ? [cErr.code, cErr.message, cErr.details, cErr.hint].filter(Boolean).join(" | ")
      : "upsert returned no row";
    console.error(`import-channel-token: register failed (${provider}): ${ev.internal}`);
    await admin.rpc("vault_delete_secret", { secret_id: accessId });
    if (refreshId) await admin.rpc("vault_delete_secret", { secret_id: refreshId });
    // The limit trigger has the last word (the pool can fill between the
    // pre-check above and this save, or the two can disagree, as they did
    // while p226 was missing in production). Say why, as the pre-check does,
    // instead of a bare 500 the phone and web can only show as "failed".
    const wa = /WHATSAPP_LIMIT: (.+)/.exec(cErr?.message ?? "");
    if (wa) return bad(wa[1], 402);
    if (cErr && /CHANNEL_LIMIT/.test(`${cErr.message ?? ""} ${cErr.details ?? ""}`)) {
      return bad(
        atCap("Your plan"),
        402,
      );
    }
    return bad("Could not register the channel.", 500);
  }
  // The pool filled up between the check above and the save: the database
  // keeps the account as it was (p226 revival trigger). Say why. 'inactive'
  // is a successful save on the channel-switch beta (parked, not usable yet).
  const savedStatus = (ch as { status?: string }).status;
  if (savedStatus !== "connected" && savedStatus !== "inactive") {
    return bad(
      atCap("Your plan"),
      402,
    );
  }

  // IG/Threads publish through the FB Page token server-side, so their rows
  // parent to the workspace's facebook row (single-Page v1).
  if ((provider === "instagram" || provider === "threads") && ch.id) {
    const { data: fb } = await admin
      .from("connected_channels")
      .select("id")
      .eq("workspace_id", workspace_id)
      .eq("provider", "facebook")
      .eq("status", "connected")
      .order("connected_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (fb?.id) {
      await admin.from("connected_channels").update({ parent_id: fb.id }).eq("id", ch.id);
    }
  }

  // Token row (replace on re-import = rotation without history buildup).
  const tokenRow = {
    channel_id: ch.id,
    access_token_secret_id: accessId,
    refresh_token_secret_id: refreshId,
    token_type: typeof body["token_type"] === "string" ? body["token_type"] : "Bearer",
    expires_at: typeof body["expires_at"] === "string" ? body["expires_at"] : null,
    refresh_expires_at:
      typeof body["refresh_expires_at"] === "string" ? body["refresh_expires_at"] : null,
    refresh_fingerprint: fingerprint,
  };
  let { error: tErr } = await admin.from("channel_tokens").upsert(tokenRow, { onConflict: "channel_id" });
  if (tErr && /refresh_fingerprint/.test(tErr.message ?? "")) {
    // Before migration p121 the column is missing: store the row without it.
    const { refresh_fingerprint: _fp, ...legacy } = tokenRow;
    ({ error: tErr } = await admin.from("channel_tokens").upsert(legacy, { onConflict: "channel_id" }));
  }
  if (tErr) {
    await admin.rpc("vault_delete_secret", { secret_id: accessId });
    if (refreshId) await admin.rpc("vault_delete_secret", { secret_id: refreshId });
    return bad("Could not link the token.", 500);
  }
  for (const old of [priorTok?.access_token_secret_id, priorTok?.refresh_token_secret_id]) {
    if (old) await admin.rpc("vault_delete_secret", { secret_id: old });
  }

  // Webhook subscription needs the matching Meta permission; the worker owns
  // the token, so queue the subscription instead of calling Meta from here.
  // Best-effort: a failed queue must never fail the import.
  if (provider === "facebook" || provider === "instagram") {
    await admin.from("job_queue").upsert(
      {
        kind: "meta_subscribe",
        payload: { channel_id: ch.id },
        run_at: new Date().toISOString(),
        idempotency_key: `meta_subscribe:${ch.id}:${Math.floor(Date.now() / 60000)}`,
      },
      { onConflict: "idempotency_key" },
    );
  }

  // Analytics begins at connect time. The daily sweep only runs at 05:20 UTC,
  // so without this a channel connected minutes ago showed no followers on the
  // analytics page until the next morning. Best-effort, never fail the import.
  await admin.from("job_queue").insert({
    kind: "snapshot_analytics",
    payload: { channel_id: ch.id },
    run_at: new Date().toISOString(),
    // job_queue.idempotency_key is NOT NULL; connect-time runs are keyed
    // separately from the daily sweep so both can land in one day.
    idempotency_key: `snapshot:connect:${ch.id}:${Math.floor(Date.now() / 60000)}`,
  });

  // Profile photo, without waiting for someone to open the Channels page. The
  // worker skips an account that already has a working one. A few seconds
  // later, because the caller may still be saving the account. Best-effort,
  // never fail the import.
  await admin.from("job_queue").insert({
    kind: "sync_avatars",
    payload: { workspace_id, channel_id: ch.id },
    run_at: new Date(Date.now() + 10_000).toISOString(),
    idempotency_key: `sync_avatars:connect:${ch.id}:${Math.floor(Date.now() / 60000)}`,
  });

  return Response.json({ channel_id: ch.id });
}
