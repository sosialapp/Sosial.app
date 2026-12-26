// node --experimental-strip-types --test supabase/functions/connect-substack/handle.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { renamedTo, substackHandle, substackProfile } from "./handle.ts";

test("reads the name from anything people paste", () => {
  for (const v of ["jane", "@Jane", " @jane ", "substack.com/@jane", "https://substack.com/@jane?utm=1", "https://substack.com/@jane/notes", "jane.substack.com", "https://jane.substack.com/p/hello"]) {
    assert.equal(substackHandle(v), "jane", v);
  }
});

test("refuses what cannot be a Substack name", () => {
  for (const v of ["", "@", "jane doe", "https://example.com/jane", "https://www.substack.com/", "jane/../x", "-jane"]) {
    assert.equal(substackHandle(v), null, v);
  }
});

test("follows a renamed profile, and nothing else", () => {
  assert.equal(renamedTo("https://substack.com/@substackteam"), "substackteam");
  assert.equal(renamedTo("/@Jane?x=1"), "jane");
  assert.equal(renamedTo("/search/jane"), null);
  assert.equal(renamedTo("https://example.com/@jane"), null);
});

test("reads name and picture from the profile page", () => {
  const html = `<meta data-rh="true" property="og:title" content="Jane &amp; Co&#39;s | Substack"/><meta property="og:image" content="https://substackcdn.com/a.jpg"/>`;
  assert.deepEqual(substackProfile(html), { name: "Jane & Co's", avatar: "https://substackcdn.com/a.jpg" });
  assert.deepEqual(substackProfile("<html></html>"), { name: "", avatar: "" });
  assert.equal(substackProfile(`<meta property="og:image" content="javascript:x">`).avatar, "");
});
