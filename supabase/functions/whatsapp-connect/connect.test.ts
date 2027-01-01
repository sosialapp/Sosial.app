import test from "node:test";
import assert from "node:assert/strict";
import { askHistory, connect, type Deps, health } from "./connect.ts";

const num = (id: string, o = {}) => ({ id, display_phone_number: `+60 ${id}`, verified_name: `Shop ${id}`, is_on_biz_app: true, platform_type: "CLOUD_API", status: "CONNECTED", ...o });

function setup(o: { key?: any; numbers?: any[]; fail?: Record<string, any>; save?: any } = {}) {
  const calls: string[] = [];
  const saved: any[] = [];
  const marks: any[] = [];
  const held = new Map<string, any>();
  const d: Deps = {
    now: () => 1_000_000,
    appId: "360",
    exchange: async (code) => (code === "good" ? { token: "T", expiresIn: 60 } : { error: "no" }),
    graph: async (method, path, token, data) => {
      calls.push(`${method} ${path.split("?")[0]}${data?.sync_type ? ` ${data.sync_type}` : ""}`);
      for (const [k, v] of Object.entries(o.fail ?? {})) if (`${method} ${path}`.includes(k)) return { ok: false, body: { error: v } };
      if (o.key && path.startsWith("debug_token")) return { ok: true, body: { data: o.key } };
      if (path.startsWith("debug_token")) return { ok: true, body: { data: { granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["77777"] }] } } };
      if (path.includes("/phone_numbers")) return { ok: true, body: { data: o.numbers ?? [num("11111")] } };
      if (path.startsWith("77777?")) return { ok: true, body: { currency: "MYR", business_verification_status: "verified" } };
      if (path.includes("health_status")) return { ok: true, body: { health_status: { can_send_message: "AVAILABLE", entities: [{ entity_type: "WABA", can_send_message: "AVAILABLE" }] } } };
      return { ok: true, body: { success: true } };
    },
    hold: async (v) => (held.set("t1", v), "t1"),
    take: async (id) => { const v = held.get(id) ?? null; held.delete(id); return v; },
    save: async (c) => (saved.push(c), o.save ?? { id: "ch" }),
    mark: async (_id, p) => void marks.push(p),
    pin: async () => "123456",
  };
  return { d, calls, saved, marks, held };
}

test("a number from the phone app: never registered, chats asked for once", async () => {
  const s = setup();
  assert.deepEqual(await connect(s.d, { who: "me", code: "good", zone: "Asia/Kuala_Lumpur" }), { ok: true, id: "ch", name: "Shop 11111", phone: "+60 11111" });
  assert.ok(!s.calls.some((c) => c.includes("/register")));
  assert.deepEqual(s.calls.slice(-3), ["POST 77777/subscribed_apps", "POST 11111/smb_app_data smb_app_state_sync", "POST 11111/smb_app_data history"]);
  assert.deepEqual([s.saved[0].metadata.waCurrency, s.saved[0].metadata.waCard, s.saved[0].metadata.waZone, s.saved[0].metadata.waOff, s.saved[0].expires_at], ["MYR", true, "Asia/Kuala_Lumpur", null, new Date(1_060_000).toISOString()]);
  assert.deepEqual(s.marks, [{ metadata: { waHistory: "waiting" } }]);
});

test("older chats: a no is kept with Meta's own words", async () => {
  const why = { code: 100, error_subcode: 2593107, message: "Invalid parameter", error_data: { details: "Sync already\n requested" } };
  const s = setup({ fail: { smb_app_data: why } });
  assert.equal((await connect(s.d, { who: "me", code: "good" })).ok, true);
  assert.deepEqual(s.marks, [{ metadata: { waHistory: "failed" } }]);
  const again = setup({ fail: { smb_app_data: why } });
  await connect(again.d, { who: "me", code: "good", expect: "11111" });
  assert.deepEqual(again.marks, []);
  assert.deepEqual(await askHistory(s.d, "11111", "T"), { ok: false, code: "100/2593107", error: "Meta did not share the older chats. It said: Invalid parameter Sync already requested (100/2593107)" });
  assert.deepEqual(await askHistory(setup().d, "11111", "T"), { ok: true });
});

test("a new number is registered, and has no old chats", async () => {
  const s = setup({ numbers: [num("11111", { is_on_biz_app: false, platform_type: "NOT_APPLICABLE", status: "PENDING" })] });
  assert.equal((await connect(s.d, { who: "me", code: "good", wabaId: "77777" })).ok, true);
  assert.ok(s.calls.includes("POST 11111/register") && !s.calls.some((c) => c.includes("smb_app_data")));
  assert.equal(s.saved[0].metadata.waHistory, "none");
});

