// Channel connect funnel (p244 connect_events), logged from edge functions.
//
// Calls log_connect_event() with the caller's own JWT, so the row belongs to
// the signed-in user and never to a body-supplied id. The client is read from
// supabase-js's x-client-info header: the web server sends supabase-ssr (or
// supabase-js-node), the phone app supabase-js-react-native.
//
// Best effort: a logging failure never changes the function's answer.

export type ConnectKind = "start" | "blocked" | "cancel" | "error" | "pick" | "ok";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function clientOf(req: Request): string | null {
  const info = (req.headers.get("x-client-info") ?? "").toLowerCase();
  if (!info) return null;
  if (info.includes("react-native")) return "mobile";
  if (info.includes("ssr") || info.includes("node")) return "web";
  return info.split(/[\/\s]/)[0].slice(0, 40) || null;
}

export async function logConnect(
  req: Request,
  ev: { provider: string; kind: ConnectKind; detail?: string | null; workspace_id?: string | null },
): Promise<void> {
  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  const auth = req.headers.get("Authorization") ?? "";
  if (!supaUrl || !anonKey || !auth.toLowerCase().startsWith("bearer ")) return;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2500);
  try {
    await fetch(`${supaUrl}/rest/v1/rpc/log_connect_event`, {
      method: "POST",
      headers: { Authorization: auth, apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_provider: (ev.provider || "?").slice(0, 30),
        p_kind: ev.kind,
        p_detail: ev.detail ? ev.detail.slice(0, 300) : null,
        p_workspace_id: ev.workspace_id && UUID.test(ev.workspace_id) ? ev.workspace_id : null,
        p_client: clientOf(req),
      }),
      signal: ctl.signal,
    });
  } catch {
    /* analytics only */
  } finally {
    clearTimeout(timer);
  }
}
