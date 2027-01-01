// zap-report-email · the weekly Zap report as an email (docs/zap-plan.md,
// Phase 5). Pure: no Deno APIs, so it runs under Node for tests:
//   node --test supabase/functions/zap-report-email/email.test.ts
// Same look as the other Sosial emails (supabase/email-templates/build.mjs).

const INK = "#1C1A14";
const SOFT = "#55524A";
const MUTED = "#8A857A";
const LINE = "#ECE8DF";
const BG = "#F6F4EF";
const ACCENT = "#FFC62E";
const ACCENT_SOFT = "#FDF3D7";
const FONT = "Poppins,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
// SITE_URL secret (your instance address), no trailing slash.
const SITE = (Deno.env.get("SITE_URL") ?? "").trim().replace(/\/+$/, "");

export const esc = (v: unknown) =>
  String(v ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c] ?? c);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const fmt = (v: unknown) => num(v).toLocaleString("en-US");
const strs = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).slice(0, max) as string[] : []);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "7 to 13 Dec" or "29 Dec to 4 Jan". */
export function weekLabel(start: string, end: string): string {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (!a || !b) return "last week";
  const day = (m: RegExpExecArray) => Number(m[3]);
  const mon = (m: RegExpExecArray) => MONTHS[Number(m[2]) - 1] ?? "";
  return a[2] === b[2] ? `${day(a)} to ${day(b)} ${mon(b)}` : `${day(a)} ${mon(a)} to ${day(b)} ${mon(b)}`;
}

export interface ReportEmail {
  email: string;
  firstName: string | null;
  workspace: string;
  stats: Record<string, any>;
  review: Record<string, any>;
}

function money(lines: unknown): string {
  if (!Array.isArray(lines) || !lines.length) return "";
  return lines
    .map((l: any) => `${esc(String(l?.currency ?? "").toUpperCase())} ${num(l?.amount).toLocaleString("en-US", { maximumFractionDigits: 2 })}`)
    .join(" + ");
}

/** The tiles: what a busy owner looks at first. */
export function tiles(stats: Record<string, any>): { label: string; value: string; note?: string }[] {
  const z = stats.zap ?? {};
  const d = stats.derived ?? {};
  const deals = stats.deals ?? {};
  const reach = stats.reach ?? {};
  const value = [money(deals.marked_value), money(deals.order_value)].filter(Boolean).join(" + ");
  const change = d.views_change_pct;
  const out = [
    { label: "Time saved", value: `about ${num(d.hours_saved).toLocaleString("en-US")} h` },
    { label: "Replies by Zap", value: fmt(z.replies_sent) },
    { label: "Messages by Zap", value: fmt(z.dms_sent) },
    { label: "Posts by Zap", value: fmt(z.posts_scheduled) },
    { label: "Deals", value: fmt(num(deals.marked) + num(deals.orders) + num(deals.signups)), note: value || undefined },
    {
      label: "Views",
      value: fmt(reach.views),
      note: typeof change === "number" ? `${change > 0 ? "+" : ""}${change}% vs last week` : undefined,
    },
  ];
  return out;
}

function list(title: string, items: string[]): string {
  if (!items.length) return "";
  return `
<p style="margin:0 0 8px;font-family:${FONT};font-size:13px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${MUTED};">${esc(title)}</p>
<ul style="margin:0 0 22px;padding:0 0 0 20px;font-family:${FONT};font-size:15px;line-height:1.6;color:${SOFT};">
${items.map((i) => `  <li style="margin:0 0 6px;">${esc(i)}</li>`).join("\n")}
</ul>`;
}

