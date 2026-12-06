// Builds every auth email (GoTrue templates) from one design.
//
//   node supabase/email-templates/build.mjs
//
// Writes <name>.html next to this file, plus the channel-alerts email module.
// Supabase Auth (GoTrue) reads the .html files: on Supabase Cloud paste them
// into Authentication > Emails; self-hosted, serve this folder and point
// GOTRUE_MAILER_TEMPLATES_* at it (SELF_HOSTING.md). GoTrue fills the {{ .X }}
// fields, {{ .SiteURL }} included, so links go to your own site.
//
// Email-client rules followed: tables for layout, inline styles only, no web
// fonts required (system stack), 600px max, light/dark-safe colours (no pure
// white text on transparent), a hidden preheader, the button link repeated
// as plain text, and nothing that needs images to make sense.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const INK = '#1C1A14';
const SOFT = '#55524A';
const MUTED = '#8A857A';
const LINE = '#ECE8DF';
const BG = '#F6F4EF';
const ACCENT = '#FFC62E';
const ACCENT_SOFT = '#FDF3D7';
// Poppins where the client loads web fonts (Apple Mail, iOS, Outlook.com,
// Samsung); Gmail and desktop Outlook strip them and fall back to the system
// stack, which is why the stack is still there.
const FONT = "Poppins,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "'SFMono-Regular',Menlo,Consolas,'Liberation Mono',monospace";
// Your site in the auth emails: GoTrue's Site URL. The edge-function email
// gets __SITE__ and swaps in the SITE_URL secret per send.
const AUTH_SITE = '{{ .SiteURL }}';

const esc = (s) => s; // copy below is ours; GoTrue fields are escaped by GoTrue

function button(href, label) {
  return `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 28px;">
  <tr><td align="center" bgcolor="${ACCENT}" style="border-radius:12px;">
    <a href="${href}" target="_blank" style="display:inline-block;padding:15px 30px;font-family:${FONT};font-size:16px;font-weight:700;line-height:1;color:${INK};text-decoration:none;border-radius:12px;">${label}&nbsp;&rarr;</a>
  </td></tr>
</table>`;
}

function codeBox(label) {
  return `
<p style="margin:0 0 8px;font-family:${FONT};font-size:13px;color:${MUTED};">${label}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;">
  <tr><td bgcolor="${ACCENT_SOFT}" style="border:1px dashed #E9C766;border-radius:12px;padding:14px 22px;font-family:${MONO};font-size:26px;font-weight:700;letter-spacing:6px;color:${INK};">{{ .Token }}</td></tr>
</table>`;
}

function fallback(href) {
  return `
<p style="margin:0 0 6px;font-family:${FONT};font-size:13px;line-height:1.5;color:${MUTED};">Button not working? Paste this link into your browser:</p>
<p style="margin:0 0 28px;font-family:${FONT};font-size:12px;line-height:1.5;word-break:break-all;"><a href="${href}" style="color:${SOFT};text-decoration:underline;">${href}</a></p>`;
}

