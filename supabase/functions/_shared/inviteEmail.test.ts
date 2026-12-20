// node --test supabase/functions/_shared/inviteEmail.test.ts   (Node 22.18+, type stripping)
import test from "node:test";
import assert from "node:assert/strict";
import { inviteEmail } from "./inviteEmail.ts";

const base = { inviterName: "Aisha Rahman", teamName: "Acme Studio", role: "member", link: "https://example.com/invite/abc" };

test("names the inviter and team in the subject and body", () => {
  const m = inviteEmail({ ...base, expiresInDays: 7 });
  assert.equal(m.subject, "Aisha Rahman invited you to Acme Studio on Sosial");
  assert.ok(m.text.includes("Aisha Rahman invited you to join Acme Studio on Sosial as a member."));
  assert.ok(m.text.includes("https://example.com/invite/abc"));
  assert.ok(m.text.includes("expires in 7 days"));
  assert.ok(m.html.includes('href="https://example.com/invite/abc"'));
});

test("has none of the newsletter markers Gmail reads as promotional", () => {
  const { html } = inviteEmail(base);
  assert.doesNotMatch(html, /<img|fonts\.googleapis|&#8203;|@import/i);
});

test("escapes names and keeps them on one line", () => {
  const m = inviteEmail({ ...base, inviterName: "<b>Eve</b>\r\nBcc: x@y.z", teamName: "" });
  assert.equal(m.subject, "<b>Eve</b> Bcc: x@y.z invited you to their team on Sosial");
  assert.doesNotMatch(m.subject, /[\r\n]/);
  assert.ok(m.html.includes("&lt;b&gt;Eve&lt;/b&gt;"));
  assert.ok(!m.html.includes("<b>Eve</b>"));
});

test("says admin for admin invites", () => {
  assert.ok(inviteEmail({ ...base, role: "admin" }).text.includes("as an admin."));
});