function tileGrid(t: ReturnType<typeof tiles>): string {
  const cell = (x: { label: string; value: string; note?: string }) => `
      <td width="33%" valign="top" style="padding:6px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${ACCENT_SOFT}" style="border-radius:14px;padding:14px 14px 12px;">
          <p style="margin:0 0 4px;font-family:${FONT};font-size:12px;color:${MUTED};">${esc(x.label)}</p>
          <p style="margin:0;font-family:${FONT};font-size:20px;font-weight:800;color:${INK};">${esc(x.value)}</p>
          ${x.note ? `<p style="margin:4px 0 0;font-family:${FONT};font-size:12px;color:${SOFT};">${esc(x.note)}</p>` : ""}
        </td></tr></table>
      </td>`;
  const rows: string[] = [];
  for (let i = 0; i < t.length; i += 3) rows.push(`    <tr>${t.slice(i, i + 3).map(cell).join("")}\n    </tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 -6px 22px;">\n${rows.join("\n")}\n</table>`;
}

export function reportSubject(stats: Record<string, any>): string {
  const w = stats.week ?? {};
  return `Your Zap week, ${weekLabel(String(w.start ?? ""), String(w.end ?? ""))}`;
}

export function reportHtml(v: ReportEmail): string {
  const w = v.stats.week ?? {};
  const label = weekLabel(String(w.start ?? ""), String(w.end ?? ""));
  const headline = String(v.review.headline ?? "").trim() || "Your weekly report is ready.";
  const top = Array.isArray(v.stats.top) ? v.stats.top[0] : null;
  const followers = v.stats.reach?.followers;
  const hello = v.firstName ? `Hi ${esc(v.firstName)}, here is` : "Here is";
  const topBox = top && String(top.text ?? "").trim()
    ? `
<p style="margin:0 0 8px;font-family:${FONT};font-size:13px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${MUTED};">Best post</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;"><tr><td style="border:1px solid ${LINE};border-radius:14px;padding:14px 16px;font-family:${FONT};font-size:14px;line-height:1.55;color:${SOFT};">
  ${esc(String(top.text).slice(0, 200))}
  <br><span style="font-size:12px;color:${MUTED};">${esc(top.provider)} &middot; ${fmt(top.views)} views &middot; ${fmt(top.engagement)} likes, comments and shares${top.url && /^https:\/\//.test(String(top.url)) ? ` &middot; <a href="${esc(top.url)}" style="color:${SOFT};">open</a>` : ""}</span>
</td></tr></table>`
    : "";
  const followerLine = followers && num(followers.channels) > 0
    ? `<p style="margin:0 0 22px;font-family:${FONT};font-size:14px;line-height:1.6;color:${SOFT};">Followers: ${fmt(followers.now)} (${num(followers.change) >= 0 ? "+" : ""}${fmt(followers.change)} this week).</p>`
    : "";
  // Each YouTube channel on its own line, never added to the numbers above.
  const youtube = (Array.isArray(v.stats.youtube) ? v.stats.youtube : []).slice(0, 5)
    .map((y: any) => `<b>${esc(y.name)}</b>: ${fmt(y.views)} views on ${fmt(y.videos)} ${num(y.videos) === 1 ? "video" : "videos"} from last week${y.subscribers == null ? "" : `, ${fmt(y.subscribers)} subscribers`}`);
  const youtubeLine = youtube.length
    ? `<p style="margin:0 0 22px;font-family:${FONT};font-size:14px;line-height:1.6;color:${SOFT};">On YouTube, not counted above:<br>${youtube.join("<br>")}</p>`
    : "";
  const waiting = num(v.stats.zap?.waiting_now);
  const waitingLine = waiting > 0
    ? `<p style="margin:0 0 22px;font-family:${FONT};font-size:14px;line-height:1.6;color:${SOFT};"><b>${fmt(waiting)} ${waiting === 1 ? "thing is" : "things are"} waiting for your OK</b> in Zap.</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(headline)}</title>
<style>@media (max-width:620px){ .card{padding:30px 18px !important;} .h1{font-size:23px !important;} }</style>
</head>
<body style="margin:0;padding:0;background:${BG};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BG};font-size:1px;line-height:1px;">${esc(headline)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BG}" style="background:${BG};">
  <tr><td align="center" style="padding:36px 16px 40px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
      <tr><td style="padding:0 4px 20px;font-family:${FONT};font-size:20px;font-weight:800;letter-spacing:-0.4px;color:${INK};">
        <a href="${SITE}" target="_blank" style="color:${INK};text-decoration:none;">Sosial</a>
      </td></tr>
      <tr><td bgcolor="#FFFFFF" style="background:#FFFFFF;border:1px solid ${LINE};border-radius:20px;overflow:hidden;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td height="6" bgcolor="${ACCENT}" style="background:${ACCENT};font-size:0;line-height:0;">&nbsp;</td></tr>
          <tr><td class="card" style="padding:38px 36px 32px;">
            <p style="margin:0 0 10px;font-family:${FONT};font-size:12px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#B07D00;">Zap weekly report &middot; ${esc(label)}</p>
            <h1 class="h1" style="margin:0 0 12px;font-family:${FONT};font-size:26px;line-height:1.25;font-weight:800;letter-spacing:-0.5px;color:${INK};">${esc(headline)}</h1>
            <p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:1.6;color:${SOFT};">${hello} what Zap did for ${esc(v.workspace)} last week.</p>
${tileGrid(tiles(v.stats))}
${waitingLine}
${list("What worked", strs(v.review.worked, 3))}
${list("Keep an eye on", strs(v.review.watch, 2))}
${list("Next week", strs(v.review.next_week, 3))}
${topBox}
${followerLine}
${youtubeLine}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 26px;">
  <tr><td align="center" bgcolor="${ACCENT}" style="border-radius:12px;">
    <a href="${SITE}/zap?tab=report" target="_blank" style="display:inline-block;padding:15px 30px;font-family:${FONT};font-size:16px;font-weight:700;line-height:1;color:${INK};text-decoration:none;border-radius:12px;">Open the full report&nbsp;&rarr;</a>
  </td></tr>
</table>
<p style="margin:0;border-top:1px solid ${LINE};padding-top:18px;font-family:${FONT};font-size:12.5px;line-height:1.6;color:${MUTED};">Time saved is an estimate: about 2 minutes a reply, 3 a message, 20 a post and 10 a rule. Deals are conversations you marked as a deal, paid shop orders and form sign-ups.</p>
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:22px 6px 0;font-family:${FONT};font-size:12px;line-height:1.7;color:${MUTED};">
        You get this because you own or manage ${esc(v.workspace)} on Sosial (${esc(v.email)}) and Zap is on.<br>
        Don't want this email? <a href="${SITE}/zap?tab=setup" style="color:${SOFT};text-decoration:underline;">Turn it off in Zap setup</a>.
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>
`;
}
