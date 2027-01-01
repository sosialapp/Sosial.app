import { test } from "node:test";
import assert from "node:assert/strict";
import { instagramVerdict } from "./loginVerdict.ts";

test("a login Instagram answers is alive", () => {
  assert.equal(instagramVerdict(200, { id: "290" }), true);
});

test("a dead login is refused", () => {
  assert.equal(instagramVerdict(400, { error: { code: 190 } }), false);
  assert.equal(instagramVerdict(400, { error: { code: "463" } }), false);
  assert.equal(instagramVerdict(401, null), false);
});

test("an outage or a rate limit is no verdict", () => {
  assert.equal(instagramVerdict(500, {}), null);
  assert.equal(instagramVerdict(403, { error: { code: 4 } }), null);
  assert.equal(instagramVerdict(200, {}), null);
  assert.equal(instagramVerdict(502, "<html>"), null);
});
