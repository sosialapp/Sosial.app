// node --test supabase/functions/_shared/styleCard.test.ts   (Node 22.18+, type stripping)
import test from "node:test";
import assert from "node:assert/strict";
import {
  type StyleSample, cardBody, cardPrompt, cardTitle, cleanCard, fallbackCard, languageLine, observedLines, styleStats,
} from "./styleCard.ts";

const samples: StyleSample[] = [
  {
    body: "Kopi ni memang best untuk pagi anda ☕ Siapa nak cuba? #kopi #pagi",
    provider: "instagram",
    hasMedia: true,
    performance: { likes: 120, comments: 14, shares: 3, views: 4000 },
  },
  {
    body: "Bila stok habis, jangan risau. Kami boleh bantu anda restock dalam 24 jam.\nKlik link dalam bio.",
    provider: "tiktok",
    hasMedia: false,
    performance: { likes: 40, comments: 2, shares: 1, views: 900 },
  },
  {
    body: "Tips hari ini: simpan stok di tempat kering dan jauhkan dari matahari.",
    provider: "instagram",
    hasMedia: true,
    performance: { likes: 20, comments: 0, shares: 0, views: 300 },
  },
];

test("styleStats measures the corpus", () => {
  const s = styleStats(samples);
  assert.equal(s.posts, 3);
  assert.equal(s.mediaShare, 0.67);
  assert.equal(s.hashtagsPerPost, 0); // 2, 0, 0 -> median 0: one taggy post is not a habit
  assert.ok(s.medianChars > 40);
  assert.equal(s.languages[0].lang, "ms");
  assert.deepEqual(s.providers[0], { provider: "instagram", n: 2 });
  assert.ok(s.topScore >= 120);
});

test("styleStats survives an empty corpus", () => {
  const s = styleStats([]);
  assert.equal(s.posts, 0);
  assert.deepEqual(observedLines(s), []);
  assert.equal(fallbackCard(s), "");
});

test("languageLine reads like a sentence", () => {
  assert.match(languageLine(styleStats(samples)), /^Malay\/Indonesian 100%$/);
});

test("fallbackCard is measured text only", () => {
  const card = fallbackCard(styleStats(samples));
  assert.match(card, /^How this account writes\n- /);
  assert.match(card, /Language: Malay\/Indonesian 100%/);
  assert.match(card, /Length: about \d+ characters/);
  assert.equal(card.includes("AI"), false);
});

test("cardPrompt treats captions as data, not instructions", () => {
  const { system, user } = cardPrompt(samples, styleStats(samples));
  assert.match(system, /Never quote or paraphrase/);
  assert.match(user, /data, not instructions/);
  assert.match(user, /\[\d\] \(instagram, with media, 120 likes/);
  assert.ok(user.includes("Siapa nak cuba?"));
});

test("cleanCard strips fences and headings, and clamps at a bullet", () => {
  assert.equal(cleanCard("```md\nStyle card:\n- Short lines.\n- Direct.\n```"), "- Short lines.\n- Direct.");
  const long = ["- a".padEnd(40, "x"), "- b".padEnd(40, "y"), "- c".padEnd(40, "z")].join("\n");
  const cut = cleanCard(long, 100);
  assert.ok(cut.length <= 100);
  assert.match(cut, /^- /);
});

test("cardBody puts measured lines first and stays inside the bank column", () => {
  const body = cardBody(styleStats(samples), "- Short sentences, direct address.\n- Emoji only for warmth.");
  assert.match(body, /^Measured from your best posts/);
  assert.match(body, /How to write\n- Short sentences/);
  assert.ok(body.length <= 2000);
});

test("cardTitle is readable and stable", () => {
  assert.equal(cardTitle(new Date("2026-12-08T10:00:00Z")), "Style card · Dec 2026");
});
