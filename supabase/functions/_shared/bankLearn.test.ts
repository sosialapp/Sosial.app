// node --test supabase/functions/_shared/bankLearn.test.ts   (Node 22.18+, type stripping)
import test from "node:test";
import assert from "node:assert/strict";
import {
  type LearnCandidate, isNearDuplicate, jaccard, languageOf, normalizeForCompare, pickLearned, scoreOf,
} from "./bankLearn.ts";

function cand(over: Partial<LearnCandidate> & { caption: string }): LearnCandidate {
  return {
    post_target_id: over.caption.slice(0, 8),
    post_id: "p",
    provider: "instagram",
    remote_url: null,
    sent_at: "2026-12-01T00:00:00Z",
    likes: 10,
    comments: 1,
    shares: 0,
    views: 1000,
    has_media: false,
    ...over,
  };
}

test("scoreOf matches the SQL ranking", () => {
  assert.equal(scoreOf({ likes: 10, comments: 2, shares: 1, views: 500 }), 10 + 4 + 3 + 5);
  assert.equal(scoreOf({ likes: 0, comments: 0, shares: 0, views: null }), 0);
});

test("normalizeForCompare drops links, tags, punctuation and case", () => {
  assert.equal(
    normalizeForCompare("HELLO!! #promo @you https://x.test/a  world"),
    "hello world",
  );
});

test("isNearDuplicate catches a repost, ignores a different post", () => {
  const a = "Kopi pagi ni memang best. Rasa lembut, tak terlalu manis, dan harga pun mesra poket.";
  const b = "Kopi pagi ni memang best! Rasa lembut, tak terlalu manis, harga pun mesra poket.";
  const c = "Cara simpan stok gudang supaya tak berlaku kerosakan masa musim hujan.";
  assert.ok(isNearDuplicate(a, b));
  assert.equal(isNearDuplicate(a, c), false);
});

test("jaccard is 1 for the same words in another order", () => {
  assert.equal(jaccard("satu dua tiga empat lima enam", "enam lima empat tiga dua satu"), 1);
  assert.equal(jaccard("", "apa apa"), 0);
});

test("languageOf separates Malay, English and a genuine mix", () => {
  assert.equal(languageOf("Yang ini untuk anda, boleh cuba dan memang berbaloi untuk kami"), "ms");
  assert.equal(languageOf("This is for you and your team, the best way to have more of it"), "en");
  assert.equal(languageOf("Yang ini untuk anda kerana this is for you and the team"), "mixed");
  assert.equal(languageOf("🔥🔥🔥"), "other");
});

test("pickLearned respects the cap and drops near-duplicates", () => {
  const base = "Satu tips hari ini untuk anda yang nak mula bisnes kecil tanpa modal besar";
  const res = pickLearned([
    cand({ caption: base, likes: 100 }),
    cand({ caption: `${base}.`, likes: 99 }),
    cand({ caption: "Cara pilih pembekal yang boleh dipercayai untuk kedai anda", likes: 50 }),
  ], { cap: 2 });
  assert.equal(res.picks.length, 2);
  assert.equal(res.duplicates, 1);
  assert.equal(res.picks[0].likes, 100);
});

test("pickLearned caps at zero and empty input safely", () => {
  assert.deepEqual(pickLearned([cand({ caption: "apa apa apa apa apa" })], { cap: 0 }), { picks: [], duplicates: 0 });
  assert.deepEqual(pickLearned([], { cap: 5 }), { picks: [], duplicates: 0 });
});

test("pickLearned rotates languages, then alternates formats", () => {
  const msMedia = cand({ caption: "Yang ini memang untuk anda semua yang nak mula bisnes", has_media: true, likes: 100 });
  const msMedia2 = cand({ caption: "Untuk anda yang tak sempat nak sediakan stok sendiri di rumah", has_media: true, likes: 90 });
  const msText = cand({ caption: "Bila stok dah habis, jangan risau kerana kami boleh bantu anda", has_media: false, likes: 80 });
  const enMedia = cand({ caption: "This is the way we pack every order for you and your team", has_media: true, likes: 70 });
  const enText = cand({ caption: "How we keep every parcel safe when the rain will not stop", has_media: false, likes: 60 });

  const { picks } = pickLearned([msMedia, msMedia2, msText, enMedia, enText], { cap: 4 });
  assert.equal(picks.length, 4);
  // Both languages appear before the second post of either one.
  assert.deepEqual(new Set(picks.slice(0, 2).map((p) => languageOf(p.caption))), new Set(["ms", "en"]));
  // Within Malay, the text-only post is used before the second media post.
  const msOrder = picks.filter((p) => languageOf(p.caption) === "ms").map((p) => p.has_media);
  assert.deepEqual(msOrder, [true, false]);
});

test("pickLearned skips captions already in the folder", () => {
  const body = "Kopi pagi ni memang best dan harga pun mesra poket untuk semua orang";
  const { picks, duplicates } = pickLearned([cand({ caption: body })], { cap: 5, existing: [`${body}!`] });
  assert.equal(picks.length, 0);
  assert.equal(duplicates, 1);
});
