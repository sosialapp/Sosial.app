// connect-substack · one-tap posting (p349)
//
//   POST { workspace_id, handle } → { ok, channel_id, title }
//
// Substack has no posting API, so there is no login and no password here: the
// person gives their public profile name, Sosial reminds them at post time and
// opens Substack with the text filled in. The public profile page tells us the
// name exists, plus the display name and picture. Stored through
// import-channel-token like every channel (plan limits live there); the token
// it asks for is a fixed word that opens nothing.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { renamedTo, substackHandle, substackProfile } from "./handle.ts";

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status });
}

/** The public profile. exists is null when Substack gave no clear answer. */
async function lookup(
  handle: string,
  again = true,
): Promise<{ exists: boolean | null; handle: string; name: string; avatar: string }> {
  const none = { handle, name: "", avatar: "" };
  try {
    const res = await fetch(`https://substack.com/@${handle}`, {
      redirect: "manual",
      headers: { "User-Agent": "Sosial/1.0", Accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return { exists: false, ...none };
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location") ?? "";
      const renamed = renamedTo(location);
      if (again && renamed && renamed !== handle) return await lookup(renamed, false);
      // An unknown name is sent to the search page.
      return { exists: /\/search\//.test(location) ? false : null, ...none };
    }
    if (!res.ok) return { exists: null, ...none };
    return { exists: true, handle, ...substackProfile(await res.text()) };
  } catch {
    return { exists: null, ...none };
  }
}

serve(async (req: Request): Promise<Response> => {
  try {
    return await handle(req);
  } catch (e) {
    console.error("connect-substack failed:", e);
    return bad("Could not connect Substack. Try again.", 500);
  }
});

async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return bad("POST only", 405);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  if (!supaUrl || !anonKey) return bad("Function misconfigured, missing Supabase env.", 500);

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  const userClient = createClient(supaUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: ud, error: uErr } = await userClient.auth.getUser();
  if (uErr || !ud?.user) return bad("Sign in first.", 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }
  const workspace_id = body["workspace_id"];
  if (typeof workspace_id !== "string" || !workspace_id) return bad("workspace_id required.");
  const typed = substackHandle(typeof body["handle"] === "string" ? body["handle"] : "");
  if (!typed) return bad("Type your Substack name, like @yourname.");

  const profile = await lookup(typed);
  const name = profile.handle;
  if (profile.exists === false) {
    return bad(`We could not find @${name} on Substack. Check the name on your Substack profile.`, 404);
  }

  // Owner/admin check, plan limit and storage all happen here.
  const title = profile.name || `@${name}`;
  const importRes = await fetch(`${supaUrl}/functions/v1/import-channel-token`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: authHeader },
    body: JSON.stringify({
      workspace_id,
      provider: "substack",
      external_id: name,
      display_name: title,
      handle: `@${name}`,
      instance_url: `https://substack.com/@${name}`,
      metadata: profile.avatar ? { avatar: profile.avatar } : {},
      access_token: "one-tap",
      token_type: "none",
      scopes: [],
    }),
  });
  const saved = (await importRes.json().catch(() => ({}))) as { channel_id?: string; error?: string };
  if (!importRes.ok || !saved.channel_id) {
    return bad(saved.error ?? "Could not save the Substack channel.", importRes.ok ? 500 : importRes.status);
  }
  return Response.json({ ok: true, channel_id: saved.channel_id, title });
}