function note(html) {
  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0;">
  <tr><td style="border-top:1px solid ${LINE};padding-top:20px;font-family:${FONT};font-size:13px;line-height:1.6;color:${MUTED};">${html}</td></tr>
</table>`;
}

function shell({
  preheader,
  eyebrow,
  headline,
  body,
  reason = 'You got this email because of an action on your Sosial account ({{ .Email }}).',
  // null: no links back to the site (an email GoTrue sends without SiteURL).
  site = AUTH_SITE,
}) {
  const brand = site
    ? `<td style="vertical-align:middle;"><a href="${site}" target="_blank"><img src="${site}/bolt.png" width="32" height="32" alt="" style="display:block;border:0;border-radius:9px;"></a></td>
          <td style="vertical-align:middle;padding-left:10px;font-family:${FONT};font-size:20px;font-weight:800;letter-spacing:-0.4px;color:${INK};"><a href="${site}" target="_blank" style="color:${INK};text-decoration:none;">Sosial</a></td>`
    : `<td style="vertical-align:middle;font-family:${FONT};font-size:20px;font-weight:800;letter-spacing:-0.4px;color:${INK};">Sosial</td>`;
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(headline)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
  @import url('https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;800&display=swap');
  @media (max-width:620px){ .card{padding:32px 22px !important;} .h1{font-size:24px !important;} }
  a{color:${INK};}
</style>
</head>
<body style="margin:0;padding:0;background:${BG};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BG};font-size:1px;line-height:1px;">${esc(preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BG}" style="background:${BG};">
  <tr><td align="center" style="padding:36px 16px 40px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          ${brand}
        </tr></table>
      </td></tr>
      <tr><td bgcolor="#FFFFFF" style="background:#FFFFFF;border:1px solid ${LINE};border-radius:20px;overflow:hidden;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td height="6" bgcolor="${ACCENT}" style="background:${ACCENT};font-size:0;line-height:0;">&nbsp;</td></tr>
          <tr><td class="card" style="padding:40px 40px 34px;">
            <p style="margin:0 0 10px;font-family:${FONT};font-size:12px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#B07D00;">${eyebrow}</p>
            <h1 class="h1" style="margin:0 0 16px;font-family:${FONT};font-size:28px;line-height:1.2;font-weight:800;letter-spacing:-0.6px;color:${INK};">${headline}</h1>
            ${body}
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:22px 6px 0;font-family:${FONT};font-size:12px;line-height:1.7;color:${MUTED};">
        Questions? Just reply to this email.<br>
        Sosial &middot; schedule and publish to every social network${site ? ` &middot; <a href="${site}" style="color:${SOFT};">${site}</a>` : ''}<br>
        ${reason}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>
`;
}

const p = (html) =>
  `<p style="margin:0 0 24px;font-family:${FONT};font-size:16px;line-height:1.6;color:${SOFT};">${html}</p>`;

const LINK = '{{ .ConfirmationURL }}';

// name → [subject, html]. Subjects go to GOTRUE_MAILER_SUBJECTS_*.
export const EMAILS = {
  confirmation: [
    'Confirm your email for Sosial',
    shell({
      preheader: 'One tap to confirm your email and open your Sosial dashboard.',
      eyebrow: 'Welcome to Sosial',
      headline: 'Confirm your email to get started',
      body:
        p(`Thanks for signing up with <strong style="color:${INK};">{{ .Email }}</strong>. Confirm it's you and we'll take you straight to your dashboard, where you can connect your channels and schedule your first post.`) +
        button(LINK, 'Confirm my email') +
        fallback(LINK) +
        note(`This link expires in 24 hours. Didn't sign up? You can ignore this email. No account is created until the email is confirmed.`),
    }),
  ],
  invite: [
    "You've been invited to a team on Sosial",
    shell({
      preheader: 'Your team is waiting. Accept the invite to start posting together.',
      eyebrow: 'Team invite',
      headline: "You've been invited to a team on Sosial",
      body:
        p(`Someone added <strong style="color:${INK};">{{ .Email }}</strong> to their Sosial team. Accept to see the shared calendar, drafts and channels, and plan posts together.`) +
        button(LINK, 'Accept invite') +
        fallback(LINK) +
        note(`Not expecting this? Ignore the email and nothing happens.`),
    }),
  ],
  magic_link: [
    'Your Sosial sign-in link',
    shell({
      preheader: 'Your one-time sign-in link for Sosial. It expires in one hour.',
      eyebrow: 'Sign in',
      headline: 'Here is your sign-in link',
      body:
        p(`Tap the button to sign in to Sosial as <strong style="color:${INK};">{{ .Email }}</strong>. No password needed.`) +
        button(LINK, 'Sign in to Sosial') +
        codeBox('Or enter this code in the app:') +
        note(`The link and code work once and expire in one hour. Didn't try to sign in? Ignore this email. Your account stays safe.`),
    }),
  ],
  recovery: [
    'Reset your Sosial password',
    shell({
      preheader: 'Reset your Sosial password. The link is valid for one hour.',
      eyebrow: 'Password reset',
      headline: 'Reset your password',
      body:
        p(`We got a request to reset the password for <strong style="color:${INK};">{{ .Email }}</strong>. Choose a new one with the button below.`) +
        button(LINK, 'Choose a new password') +
        fallback(LINK) +
        note(`This link is valid for one hour and works once. Didn't ask for this? Ignore the email. Your password stays the same. If you keep getting these, reply and we'll look into it.`),
    }),
  ],
  email_change: [
    'Confirm your new email for Sosial',
    shell({
      preheader: 'Confirm your new email address for your Sosial account.',
      eyebrow: 'Email change',
      headline: 'Confirm your new email',
      body:
        p(`You asked to change the email on your Sosial account from <strong style="color:${INK};">{{ .Email }}</strong> to <strong style="color:${INK};">{{ .NewEmail }}</strong>. Confirm to finish the switch.`) +
        button(LINK, 'Confirm new email') +
        fallback(LINK) +
        note(`Didn't ask for this? Don't click the button, and change your password. Your email stays as it is.`),
    }),
  ],
  reauthentication: [
    'Your Sosial verification code',
    shell({
      preheader: 'Your Sosial verification code. Enter it to continue.',
      eyebrow: 'Verify it’s you',
      headline: 'Your verification code',
      body:
        p(`Enter this code to confirm a sensitive change on your Sosial account.`) +
        codeBox('Verification code') +
        note(`The code expires in a few minutes. Never share it. Sosial staff will never ask for it. Didn't request it? Change your password.`),
    }),
  ],
  'password-changed': [
    'Your Sosial password was changed',
    shell({
      preheader: 'The password on your Sosial account was just changed.',
      eyebrow: 'Security notice',
      headline: 'Your password was changed',
      // GoTrue's security notices do not carry SiteURL.
      site: null,
      body:
        p(`The password for <strong style="color:${INK};">{{ .Email }}</strong> was just changed. If that was you, you're all set and there's nothing else to do.`) +
        note(`<strong style="color:${INK};">Wasn't you?</strong> Reset your password right away from the sign-in page ("Forgot password"), then reply to this email so we can help secure your account.`),
    }),
  ],
};

