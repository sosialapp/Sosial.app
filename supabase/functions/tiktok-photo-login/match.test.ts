import { test } from "node:test";
import assert from "node:assert/strict";
import { sameTikTokAccount } from "./match.ts";

test("same account by display name or username", () => {
  assert.equal(sameTikTokAccount("Sosial", ["Sosial", "sosial.apps"]), true);
  assert.equal(sameTikTokAccount("@sosial.apps", [undefined, "sosial.apps"]), true);
});

test("another account or no name is refused", () => {
  assert.equal(sameTikTokAccount("GATE", ["Sosial", "sosial.apps"]), false);
  assert.equal(sameTikTokAccount("", ["Sosial"]), false);
});