test("several numbers: ask, then finish with the held login", async () => {
  const s = setup({ numbers: [num("11111"), num("22222")] });
  const first: any = await connect(s.d, { who: "me", code: "good" });
  assert.deepEqual([first.ok, first.choose.length, s.saved.length], [false, 2, 0]);
  assert.equal(((await connect(s.d, { who: "someone else", ticket: first.ticket, phoneId: "22222" })) as any).error.includes("too long"), true);
  s.held.set("t1", { who: "me", token: "T", wabas: ["77777"], at: 1_000_000 });
  assert.equal((await connect(s.d, { who: "me", ticket: "t1", phoneId: "22222" }) as any).name, "Shop 22222");
  s.held.set("t1", { who: "me", token: "T", wabas: ["77777"], at: 0 - 1e9 });
  assert.match((await connect(s.d, { who: "me", ticket: "t1", phoneId: "22222" }) as any).error, /too long/);
});

test("connecting again takes only the same number", async () => {
  const s = setup();
  assert.match((await connect(s.d, { who: "me", code: "good", expect: "99999" }) as any).error, /different number/);
  assert.equal(s.saved.length, 0);
  assert.equal((await connect(s.d, { who: "me", code: "good", expect: "11111" })).ok, true);
});

const KEY = { is_valid: true, app_id: "360", type: "SYSTEM_USER", expires_at: 0, scopes: ["whatsapp_business_management", "whatsapp_business_messaging"] };
test("a number of our own business comes in with a system user key", async () => {
  const s = setup({ key: KEY, numbers: [num("11111", { is_on_biz_app: false, status: "PENDING" })] });
  assert.equal((await connect(s.d, { who: "me", key: "K", wabaId: "77777" })).ok, true);
  assert.deepEqual([s.saved[0].access_token, s.saved[0].expires_at, s.saved[0].metadata.wabaId], ["K", null, "77777"]);
  assert.ok(s.calls.includes("POST 11111/register") && s.calls.includes("POST 77777/subscribed_apps"));
  const why = async (key: any, wabaId = "77777") => ((await connect(setup({ key }).d, { who: "me", key: "K", wabaId })) as any).error;
  assert.match(await why(KEY, ""), /ID of the WhatsApp account/);
  assert.match(await why({ ...KEY, is_valid: false }), /does not know this key/);
  assert.match(await why({ ...KEY, app_id: "1" }), /another app/);
  assert.match(await why({ ...KEY, type: "USER" }), /not a system user key/);
  assert.match(await why({ ...KEY, scopes: ["whatsapp_business_management"] }), /misses a permission: whatsapp_business_messaging/);
});

test("what can go wrong is said in plain words", async () => {
  assert.equal((await connect(setup().d, { who: "me", code: "bad" }) as any).error, "no");
  assert.match((await connect(setup().d, { who: "me" }) as any).error, /did not finish/);
  assert.match((await connect(setup({ numbers: [] }).d, { who: "me", code: "good" }) as any).error, /no phone number/);
  assert.match((await connect(setup({ numbers: [num("11111", { is_on_biz_app: false, status: "PENDING" })], fail: { register: { code: 133005 } } }).d, { who: "me", code: "good" }) as any).error, /own WhatsApp PIN/);
  assert.equal((await connect(setup({ save: { error: "Your plan is full." } }).d, { who: "me", code: "good" }) as any).error, "Your plan is full.");
  const s = setup({ fail: { subscribed_apps: { code: 131031 } } });
  assert.match((await connect(s.d, { who: "me", code: "good" }) as any).error, /did not turn on messages/);
  assert.equal(s.marks.length, 1);
});

test("health keeps the reason, and unknown stays unknown", () => {
  assert.equal(health(null, null).waCard, undefined);
  assert.equal(health({}, { health_status: { can_send_message: "LIMITED", entities: [{ entity_type: "PHONE_NUMBER" }] } }).waCard, undefined);
  assert.equal(health(null, { health_status: { can_send_message: "BLOCKED", entities: [{ entity_type: "WABA", errors: [{ error_code: 141010 }] }] } }).waCard, true);
  assert.deepEqual(health({ currency: "USD" }, { health_status: { can_send_message: "BLOCKED", entities: [{ entity_type: "WABA", can_send_message: "BLOCKED", errors: [{ error_code: 141006, error_description: "No card.", possible_solution: "Add one." }] }] } }),
    { waCurrency: "USD", waCard: false, waVerified: undefined, waHealth: { state: "BLOCKED", why: "No card. Add one." } });
});
