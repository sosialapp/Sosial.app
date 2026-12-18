// zap-report-email · emails one weekly Zap report (docs/zap-plan.md, Phase 5).
// Called by the worker (apps/worker/src/zap.ts, handleZapReport) right after
// the report is saved, never by a browser.
//
// POST (Authorization: Bearer <INBOX_COPILOT_TOKEN or the service role key>)
//   { report_id } → { ok, sent, to }
//
// Sender: EMAIL_FROM (see _shared/email.ts).
// Recipients: zap_report_recipients() (owners and admins, unless the email
// is switched off in Zap setup). Sent once: emailed_at is set after a send,
// and a report that has it is skipped.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { sendEmail } from "../_shared/email.ts";
import { reportHtml, reportSubject } from "./email.ts";


function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(req: Request): boolean {
  const header = req.headers.get("Authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  return [Deno.env.get("INBOX_COPILOT_TOKEN") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""]
    .some((secret) => sameSecret(token, secret));
}

serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  if (!authorized(req)) return json({ ok: false, error: "Not allowed." }, 401);
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) return json({ ok: false, error: "Function misconfigured." }, 500);

  let reportId = "";
  try {
    reportId = String((await req.json())?.report_id ?? "");
  } catch {
    return json({ ok: false, error: "Body must be JSON." }, 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) return json({ ok: false, error: "report_id is required." }, 400);

  const sb = createClient(url, key, { auth: { persistSession: false } });
  const { data: report, error } = await sb
    .from("zap_reports")
    .select("id, workspace_id, stats, review, emailed_at, workspaces(name)")
    .eq("id", reportId)
    .maybeSingle();
  if (error || !report) return json({ ok: false, error: "Report not found." }, 404);
  if (report.emailed_at) return json({ ok: true, sent: 0, skipped: "already emailed" });

  const { data: people, error: pe } = await sb.rpc("zap_report_recipients", { p_report_id: reportId });
  if (pe) return json({ ok: false, error: pe.message.slice(0, 200) }, 500);
  // deno-lint-ignore no-explicit-any
  const workspace = String((report as any).workspaces?.name ?? "your workspace");
  const subject = reportSubject(report.stats ?? {});
  let sent = 0;
  for (const p of (people ?? []) as { email: string; first_name: string | null }[]) {
    const ok = await sendEmail({
      to: p.email,
      subject,
      html: reportHtml({ email: p.email, firstName: p.first_name, workspace, stats: report.stats ?? {}, review: report.review ?? {} }),
    });
    if (ok) sent += 1;
  }
  if (sent > 0) await sb.from("zap_reports").update({ emailed_at: new Date().toISOString() }).eq("id", reportId);
  return json({ ok: true, sent, to: (people ?? []).length });
});
