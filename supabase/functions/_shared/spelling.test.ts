// node --test supabase/functions/_shared/spelling.test.ts   (Node 22.18+, type stripping)
import { test } from "node:test";
import assert from "node:assert/strict";
import { applySpelling, habitsFor, measureHabits, measureSpelling, readGroups, readHabits, sameWord, spellingLine, spellingPrompt, wordCounts } from "./spelling.ts";

const groups = readGroups(null, []);
const times = (n: number, t: string) => Array.from({ length: n }, () => t);

test("counts how someone really spells a word", () => {
  const s = measureSpelling([...times(7, "panas mcm semalam"), ...times(2, "panas mcam semalam"), "panas macam semalam"], groups);
  assert.deepEqual(s.words.macam, { mcm: 7, mcam: 2, macam: 1 });
  assert.match(spellingLine(s), /mcm 70% \/ mcam 20% \/ macam 10%/);
});

test("writes at the same rates, and the same text comes out the same", () => {
  const s = measureSpelling([...times(7, "mcm ni"), ...times(2, "mcam ni"), "macam ni"], groups);
  const n: Record<string, number> = {};
  for (let i = 0; i < 2000; i++) {
    const w = applySpelling(`hari ${i} rasa macam panas`, s).match(/m\S*c\S*m/)![0];
    n[w] = (n[w] ?? 0) + 1;
  }
  assert.ok(Math.abs(n.mcm / 2000 - 0.7) < 0.04 && Math.abs(n.mcam / 2000 - 0.2) < 0.04 && Math.abs(n.macam / 2000 - 0.1) < 0.03, JSON.stringify(n));
  assert.equal(applySpelling("macam mana macam ni", s), applySpelling("macam mana macam ni", s));
});

test("a slip made once is not a habit", () => {
  const s = measureSpelling([...times(5, "macam ni"), "mcam ni"], groups);
  assert.equal(s.words.macam, undefined);
  assert.equal(applySpelling("macam ni", s), "macam ni");
});

test("I'm, Im and im keep their own capitals", () => {
  const s = measureSpelling(times(4, "im tired and dont care"), groups);
  assert.equal(applySpelling("I'm happy, I don’t mind", s), "im happy, I dont mind");
  const cap = measureSpelling(times(4, "Im tired"), groups);
  assert.equal(applySpelling("so I'm happy", cap), "so Im happy");
});

test("links, handles, hashtags, quotes and names stay as they are", () => {
  const s = measureSpelling(times(5, "yg ni org dgn u"), groups);
  assert.equal(
    applySpelling('yang orang @orang.yang #yang "yang penting" https://a.com/yang orang.com Kedai Orang Kampung', s),
    'yg org @orang.yang #yang "yang penting" https://a.com/yang orang.com Kedai Orang Kampung',
  );
  assert.equal(applySpelling("Yang ni. Orang tu\nYang lain", s), "Yg ni. Org tu\nYg lain");
});

test("its stays its unless they drop apostrophes", () => {
  assert.equal(measureSpelling(times(5, "the shop and its menu"), groups).words["it's"], undefined);
  const s = measureSpelling([...times(3, "its hot"), ...times(3, "i dont know")], groups);
  assert.equal(applySpelling("it's hot, the cafe and its menu", s), "its hot, the cafe and its menu");
});

test("one letter can be written but never expanded, and 3 x 4 is not tak", () => {
  const s = measureSpelling([...times(4, "aku x tahu"), "3 x 4", "aku tak tahu"], groups);
  assert.deepEqual(s.words.tak, { x: 4, tak: 1 });
  assert.match(applySpelling("post on x today", s), /on x today/);
});

test("hari-hari becomes hari2, and phrases join up", () => {
  const s = measureSpelling(times(4, "hari2 mcm ni harini"), groups);
  assert.equal(applySpelling("hari-hari macam ni hari ini", s), "hari2 mcm ni harini");
});

test("the last full stop goes only for people who leave it out", () => {
  const none = measureSpelling(times(12, "panas betul harini"), groups);
  assert.equal(applySpelling("Hujan lebat petang tadi.", none), "Hujan lebat petang tadi");
  assert.equal(applySpelling("ada roti, kopi dll.", none), "ada roti, kopi dll.");
  assert.equal(applySpelling("Rain again today.", measureSpelling(times(12, "Hot today."), groups)), "Rain again today.");
  // A full stop before the hashtags is still a full stop.
  assert.equal(applySpelling("Rain again today.", measureSpelling(times(12, "Hot today. #sun #kl"), groups)), "Rain again today.");
});

test("only spellings of the same word pass", () => {
  for (const [a, b] of [["porque", "prque"], ["juga", "jugak"], ["so", "sooo"], ["tidak", "tdk"], ["sudah", "sdh"]]) assert.ok(sameWord(a, b), `${a}/${b}`);
  for (const [a, b] of [["social", "sosial"], ["dekat", "kat"], ["we're", "were"], ["go", "going"], ["dalam", "di"], ["kami", "kamu"]]) assert.ok(!sameWord(a, b), `${a}/${b}`);
});

test("a model's group counts only when the posts show it", () => {
  const counts = wordCounts([...times(3, "tdk apa sosial"), "sdh"]);
  const g = readGroups({ groups: [["tidak", "tdk", "tidk"], ["sudah", "sdh"], ["social", "sosial"], "x", [1]] }, counts);
  assert.deepEqual(g.find((x) => x[0] === "tidak"), ["tidak", "tdk"]);
  assert.ok(!g.some((x) => x[0] === "sudah" || x[0] === "social"));
});

test("each network has its own habits; LinkedIn is never guessed", () => {
  const h = readHabits(JSON.parse(JSON.stringify(measureHabits([
    ...times(25, "").map((_, i) => ({ scope: "threads", text: `yg ke ${i}` })),
    ...times(25, "").map((_, i) => ({ scope: "facebook", text: `yang ke ${i}` })),
  ], groups))));
  assert.equal(applySpelling("yang ini", habitsFor(h, "threads")), "yg ini");
  assert.equal(applySpelling("yang ini", habitsFor(h, "facebook")), "yang ini");
  assert.equal(habitsFor(h, "linkedin"), null);
  assert.equal(habitsFor(h, "bluesky"), h.all);
  assert.deepEqual(readHabits("x"), {});
  assert.equal(applySpelling("yang", null), "yang");
});

test("the model sees single words, not posts", () => {
  const p = spellingPrompt(wordCounts(times(2, "rahsia besar yg ni")));
  assert.match(p.user, /yg 2/);
  assert.doesNotMatch(p.user, /rahsia besar yg/);
});
