// li-pages · LinkedIn Company Page picker for the web app
//
// LinkedIn posts go out as the member or as a Company Page they administer
// (the worker reads metadata.liOrgId). The channel's token lives in Vault, so
// the browser can't call LinkedIn itself: this function lists the member's
// admin Pages and saves the pick, authorized by the caller's JWT and their
// workspace role. Mobile keeps its own on-device picker (src/utils/liAuth.ts).
//
// Needs the Community Management API scopes: rw_organization_admin (list the
// Pages) and w_organization_social (post as one).
//
// POST { workspace_id, action, channel_id?, org_id?, org_name?, org_logo? }
//   action 'list' → { pages:[{id,name,logo}], org_id, org_name, channel_id }
//   action 'set'  → { ok:true, org_id, org_name, channel_id }  (org_id '' = post as yourself)
// 401 unauthenticated · 403 not owner/admin · 404 no channel · 409 reconnect
//
// The pay as you go API calls this with the service key (the web server has
// already checked the API key and the account): channel_id is then required,
// and 'set' takes only a Page the member administers right now (422 if not).

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

const LI_API = "https://api.linkedin.com";
// LinkedIn only serves released, not-yet-retired versions (~1 year each) and
// answers others with 426 "Requested version … is not active". liFetch tries
// this month first and walks back month by month, then keeps what worked.
// Same logic as src/utils/liVersion.ts and apps/worker/src/liVersion.ts.
// The version the Sosial LinkedIn app's products are on (portal: 202505).
const PREFERRED = (Deno.env.get("LI_VERSION") ?? "202505").trim();
let activeVersion: string | null = null;

function liVersionCandidates(now = new Date()): string[] {
  const out: string[] = PREFERRED ? [PREFERRED] : [];
  for (let i = 0; i < 24; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const v = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    if (v !== PREFERRED) out.push(v);
  }
  return out;
}

async function isVersionRejected(r: Response): Promise<boolean> {
  if (r.status !== 426 && r.status !== 400) return false;
  try {
    const t = await r.clone().text();
    return /NONEXISTENT_VERSION|VERSION_MISSING|version\s+\S*\s*is not active|not an active version/i.test(t);
  } catch {
    return false;
  }
}

async function liFetch(url: string, token: string): Promise<Response> {
  const tryList = activeVersion ? [activeVersion] : liVersionCandidates();
  let last: Response | null = null;
  for (const v of tryList) {
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, "LinkedIn-Version": v, "X-Restli-Protocol-Version": "2.0.0" },
    });
    if (await isVersionRejected(r)) {
      last = r;
      continue;
    }
    activeVersion = v;
    return r;
  }
  if (activeVersion && tryList.length === 1) {
    activeVersion = null;
    return liFetch(url, token);
  }
  return last as Response;
}

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status, headers: CORS });
}

interface ChRow {
  id: string;
  external_id: string;
  workspace_id: string;
  metadata: Record<string, unknown> | null;
}

interface Page {
  id: string;
  name: string;
  logo: string;
}

/** Organization ids the member is an approved ADMINISTRATOR of. */
async function adminOrgIds(token: string): Promise<{ ids?: string[]; status?: number; error?: string }> {
  // Current endpoint first, the older entity ACLs as a fallback.
  const tries: { url: string; field: string }[] = [
    { url: `${LI_API}/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100`, field: "organization" },
    {
      url: `${LI_API}/rest/organizationalEntityAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100`,
      field: "organizationalTarget",
    },
  ];
  let last: { status?: number; error?: string } = {};
  for (const t of tries) {
    const r = await liFetch(t.url, token);
    const j: any = await r.json().catch(() => ({}));
    if (r.ok) {
      const urns: string[] = (Array.isArray(j?.elements) ? j.elements : [])
        .map((e: any) => String(e?.[t.field] ?? ""))
        .filter((u: string) => u.startsWith("urn:li:organization:"));
      return { ids: [...new Set(urns.map((u) => u.split(":").pop() ?? ""))].filter(Boolean).slice(0, 50) };
    }
    last = { status: r.status, error: String(j?.message ?? `HTTP ${r.status}`) };
    if (r.status === 401) break; // token problem: no point trying the other endpoint
  }
  return last;
}

