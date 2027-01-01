import test from "node:test";
import assert from "node:assert/strict";
import { type Deps, type Known, refresh, remove, save } from "./templates.ts";

const draft = (o = {}) => ({ name: "Order ready", language: "ms", category: "utility", header: { kind: "none", text: "" }, body: "Hi {{name}}, your order is ready.", footer: "", buttons: [], examples: { name: "Siti" }, ...o });
const photo = { type: "image", mime: "image/jpeg", name: "a.jpg", size: 9, path: "p", media_id: "m", state: "ready" as const };
const known = (o = {}): Known => ({ meta_id: "9", name: "order_ready", language: "ms", category: "utility", status: "approved", format: "named", components: [], file: null, ...o });

function setup(answers: Record<string, any> = {}, up: any = { handle: "H" }) {
  const calls: any[] = [], synced: any[] = [], kept: any[] = [];
  const d: Deps = {
    now: () => 0,
    graph: async (method, path, data) => {
      const at = `${method} ${path.split("?")[0]}`;
      calls.push([at, data]);
      const body = answers[at] ?? (method === "GET" ? { data: [{ id: "1" }] } : { success: true });
      return { ok: !body.error, body };
    },
    upload: async () => up,
    sync: async (rows, before) => void synced.push([rows, before]),
    keep: async (...a) => (kept.push(a), "row"),
  };
  return { d, calls, synced, kept };
}

test("a new template goes to Meta and shows at once", async () => {
  const s = setup({ "POST w/message_templates": { id: "77", status: "PENDING", category: "MARKETING" } });
  assert.deepEqual(await save(s.d, "w", draft(), null, null), { ok: true, id: "row" });
  assert.deepEqual([s.calls[0][1].name, s.calls[0][1].language, s.calls[0][1].category, s.calls[0][1].parameter_format], ["order_ready", "ms", "UTILITY", "named"]);
  assert.deepEqual([s.synced[0][0][0].id, s.synced[0][0][0].category, s.synced[0][0][0].status, s.synced[0][1]], ["77", "MARKETING", "PENDING", null]);
  assert.deepEqual(s.kept, [["77", null, true]]);
});

test("nothing leaves when something is wrong", async () => {
  const s = setup();
  assert.deepEqual(await save(s.d, "w", draft({ body: "" }), null, null), { ok: false, at: "body", error: "Write the message." });
  assert.equal((await save(s.d, "w", draft({ header: { kind: "video" } }), photo, null) as any).at, "header");
  const bad = setup({}, { error: "Too big" });
  assert.deepEqual(await save(bad.d, "w", draft({ header: { kind: "image" } }), photo, null), { ok: false, at: "header", error: "Too big" });
  assert.deepEqual([s.calls, bad.calls], [[], []]);
});

test("Meta's refusal in plain words, and nothing kept", async () => {
  const s = setup({ "POST w/message_templates": { error: { code: 100, error_subcode: 2388024 } } });
  assert.match((await save(s.d, "w", draft(), null, null) as any).error, /already have a template/);
  assert.deepEqual(s.synced, []);
});

test("changing one keeps its name, language and photo", async () => {
  const s = setup();
  assert.deepEqual(await save(s.d, "w", draft({ name: "Other", language: "en", header: { kind: "image" } }), null, known({ file: photo })), { ok: true, id: "row" });
  assert.equal(s.calls[0][0], "POST 9");
  assert.ok(!("category" in s.calls[0][1]));
  assert.deepEqual(s.calls[0][1].components[0].example.header_handle, ["H"]);
  assert.deepEqual([s.synced[0][0][0].name, s.synced[0][0][0].language, s.synced[0][0][0].status], ["order_ready", "ms", "PENDING"]);
  assert.deepEqual(s.kept[0], ["9", photo, false]);
  const r = setup();
  await save(r.d, "w", draft({ category: "marketing" }), null, known({ status: "rejected" }));
  assert.equal(r.calls[0][1].category, "MARKETING");
});

test("what cannot be changed", async () => {
  const s = setup();
  assert.match((await save(s.d, "w", draft(), null, known({ status: "pending" })) as any).error, /still checking/);
  assert.match((await save(s.d, "w", draft({ category: "marketing" }), null, known()) as any).error, /cannot change/);
  assert.match((await save(s.d, "w", draft(), null, known({ format: "positional" })) as any).error, /without blanks/);
  assert.deepEqual(s.calls, []);
});

test("deleting takes one language, and reads the list again", async () => {
  const s = setup();
  assert.deepEqual(await remove(s.d, "w", known()), { ok: true });
  assert.deepEqual([s.calls.map((c) => c[0]), s.synced[0][1]], [["DELETE w/message_templates", "GET w/message_templates"], new Date(0).toISOString()]);
  const no = setup({ "DELETE w/message_templates": { error: { code: 200 } } });
  assert.equal((await remove(no.d, "w", known())).ok, false);
  assert.deepEqual(no.synced, []);
});

test("a list that did not come changes nothing", async () => {
  const s = setup({ "GET w/message_templates": { error: { code: 190 } } });
  assert.match((await refresh(s.d, "w") as any).error, /signed this number out/);
  assert.deepEqual(s.synced, []);
});
