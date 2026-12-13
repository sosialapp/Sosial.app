// report-cleanup · purge solved support tickets after their text is kept 30 days.
//
// Attachments are deleted the moment a ticket is resolved or closed by the
// p222 trigger and report-media-purge. This daily job is the safety net: it
// removes any attachment still named on a solved ticket, then deletes the
// ticket itself 30 days after its last update. Only the paths named on that
// ticket are removed, never the user's whole prefix, so another open ticket's
// files cannot be swept by mistake.
//
// Auth: same shared token as dormancy-sweep (DORMANCY_TOKEN secret).

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const AFTER_DAYS = 30;
const BUCKET = "report-media";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey",
};

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status, headers: CORS });
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return bad("POST only", 405);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? Deno.env.get("SB_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SB_SECRET_KEY") ?? "";
  if (!supaUrl || !serviceKey) return bad("Function misconfigured.", 500);

  const dormancyToken = Deno.env.get("DORMANCY_TOKEN") ?? "";
  const auth = req.headers.get("Authorization") ?? "";
  if (!dormancyToken || auth !== `Bearer ${dormancyToken}`) return bad("Unauthorized.", 401);

  const admin = createClient(supaUrl, serviceKey);
  const cutoff = new Date(Date.now() - AFTER_DAYS * 24 * 3600 * 1000).toISOString();

  const { data: rows, error } = await admin
    .from("reports")
    .select("id, attachments, updated_at")
    .in("status", ["resolved", "closed"]);
  if (error) return bad(error.message, 500);

  let purged = 0;
  const errors: string[] = [];
  for (const row of (rows ?? []) as { id: string; attachments: unknown; updated_at: string }[]) {
    const names = (Array.isArray(row.attachments) ? row.attachments : []).filter(
      (n): n is string => typeof n === "string" && n.length > 0,
    );
    if (names.length) {
      const { error: rmErr } = await admin.storage.from(BUCKET).remove(names);
      if (rmErr) {
        errors.push(`${row.id}: ${rmErr.message}`);
      } else {
        const { error: upErr } = await admin.from("reports").update({ attachments: [] }).eq("id", row.id);
        if (upErr) errors.push(`${row.id}: ${upErr.message}`);
      }
    }
    if (Date.parse(row.updated_at) < Date.parse(cutoff)) {
      const { error: delErr } = await admin.from("reports").delete().eq("id", row.id);
      if (delErr) errors.push(`${row.id}: ${delErr.message}`);
      else purged += 1;
    }
  }

  return Response.json({ ok: errors.length === 0, purged, errors }, { headers: CORS });
});