/** Readable name from an organization record (localizedName, then the
 *  localized name map, then the vanity slug). */
function orgName(o: any, id: string): string {
  const loc = o?.name?.localized;
  const fromMap = loc && typeof loc === "object" ? Object.values(loc).find((v) => typeof v === "string" && v) : "";
  return String(o?.localizedName || fromMap || o?.vanityName || `Page ${id}`);
}

/** Names for the admin Pages. One organizationsLookup batch first; any id it
 *  misses gets a plain /organizations/{id} read. (LinkedIn answers 400
 *  "projection parameter is not allowed" on these endpoints now, so no
 *  projection.) */
async function orgPages(token: string, ids: string[]): Promise<Page[]> {
  const found = new Map<string, Page>();
  try {
    const r = await liFetch(`${LI_API}/rest/organizationsLookup?ids=List(${ids.join(",")})`, token);
    const j: any = await r.json().catch(() => ({}));
    for (const [k, o] of Object.entries(j?.results ?? {})) {
      const id = String((o as any)?.id ?? k);
      found.set(id, { id, name: orgName(o, id), logo: "" });
    }
  } catch { /* fall through to single reads */ }
  return Promise.all(
    ids.map(async (id) => {
      const hit = found.get(id);
      if (hit && !hit.name.startsWith("Page ")) return hit;
      try {
        const r = await liFetch(`${LI_API}/rest/organizations/${id}`, token);
        const j: any = await r.json().catch(() => ({}));
        return { id, name: r.ok ? orgName(j, id) : `Page ${id}`, logo: "" };
      } catch {
        return { id, name: `Page ${id}`, logo: "" };
      }
    }),
  );
}

/** The member's admin Pages, read live with the channel's own login. */
async function loadPages(admin: any, channelId: string): Promise<Page[] | Response> {
  const { data: tok } = await admin
    .from("channel_tokens")
    .select("access_token_secret_id, expires_at")
    .eq("channel_id", channelId)
    .maybeSingle();
  const tk = tok as { access_token_secret_id?: string; expires_at?: string | null } | null;
  if (!tk?.access_token_secret_id) return bad("LinkedIn is not fully connected, reconnect it.", 409);
  if (tk.expires_at && new Date(tk.expires_at).getTime() <= Date.now()) {
    return bad("Your LinkedIn login expired, reconnect LinkedIn.", 409);
  }
  const { data: secret } = await admin.rpc("vault_read_secret", { secret_id: tk.access_token_secret_id });
  const token = typeof secret === "string" ? secret : "";
  if (!token) return bad("LinkedIn is not fully connected, reconnect it.", 409);

  const res = await adminOrgIds(token);
  if (!res.ids) {
    if (res.status === 401) return bad("Your LinkedIn login expired, reconnect LinkedIn.", 409);
    if (res.status === 403) {
      return bad(
        "LinkedIn did not allow listing your Pages. Reconnect LinkedIn so Sosial gets the Page permission (rw_organization_admin).",
        409,
      );
    }
    return bad(`LinkedIn refused the Page list (${res.error ?? "unknown error"}).`, 502);
  }
  const pages = res.ids.length ? await orgPages(token, res.ids) : [];
  pages.sort((a, b) => a.name.localeCompare(b.name));
  return pages;
}

