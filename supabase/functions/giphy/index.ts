// giphy — GIPHY stickers for link pages (any signed-in member).
//
// The GIPHY API key lives in Supabase secrets (GIPHY_API_KEY), never shipped
// to clients, and the same endpoint serves web (CORS) and mobile.
//
// POST { q?: string }
//   -> 200 { stickers: [{ id, url, preview, title }] }
//   -> 200 { stickers: [], error } when the key is missing or GIPHY refuses.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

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
  const apiKey = Deno.env.get("GIPHY_API_KEY") ?? "";
  if (!supaUrl || !anonKey) return bad("Function misconfigured.", 500);
  if (!apiKey) {
    return Response.json(
      { stickers: [], error: "GIPHY is not set up yet. Add a GIPHY_API_KEY to the server secrets." },
      { headers: CORS },
    );
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  try {
    const me = await fetch(`${supaUrl}/auth/v1/user`, {
      headers: { Authorization: authHeader, apikey: anonKey },
    });
    if (!me.ok) return bad("Sign in first.", 401);
  } catch {
    return bad("Sign in first.", 401);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }
  const q = typeof body["q"] === "string" ? body["q"].trim().slice(0, 80) : "";

  const params = new URLSearchParams({
    api_key: apiKey,
    limit: "24",
    rating: "pg-13",
    lang: "en",
  });
  if (q) params.set("q", q);
  const endpoint = q ? "search" : "trending";

  try {
    const r = await fetch(`https://api.giphy.com/v1/stickers/${endpoint}?${params}`);
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      return Response.json(
        { stickers: [], error: `GIPHY refused the search (HTTP ${r.status}).` },
        { headers: CORS },
      );
    }
    const stickers = ((j?.data ?? []) as any[])
      .map((g: any) => {
        const im = g?.images ?? {};
        const full = im.fixed_width?.url ?? im.downsized_medium?.url ?? im.original?.url;
        const preview = im.fixed_width_small?.url ?? im.fixed_width?.url ?? full;
        return {
          id: String(g?.id ?? ""),
          url: String(full ?? ""),
          preview: String(preview ?? ""),
          title: String(g?.title ?? ""),
        };
      })
      .filter((s) => s.id && /^https:\/\/[a-z0-9.-]*giphy\.com\/.+\.(gif|webp)$/i.test(s.url));
    return Response.json({ stickers }, { headers: CORS });
  } catch (e) {
    return Response.json(
      { stickers: [], error: e instanceof Error ? e.message : "Could not reach GIPHY." },
      { headers: CORS },
    );
  }
});
