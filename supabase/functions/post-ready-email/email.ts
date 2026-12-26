// The "your post is ready" email. Pure: no network, so a test can use it.

const esc = (v: string) =>
  v.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c] ?? c);

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

export function postReadyHtml(v: { title: string; text: string; href: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(v.title)}</title></head>
<body style="margin:0;padding:0;background:#F6F4EF;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F6F4EF"><tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
    <tr><td bgcolor="#FFFFFF" style="border:1px solid #ECE8DF;border-radius:20px;padding:32px 28px;font-family:${FONT};color:#1C1A14;">
      <h1 style="margin:0 0 14px;font-size:24px;line-height:1.25;">${esc(v.title)}</h1>
      <p style="margin:0 0 22px;font-size:16px;line-height:1.6;color:#55524A;">${esc(v.text)}</p>
      <a href="${esc(v.href)}" style="display:inline-block;background:#FFC62E;color:#1C1A14;font-size:16px;font-weight:700;line-height:1;text-decoration:none;padding:15px 30px;border-radius:999px;">Open my post</a>
      <p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:#8A857A;">Your text is filled in for you. You press Post, then tap I posted it in Sosial.</p>
    </td></tr>
    <tr><td style="padding:18px 6px 0;font-family:${FONT};font-size:12px;line-height:1.6;color:#8A857A;">You got this email because you scheduled this post in Sosial. Turn it off under Post alerts in your account.</td></tr>
  </table>
</td></tr></table>
</body>
</html>
`;
}
