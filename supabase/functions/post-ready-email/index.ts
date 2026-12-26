// post-ready-email · "Time to post on Substack", for people without the phone
// app (p349). Called once by mark_target_ready through pg_net with the shared
// DORMANCY_TOKEN bearer.
//
// POST { notification_id } → { ok, sent }
//
// Secrets: SITE_URL (your instance address) and a sender (see _shared/email.ts).
// Without them no email goes out; the reminder still shows in the app.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { sendEmail } from "../_shared/email.ts";
import { postReadyHtml } from "./email.ts";

const SITE = (Deno.env.get("SITE_URL") ?? "").trim().replace(/\/+$/, "");
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only." }, 405);
  const token = Deno.env.get("DORMANCY_TOKEN") ?? "";
  if (!token || req.headers.get("Authorization") !== `Bearer ${token}`) return json({ error: "Unauthorized." }, 401);
  const { notification_id: id } = (await req.json().catch(() => ({}))) as { notification_id?: unknown };
  if (typeof id !== "string" || !id) return json({ error: "notification_id required." }, 400);
  if (!SITE) return json({ ok: true, sent: false });

  const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const { data } = await admin
    .from("notifications")
    .select("user_id, title, body, href, read_at")
    .eq("id", id)
    .eq("kind", "target_ready")
    .maybeSingle();
  const note = data as { user_id: string; title: string; body: string; href: string | null; read_at: string | null } | null;
  // Already done in the meantime: no email.
  if (!note || note.read_at) return json({ ok: true, sent: false });
  // "Post alerts" switched off in the profile covers this reminder's email.
  const { data: prof } = await admin.from("profiles").select("notif_posts").eq("id", note.user_id).maybeSingle();
  if ((prof as { notif_posts?: boolean } | null)?.notif_posts === false) return json({ ok: true, sent: false });
  const { data: u } = await admin.auth.admin.getUserById(note.user_id);
  const to = u?.user?.email ?? "";
  if (!to) return json({ ok: true, sent: false });

  const sent = await sendEmail({
    to,
    subject: note.title,
    html: postReadyHtml({ title: note.title, text: note.body, href: `${SITE}${note.href ?? "/post?filter=queue"}` }),
  });
  return json({ ok: true, sent });
});
