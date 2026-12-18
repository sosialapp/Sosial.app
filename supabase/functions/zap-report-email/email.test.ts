import test from "node:test";
import assert from "node:assert/strict";
import { esc, reportHtml, reportSubject, tiles, weekLabel } from "./email.ts";

const stats = {
  week: { start: "2026-12-07", end: "2026-12-13" },
  zap: { replies_sent: 30, dms_sent: 10, posts_scheduled: 4, waiting_now: 2 },
  derived: { hours_saved: 3, views_change_pct: -31 },
  deals: { marked: 2, marked_value: [{ currency: "myr", amount: 450 }], orders: 1, order_value: [{ currency: "MYR", amount: 120 }], signups: 3 },
  reach: { views: 16737, followers: { now: 400, change: 9, channels: 7 } },
  top: [{ provider: "tiktok", url: "https://www.tiktok.com/@x/video/1", text: "Race <b>video</b>", views: 930, engagement: 12 }],
};
const review = { headline: "Zap answered 30 comments & saved you 3 hours", worked: ["TikTok led."], watch: [], next_week: ["More videos."] };

test("week labels", () => {
  assert.equal(weekLabel("2026-12-07", "2026-12-13"), "7 to 13 Dec");
  assert.equal(weekLabel("2026-12-28", "2027-01-03"), "28 Dec to 3 Jan");
  assert.equal(weekLabel("x", "y"), "last week");
  assert.equal(reportSubject(stats), "Your Zap week, 7 to 13 Dec");
});

test("tiles show the numbers an owner looks for", () => {
  const t = tiles(stats);
  assert.deepEqual(t.map((x) => x.value), ["about 3 h", "30", "10", "4", "6", "16,737"]);
  assert.equal(t[4].note, "MYR 450 + MYR 120");
  assert.equal(t[5].note, "-31% vs last week");
});

test("everything from users and the AI is escaped", () => {
  assert.equal(esc(`<a href="x">'`), "&lt;a href=&quot;x&quot;&gt;&#39;");
  const html = reportHtml({ email: "a@b.co", firstName: "Ann<", workspace: "Shop & Co", stats, review });
  assert.match(html, /Zap answered 30 comments &amp; saved you 3 hours/);
  assert.match(html, /Race &lt;b&gt;video&lt;\/b&gt;/);
  assert.match(html, /Hi Ann&lt;, here is/);
  assert.match(html, /2 things are waiting for your OK/);
  assert.match(html, /Followers: 400 \(\+9 this week\)/);
  assert.match(html, /https:\/\/sosial\.app\/zap\?tab=setup/);
  assert.doesNotMatch(html, /Keep an eye on/);
  assert.doesNotMatch(html, /\u2014/);
});

test("a post link that is not https is left out", () => {
  const html = reportHtml({ email: "a@b.co", firstName: null, workspace: "W", stats: { ...stats, top: [{ ...stats.top[0], url: "javascript:alert(1)" }] }, review });
  assert.doesNotMatch(html, /javascript:/);
});
