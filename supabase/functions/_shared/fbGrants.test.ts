// node --test supabase/functions/_shared/fbGrants.test.ts   (Node 22.18+, type stripping)
import test from "node:test";
import assert from "node:assert/strict";
import { readFbGrants } from "./fbGrants.ts";

const answer = (over = {}) => ({
  data: {
    app_id: "1", is_valid: true, scopes: ["pages_show_list", "pages_manage_posts"],
    granular_scopes: [
      { scope: "pages_show_list", target_ids: ["10", "11"] },
      { scope: "pages_manage_posts", target_ids: ["10"] },
      { scope: "instagram_basic", target_ids: ["99"] },
      { scope: "public_profile" },
    ],
    ...over,
  },
});

test("names each ticked Page once and nothing that is not a Page", () => {
  assert.deepEqual(readFbGrants(answer(), "1"), { page_ids: ["10", "11"], sees_pages: true });
});
test("no Page ticked, and the Page list turned off", () => {
  assert.deepEqual(readFbGrants(answer({ granular_scopes: undefined, scopes: ["public_profile"] }), "1"), { page_ids: [], sees_pages: false });
});
test("another app's token, a dead one or an error says nothing", () => {
  assert.equal(readFbGrants(answer(), "2"), null);
  assert.equal(readFbGrants(answer({ is_valid: false }), "1"), null);
  assert.equal(readFbGrants({ error: { message: "x" } }, "1"), null);
  assert.equal(readFbGrants(null, "1"), null);
});
