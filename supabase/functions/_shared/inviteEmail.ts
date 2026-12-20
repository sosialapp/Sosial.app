// Team invite email: written as a personal note from the inviter, not a
// newsletter. Gmail files designed, generic mail (preheader spacer tricks,
// web fonts, hero images, "your team is waiting") under Promotions; a short
// message that names who invited you to which team, with a plain-text part
// and Reply-To set to that person, reads as an update.

export type InviteEmailInput = {
  inviterName: string;
  teamName: string;
  role: string;
  link: string;
  /** Days until the invite expires, when known. */
  expiresInDays?: number;
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Names arrive from user profiles: keep them one short line. */
const clean = (s: string, fallback: string) => {
  const t = s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return t || fallback;
};

export function inviteEmail(input: InviteEmailInput): { subject: string; html: string; text: string } {
  const inviter = clean(input.inviterName, "A teammate");
  const team = clean(input.teamName, "their team");
  const role = input.role === "admin" ? "an admin" : "a member";
  const days = input.expiresInDays && input.expiresInDays > 0 ? Math.round(input.expiresInDays) : 0;
  const expiry = days ? `The invite expires in ${days} day${days === 1 ? "" : "s"}.` : "";

  const subject = `${inviter} invited you to ${team} on Sosial`;

  const text = [
    "Hi,",
    "",
    `${inviter} invited you to join ${team} on Sosial as ${role}.`,
    "",
    "Accept the invite:",
    input.link,
    "",
    [expiry, "If you weren't expecting this, you can ignore this email."].filter(Boolean).join(" "),
    "",
    `You can reply to this email to reach ${inviter}.`,
  ].join("\n");

  const p = "margin:0 0 16px;font-size:15px;line-height:1.55;color:#1f1f1f;";
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 16px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;">
<div style="max-width:520px;margin:0 auto;">
<p style="${p}">Hi,</p>
<p style="${p}"><strong>${esc(inviter)}</strong> invited you to join <strong>${esc(team)}</strong> on Sosial as ${role}.</p>
<p style="margin:0 0 20px;"><a href="${esc(input.link)}" style="display:inline-block;padding:10px 18px;border-radius:6px;background:#1f1f1f;color:#ffffff;font-size:15px;text-decoration:none;">Accept the invite</a></p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#555;">Or open this link: <a href="${esc(input.link)}" style="color:#555;word-break:break-all;">${esc(input.link)}</a></p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#555;">${esc([expiry, "If you weren't expecting this, you can ignore this email."].filter(Boolean).join(" "))} You can reply to this email to reach ${esc(inviter)}.</p>
</div>
</body></html>`;

  return { subject, html, text };
}
