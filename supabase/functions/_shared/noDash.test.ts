// node --test supabase/functions/_shared/noDash.test.ts   (Node 22.18+, type stripping)
import test from "node:test";
import assert from "node:assert/strict";
import { noDash, noDashDeep } from "./noDash.ts";

test("em and en dashes become commas, ranges become hyphens", () => {
  assert.equal(noDash("Post daily — or at least weekly."), "Post daily, or at least weekly.");
  assert.equal(noDash("Post daily—or weekly"), "Post daily, or weekly");
  assert.equal(noDash("Plan 3–5 posts – then rest"), "Plan 3-5 posts, then rest");
  assert.equal(noDash("— Maya, bakery owner"), "Maya, bakery owner");
  assert.equal(noDash("Ends with a dash —"), "Ends with a dash");
  assert.equal(noDash("一次写好——到处发布"), "一次写好，到处发布");
  assert.equal(noDash("No dash here - a hyphen stays"), "No dash here - a hyphen stays");
});

test("noDashDeep cleans every string in parsed JSON", () => {
  const out = noDashDeep({ title: "A — B", blocks: [{ t: "p", c: "x — y" }], minutes: 5, ok: true, none: null });
  assert.deepEqual(out, { title: "A, B", blocks: [{ t: "p", c: "x, y" }], minutes: 5, ok: true, none: null });
});
