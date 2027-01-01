import test from "node:test";
import assert from "node:assert/strict";
import { chatFilePath, chatFileProblem, goodReaction, readOutFile } from "./chatFiles.ts";

const W = "11111111-1111-4111-8111-111111111111", C = "22222222-2222-4222-8222-222222222222", I = "33333333-3333-4333-8333-333333333333";
const path = chatFilePath("prod", W, C, I, "application/pdf");

test("types and sizes", () => {
  assert.equal(chatFileProblem("image/jpeg", 100), null);
  assert.match(chatFileProblem("image/png", 6 * 1024 * 1024)!, /Photos can be up to 5 MB/);
  assert.match(chatFileProblem("text/html", 100)!, /does not take/);
  assert.match(chatFileProblem("image/jpeg", 0)!, /empty/);
});

test("only a file from this number's own folder", () => {
  assert.deepEqual(readOutFile({ path, mime: "application/pdf", name: "a/quote.pdf", size: 9 }, W, C), { type: "document", mime: "application/pdf", name: "aquote.pdf", size: 9, path, media_id: I, state: "ready" });
  for (const bad of [path.replace(C, I), path.replace(W, I), path.replace("out-", ""), path.replace(".pdf", ".html"), `x/../${path}`, "", null]) {
    assert.equal(typeof readOutFile({ path: bad, mime: "application/pdf", name: "a", size: 9 }, W, C), "string");
  }
  assert.equal(typeof readOutFile({ path, mime: "image/jpeg", name: "a", size: 9 }, W, C), "string");
});

test("a reaction is one emoji or nothing", () => {
  for (const ok of ["", "👍", "❤️", "👍🏽", "😂"]) assert.ok(goodReaction(ok), ok);
  for (const no of ["ok", "1", "👍 hi", null, "<b>"]) assert.ok(!goodReaction(no), String(no));
});