async function handle(req: Request): Promise<Response> {
  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SB_PUBLISHABLE_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  if (!supaUrl || !anonKey || !serviceKey) return bad("Function misconfigured, missing Supabase env.", 500);

  // Caller identity from their own JWT (never trust a body user_id).
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  const internal = Boolean(serviceKey) && authHeader === `Bearer ${serviceKey}`;
  let userId = "";
  if (!internal) {
    const userClient = createClient(supaUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: ud, error: uErr } = await userClient.auth.getUser();
    if (uErr || !ud?.user) return bad("Sign in first.", 401);
    userId = ud.user.id;
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }
  const workspace_id = body["workspace_id"];
  const action = body["action"];
  if (typeof workspace_id !== "string" || !workspace_id) return bad("workspace_id required.");
  if (action !== "list" && action !== "set") return bad("Unknown action.");

  const admin = createClient(supaUrl, serviceKey);

  // Role gate: owners and admins only (the service client bypasses RLS, so
  // this check is the whole authorization).
  if (!internal) {
    const { data: mem } = await admin
      .from("workspace_members")
      .select("id, role")
      .eq("workspace_id", workspace_id)
      .eq("user_id", userId)
      .eq("status", "active")
      .maybeSingle();
    const role = (mem as { role?: string } | null)?.role;
    if (!mem || (role !== "owner" && role !== "admin")) {
      return bad("Only owners and admins can choose the LinkedIn Page.", 403);
    }
  }

  const channel_id = body["channel_id"];
  // Without an id the newest account is used, which could be another customer's.
  if (internal && (typeof channel_id !== "string" || !channel_id)) return bad("channel_id required.");
  let q = admin
    .from("connected_channels")
    .select("id, external_id, workspace_id, metadata")
    .eq("workspace_id", workspace_id)
    .eq("provider", "linkedin");
  q = typeof channel_id === "string" && channel_id ? q.eq("id", channel_id) : q.eq("status", "connected");
  const { data: ch, error: chErr } = await q.order("connected_at", { ascending: false }).limit(1).maybeSingle();
  if (chErr) return bad("Could not read the channel.", 500);
  if (!ch) return bad("Connect LinkedIn first.", 404);
  const row = ch as unknown as ChRow;
  const md = (row.metadata ?? {}) as Record<string, unknown>;
  const curId = typeof md.liOrgId === "string" ? md.liOrgId : "";
  const curName = typeof md.liOrgName === "string" ? md.liOrgName : "";

  if (action === "set") {
    const org_id = typeof body["org_id"] === "string" ? (body["org_id"] as string).trim() : "";
    if (org_id && !/^\d+$/.test(org_id)) return bad("That is not a LinkedIn Page id.");
    let org_name = typeof body["org_name"] === "string" ? (body["org_name"] as string).slice(0, 120) : "";
    let latest = md;
    if (internal && org_id) {
      const pages = await loadPages(admin, row.id);
      if (pages instanceof Response) return pages;
      const page = pages.find((p) => p.id === org_id);
      if (!page) return bad("This LinkedIn account does not manage that Page.", 422);
      org_name = page.name.slice(0, 120);
      // The worker may have saved something while LinkedIn answered.
      const { data: again } = await admin.from("connected_channels").select("metadata").eq("id", row.id).maybeSingle();
      latest = (again as { metadata?: Record<string, unknown> | null } | null)?.metadata ?? md;
    }
    const org_logo = typeof body["org_logo"] === "string" ? (body["org_logo"] as string).slice(0, 1000) : "";
    const next: Record<string, unknown> = { ...latest };
    if (org_id) {
      next.liOrgId = org_id;
      next.liOrgName = org_name;
      if (org_logo) next.liOrgLogo = org_logo;
      else delete next.liOrgLogo;
    } else {
      delete next.liOrgId;
      delete next.liOrgName;
      delete next.liOrgLogo;
    }
    const { error: upErr } = await admin
      .from("connected_channels")
      .update({ metadata: next as never })
      .eq("id", row.id);
    if (upErr) return bad("Could not save the Page.", 500);
    return Response.json({ ok: true, org_id, org_name, channel_id: row.id }, { headers: CORS });
  }

  // action === 'list'
  const pages = await loadPages(admin, row.id);
  if (pages instanceof Response) return pages;
  // A Page picked while names were failing was saved as "Page <id>": fix it.
  let orgName = curName;
  const cur = pages.find((p) => p.id === curId);
  if (cur && cur.name !== curName && !cur.name.startsWith("Page ")) {
    orgName = cur.name;
    await admin.from("connected_channels").update({ metadata: { ...md, liOrgName: orgName } as never }).eq("id", row.id);
  }
  return Response.json({ pages, org_id: curId, org_name: orgName, channel_id: row.id }, { headers: CORS });
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return bad("POST only", 405);
  try {
    return await handle(req);
  } catch (e) {
    console.error("li-pages failed:", e);
    return bad(`Could not load your LinkedIn Pages: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
});
