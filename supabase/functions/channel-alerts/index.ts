// channel-alerts · daily reconnect reminders (p164).
//
// POST {} with the cron bearer (DORMANCY_TOKEN), once a day:
//   - a login that stops renewing within 7 days: bell + push to owners/admins
//   - within 1 day: bell + push again, plus one email
//   - a channel dead for 12 h+ that nobody reconnected: one email per outage
// Every alert is recorded in channel_alerts_sent, so a re-run never repeats it.
// -> { ok, bell, emails, checked }

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { channelAlertHtml } from "./email.ts";

const NAMES: Record<string, string> = {
  x: "X", instagram: "Instagram", threads: "Threads", bluesky: "Bluesky", facebook: "Facebook",
  tiktok: "TikTok", youtube: "YouTube", linkedin: "LinkedIn", pinterest: "Pinterest",
  mastodon: "Mastodon", telegram: "Telegram", discord: "Discord", wordpress: "WordPress",
  devto: "DEV", hashnode: "Hashnode", ghost: "Ghost", vk: "VK", gmb: "Google Business",
};
const label = (p: string) => NAMES[p] ?? p.charAt(0).toUpperCase() + p.slice(1);

interface Due {
  channel_id: string;
  workspace_id: string;
  provider: string;
  display_name: string | null;
  kind: "expiring_7d" | "expiring_1d" | "dead_email";
  ref_at: string;
  reason: string | null;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Sender for Resend: an address on a domain you verified there, e.g. "Sosial <alerts@example.com>". */
const FROM = Deno.env.get("EMAIL_FROM") ?? "";
const SITE = (Deno.env.get("SITE_URL") ?? "").replace(/\/+$/, "");

async function sendEmail(key: string, to: string, subject: string, html: string): Promise<boolean> {
  if (!key || !FROM || !SITE) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, to: [to], subject, html }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) console.error("[channel-alerts] email failed", r.status, (await r.text()).slice(0, 200));
    return r.ok;
  } catch (e) {
    console.error("[channel-alerts] email failed", e instanceof Error ? e.message : e);
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only." }, 405);
  const token = Deno.env.get("DORMANCY_TOKEN") ?? "";
  if (!token || req.headers.get("Authorization") !== `Bearer ${token}`) return json({ error: "Unauthorized." }, 401);
  const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";

  const { data, error } = await admin.rpc("channel_alerts_due");
  if (error) return json({ error: error.message }, 500);
  const due = (data ?? []) as Due[];
  let bell = 0;
  let emails = 0;

  for (const d of due) {
    const net = label(d.provider);
    const who = d.display_name ? `${net} (${d.display_name})` : net;
    const { data: rec } = await admin.rpc("channel_alert_recipients", { p_ws: d.workspace_id });
    const recipients = (rec ?? []) as { user_id: string; email: string }[];

    if (d.kind === "expiring_7d" || d.kind === "expiring_1d") {
      const days = Math.max(1, Math.ceil((Date.parse(d.ref_at) - Date.now()) / 86_400_000));
      const when = days <= 1 ? "tomorrow" : `in ${days} days`;
      const title = `Reconnect ${net} ${when}`;
      const body = `${who} can't renew its login after ${when === "tomorrow" ? "tomorrow" : "that"}. Reconnect it to keep scheduled posts going.`;
      // Bell row per owner/admin; the notif_push trigger sends the phone push.
      const rows = recipients.map((r) => ({
        workspace_id: d.workspace_id,
        user_id: r.user_id,
        kind: "channel_expiring",
        title,
        body,
        href: `/channels?expiring=${d.channel_id}`,
      }));
      if (rows.length) {
        const { error: nErr } = await admin.from("notifications").insert(rows);
        if (nErr) console.error("[channel-alerts] bell failed", nErr.message);
        else bell += rows.length;
      }
      // Email only on the last day: the 7-day heads-up is bell + push.
      if (d.kind === "expiring_1d") {
        for (const r of recipients) {
          const ok = await sendEmail(resendKey, r.email, `Reconnect ${net} in Sosial by tomorrow`, channelAlertHtml({
            site: SITE,
            email: r.email,
            preheader: `${who} needs a quick reconnect to keep posting.`,
            headline: `${net} needs a quick reconnect`,
            p1: `${who} can only renew its login until tomorrow. After that, posts scheduled to it will fail.`,
            p2: `Open Sosial, go to Channels, and reconnect ${net}. It takes about 30 seconds and your scheduled posts stay as they are.`,
          }));
          if (ok) emails++;
        }
      }
    } else {
      for (const r of recipients) {
        const ok = await sendEmail(resendKey, r.email, `${net} stopped posting in Sosial`, channelAlertHtml({
          site: SITE,
          email: r.email,
          preheader: `Reconnect ${who} so your scheduled posts go out again.`,
          headline: `${net} stopped working`,
          p1: `Sosial can't post to ${who} anymore${d.reason ? `: ${d.reason.slice(0, 160)}` : "; its login expired or was revoked"}.`,
          p2: `Posts scheduled to it won't go out until you reconnect it in Channels. Everything else keeps working.`,
        }));
        if (ok) emails++;
      }
    }

    await admin.from("channel_alerts_sent").insert({ channel_id: d.channel_id, kind: d.kind, ref_at: d.ref_at });
  }

  return json({ ok: true, checked: due.length, bell, emails });
});