// Channel reconnect notices (channel-alerts edge function, Resend). One layout,
// filled per send: __PREHEADER__, __HEADLINE__, __P1__, __P2__ are replaced with
// escaped text by channelAlertHtml().
const CHANNEL_ALERT = shell({
  preheader: '__PREHEADER__',
  eyebrow: 'Channel notice',
  headline: '__HEADLINE__',
  body:
    p('__P1__') +
    p('__P2__') +
    button('__SITE__/channels', 'Reconnect in Sosial') +
    note(`Reconnecting takes about 30 seconds and keeps your scheduled posts going. You get this email because you own or manage this team in Sosial.`),
  site: '__SITE__',
}).replace(/\{\{ \.Email \}\}/g, '__EMAIL__');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(
    join(here, '..', 'functions', 'channel-alerts', 'email.ts'),
    [
      '// Generated by supabase/email-templates/build.mjs. Do not edit by hand.',
      `const esc = (v: string) => v.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" } as Record<string, string>)[c] ?? c);`,
      '/** `site`: the SITE_URL secret, no trailing slash. */',
      'export function channelAlertHtml(v: { site: string; email: string; preheader: string; headline: string; p1: string; p2: string }): string {',
      `  return ${JSON.stringify(CHANNEL_ALERT)}`,
      '    .replace(/__SITE__/g, v.site)',
      '    .replace(/__PREHEADER__/g, esc(v.preheader))',
      '    .replace(/__HEADLINE__/g, esc(v.headline))',
      '    .replace(/__P1__/g, esc(v.p1))',
      '    .replace(/__P2__/g, esc(v.p2))',
      '    .replace(/__EMAIL__/g, esc(v.email));',
      '}',
      '',
    ].join('\n'),
  );
  for (const [name, [, html]] of Object.entries(EMAILS)) {
    writeFileSync(join(here, `${name}.html`), html);
  }
  writeFileSync(
    join(here, 'subjects.env'),
    Object.entries(EMAILS)
      .map(([name, [subject]]) => `${name.replace(/-/g, '_').toUpperCase()}=${subject}`)
      .join('\n') + '\n',
  );
  console.log('wrote', Object.keys(EMAILS).join(', '));
}
