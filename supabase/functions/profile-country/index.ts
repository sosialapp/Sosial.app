// profile-country · record the country a mobile user signs in from
//
// When Cloudflare sits in front of your Supabase API it stamps every request with
// CF-IPCountry. The app calls this once a day after sign-in; we read that
// header (never a value the client sends) and store it through
// set_my_country(), which only ever updates the caller's own profile.
// The web app records the same thing from its own request headers.
//
// POST {} → 200 { country: "MY" | null } · 401 signed out

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405, headers: CORS });

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const auth = req.headers.get("Authorization") ?? "";
  if (!supaUrl || !anonKey) return Response.json({ country: null }, { headers: CORS });
  if (!auth.toLowerCase().startsWith("bearer ")) {
    return Response.json({ error: "Sign in first." }, { status: 401, headers: CORS });
  }

  const raw = (req.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
  const country = /^[A-Z]{2}$/.test(raw) && raw !== "XX" && raw !== "T1" ? raw : null;
  if (!country) return Response.json({ country: null }, { headers: CORS });

  // The caller's own JWT: the RPC resolves auth.uid() from it, so nobody can
  // write another user's row.
  const r = await fetch(`${supaUrl}/rest/v1/rpc/set_my_country`, {
    method: "POST",
    headers: { Authorization: auth, apikey: anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ p_country: country }),
  }).catch(() => null);
  if (r && r.status === 401) return Response.json({ error: "Sign in first." }, { status: 401, headers: CORS });
  return Response.json({ country: r?.ok ? country : null }, { headers: CORS });
});
