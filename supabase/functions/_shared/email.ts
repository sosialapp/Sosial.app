// Outgoing email for edge functions (channel alerts): Resend or any SMTP
// server (Postmark, SendGrid, Mailgun, Amazon SES, Brevo, your own mail
// server ...). Sign-in emails are sent by Supabase Auth with its own SMTP
// settings. Team invites go out here (personal mail, see inviteEmail.ts) and
// fall back to Supabase Auth when this is not set up.
//
// Secrets:
//   EMAIL_FROM       sender, e.g. "Sosial <alerts@example.com>" (required
//                    unless the caller passes `from`)
//   RESEND_API_KEY   use Resend, or
//   SMTP_HOST, SMTP_PORT (default 465), SMTP_USER, SMTP_PASS
//                    use SMTP. Port 465 is TLS from the start; other ports
//                    upgrade with STARTTLS. Supabase Cloud blocks outgoing
//                    ports 25 and 587 from edge functions, so use 465 there.
// Nothing set: no email, callers carry on (alerts still show in the app).

/** `from` overrides EMAIL_FROM for one message. `text` is the plain-text
 *  part, `replyTo` where replies go (a person, for personal mail). */
type Mail = { to: string; subject: string; html: string; from?: string; text?: string; replyTo?: string };

const env = (k: string) => (Deno.env.get(k) ?? "").trim();

const sender = (m?: Mail) => m?.from?.trim() || env("EMAIL_FROM");

export function emailProvider(m?: Mail): "resend" | "smtp" | null {
  if (!sender(m)) return null;
  if (env("RESEND_API_KEY")) return "resend";
  if (env("SMTP_HOST")) return "smtp";
  return null;
}

async function viaResend(m: Mail): Promise<boolean> {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: sender(m),
      to: [m.to],
      subject: m.subject,
      html: m.html,
      ...(m.text ? { text: m.text } : {}),
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) console.error("[email] Resend refused", r.status, (await r.text()).slice(0, 200));
  return r.ok;
}

// deno-lint-ignore no-explicit-any
let transport: any = null;

async function viaSmtp(m: Mail): Promise<boolean> {
  if (!transport) {
    // Loaded only when SMTP is used, so Resend setups never fetch it.
    const { default: nodemailer } = await import("npm:nodemailer@6.9.16");
    const port = Number(env("SMTP_PORT")) || 465;
    const user = env("SMTP_USER");
    transport = nodemailer.createTransport({
      host: env("SMTP_HOST"),
      port,
      secure: port === 465,
      auth: user ? { user, pass: env("SMTP_PASS") } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
    });
  }
  await transport.sendMail({
    from: sender(m),
    to: m.to,
    subject: m.subject,
    html: m.html,
    ...(m.text ? { text: m.text } : {}),
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
  });
  return true;
}

/** Send one email. False when email is not set up or the send failed (logged). */
export async function sendEmail(m: Mail): Promise<boolean> {
  const provider = emailProvider(m);
  if (!provider) return false;
  try {
    return provider === "resend" ? await viaResend(m) : await viaSmtp(m);
  } catch (e) {
    console.error(`[email] ${provider} send failed`, e instanceof Error ? e.message : e);
    return false;
  }
}
