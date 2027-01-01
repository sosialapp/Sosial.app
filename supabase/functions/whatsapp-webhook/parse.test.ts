import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "./parse.ts";
import { whatsappBusy, whatsappError } from "../_shared/whatsappErrors.ts";

const meta = { display_phone_number: "+60 12-345 6789", phone_number_id: "111" };
const wrap = (field: string, value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "w1", changes: [{ field, value: { messaging_product: "whatsapp", metadata: meta, ...value } }] }],
});
const contact = { profile: { name: "Siti", username: "siti" }, wa_id: "60111", user_id: "MY.a" };
const msg = (o: Record<string, unknown>) => ({ from: "60111", from_user_id: "MY.a", id: "m1", timestamp: "1700000000", ...o });
const one = (o: Record<string, unknown>) => parse(wrap("messages", { contacts: [contact], messages: [msg(o)] })).live[0].rows[0];

test("a text message, by phone and by user id only", () => {
  assert.deepEqual(one({ type: "text", text: { body: "hi" } }), {
    kind: "message", id: "m1", dir: "in", at: 1700000000, body: "hi", attachments: [], name: "Siti", ids: ["60111", "MY.a"], phone: "60111", user: "MY.a",
  });
  const r = parse(wrap("messages", { contacts: [{ profile: { username: "siti" }, user_id: "MY.a" }], messages: [{ from_user_id: "MY.a", id: "m", timestamp: "1", type: "text", text: { body: "x" } }] })).live[0].rows[0];
  assert.deepEqual([r.ids, r.phone, r.user, r.name], [["MY.a"], null, "MY.a", "@siti"]);
});

test("a quoted message is named, a forwarded one is not a quote", () => {
  assert.equal(one({ type: "text", text: { body: "yes" }, context: { from: "60123456789", id: "wamid.A" } }).reply_to, "wamid.A");
  assert.ok(!("reply_to" in one({ type: "text", text: { body: "yes" }, context: { forwarded: true } })));
  const h = { metadata: { phase: 0 }, threads: [{ id: "60111", messages: [{ from: "60111", id: "h1", timestamp: "10", type: "text", text: { body: "x" }, context: { id: "wamid.B" } }] }] };
  assert.equal(parse(wrap("history", { history: [h] })).imports[0].threads[0].messages[0].reply_to, "wamid.B");
});

test("files, and files that did not come", () => {
  const r = one({ type: "document", document: { id: "9", mime_type: "application/pdf; x=1", filename: "quote.pdf", caption: "See" } });
  assert.deepEqual([r.body, r.attachments], ["See", [{ type: "document", media_id: "9", mime: "application/pdf", name: "quote.pdf" }]]);
  assert.deepEqual(one({ type: "audio", audio: { id: "5", mime_type: "audio/ogg; codecs=opus", voice: true } }).attachments, [{ type: "audio", media_id: "5", mime: "audio/ogg", voice: true }]);
  assert.match(one({ type: "unsupported", errors: [{ code: 131051 }] }).body, /only shows on your phone/);
  assert.match(one({ type: "unsupported", errors: [{ code: 131060 }] }).body, /Check your phone/);
});

test("other kinds become words", () => {
  assert.equal(one({ type: "location", location: { latitude: 3.1, longitude: 101.6, name: "Kedai" } }).body, "Location\nKedai\nhttps://maps.google.com/?q=3.1,101.6");
  assert.equal(one({ type: "contacts", contacts: [{ name: { formatted_name: "Abu" }, phones: [{ phone: "+60 1" }] }] }).body, "Contact\nAbu +60 1");
  assert.equal(one({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "1", title: "Yes" } } }).body, "Yes");
  assert.equal(one({ type: "text", text: { body: "a\u0000b" } }).body, "ab");
});

test("reactions, edits and deletions point at their message", () => {
  assert.deepEqual(one({ type: "reaction", reaction: { message_id: "t", emoji: "👍" } }), { kind: "reaction", target: "t", emoji: "👍", dir: "in", ids: ["60111", "MY.a"], phone: "60111", user: "MY.a" });
  assert.equal(one({ type: "reaction", reaction: { message_id: "t" } }).emoji, "");
  assert.equal(one({ type: "edit", edit: { original_message_id: "t", message: { type: "text", text: { body: "new" } } } }).body, "new");
  assert.equal(one({ type: "revoke", revoke: { original_message_id: "t" } }).target, "t");
});

test("a changed number keeps both ids", () => {
  const r = one({ type: "system", system: { type: "user_changed_number", wa_id: "60222", user_id: "MY.b", previous_user_id: "MY.a" } });
  assert.deepEqual(r, { kind: "number", ids: ["60111", "MY.a", "60222", "MY.b"], phone: "60222", user: "MY.b" });
});

test("delivery marks with price and reason", () => {
  const got = parse(wrap("messages", { statuses: [
    { id: "s", status: "played", timestamp: "5", recipient_id: "60111", biz_opaque_callback_data: "ref", pricing: { type: "regular", category: "service", billable: true } },
    { id: "f", status: "failed", timestamp: "6", recipient_user_id: "MY.a", errors: [{ code: 131042, message: "x" }] },
    { id: "d", status: "deleted" },
  ] })).live[0].rows;
  assert.equal(got.length, 2);
  assert.deepEqual(got[0], { kind: "status", id: "s", ref: "ref", status: "read", at: 5, to: "60111", pricing: { type: "regular", category: "service", subtype: "" } });
  assert.deepEqual([got[1].to, got[1].code, got[1].error], ["MY.a", 131042, whatsappError(131042)]);
});

test("replies typed on the phone are ours", () => {
  const r = parse(wrap("smb_message_echoes", { message_echoes: [{ from: "60123456789", to: "60111", to_user_id: "MY.a", id: "e", timestamp: "7", type: "text", text: { body: "ok" } }] })).live[0].rows[0];
  assert.deepEqual([r.dir, r.source, r.name, r.ids, r.body], ["out", "phone", null, ["60111", "MY.a"], "ok"]);
});

test("the phone's address book", () => {
  const rows = parse(wrap("smb_app_state_sync", { state_sync: [
    { type: "contact", contact: { full_name: "Pak Abu", first_name: "Abu", phone_number: "60111", user_id: "MY.a" }, action: "add" },
    { type: "contact", contact: { phone_number: "60222" }, action: "remove" },
  ] })).live[0].rows;
  assert.deepEqual(rows.map((r) => [r.ids, r.name, r.remove ?? false]), [[["60111", "MY.a"], "Pak Abu", false], [["60222"], "", true]]);
});

test("older chats, who wrote what, and late files", () => {
  const h = { metadata: { phase: 0, chunk_order: 1, progress: 55 }, threads: [{ id: "60111", context: { wa_id: "60111", user_id: "MY.a", username: "siti" }, messages: [
    { from: "60123456789", to: "60111", id: "h1", timestamp: "10", type: "text", text: { body: "hello" }, history_context: { status: "READ" } },
    { from: "60111", id: "h2", timestamp: "11", type: "media_placeholder", history_context: { status: "delivered" } },
    { from: "60123456789", id: "h3", timestamp: "12", type: "text", text: { body: "no" }, history_context: { status: "ERROR" } },
  ] }] };
  const got = parse(wrap("history", { history: [h] })).imports[0];
  assert.deepEqual([got.progress, got.threads[0].ids, got.threads[0].name], [55, ["60111", "MY.a"], "@siti"]);
  assert.deepEqual(got.threads[0].messages.map((m) => [m.id, m.dir, m.delivery, m.failed, m.attachments.length]), [["h1", "out", "read", false, 0], ["h2", "in", "delivered", false, 1], ["h3", "out", "sent", true, 0]]);
  const late = parse(wrap("history", { message_echoes: [{ from: "60123456789", to: "60111", id: "h9", timestamp: "10", type: "image", image: { id: "77", mime_type: "image/jpeg" } }] })).imports[0];
  assert.deepEqual([late.progress, late.threads[0].messages[0].dir, late.threads[0].messages[0].attachments[0].media_id], [null, "out", "77"]);
  const many = parse(wrap("history", { history: [{ metadata: { progress: 100 }, threads: Array.from({ length: 120 }, (_, i) => ({ id: String(60000 + i), messages: [{ from: "60001", id: `x${i}`, timestamp: "1", type: "text", text: { body: "a" } }] })) }] })).imports;
  assert.deepEqual(many.map((i) => [i.threads.length, i.progress]), [[50, null], [50, null], [20, 100]]);
  assert.deepEqual(parse(wrap("history", { history: [{ errors: [{ code: 2593109 }] }] })).history, [{ phone: "111", state: "declined" }]);
});

test("account news", () => {
  const got = parse({ object: "whatsapp_business_account", entry: [{ id: "w1", changes: [
    { field: "account_update", value: { event: "PARTNER_REMOVED", waba_info: { waba_id: "w9" }, disconnection_info: { reason: "PRIMARY_INACTIVITY" } } },
    { field: "account_update", value: { event: "ACCOUNT_RECONNECTED" } },
    { field: "account_update", value: { event: "VERIFIED_ACCOUNT" } },
  ] }] }).accounts;
  assert.equal(got.length, 2);
  assert.match(String(got[0].reason), /14 days/);
  assert.deepEqual(got[1], { waba: "w1", reason: null });
});

test("other updates, groups and nonsense are left alone", () => {
  assert.deepEqual(parse({ object: "page" }).live, []);
  assert.deepEqual(parse(null as never).live, []);
  assert.deepEqual(parse(wrap("messages", { contacts: [contact], messages: [msg({ type: "text", group_id: "g", text: { body: "x" } })] })).live, []);
});

test("errors in plain words", () => {
  assert.match(whatsappError(131047), /24 hours/);
  assert.match(whatsappError(230), /not allowed/);
  assert.equal(whatsappError(99999, "Odd thing"), "WhatsApp said: Odd thing");
  assert.ok(whatsappBusy(130429) && !whatsappBusy(131047));
});

test("a pressed button or list row keeps its id", () => {
  const b = one({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "a:welcome:x", title: "Prices" } }, context: { id: "wamid.A" } });
  assert.deepEqual([b.body, b.press, b.reply_to], ["Prices", "a:welcome:x", "wamid.A"]);
  assert.equal(one({ type: "interactive", interactive: { type: "list_reply", list_reply: { id: "a:welcome:y", title: "Hours" } } }).press, "a:welcome:y");
  assert.ok(!("press" in one({ type: "text", text: { body: "hi" } })));
});

test("a template's button: our id counts, its own words do not", () => {
  assert.equal(one({ type: "button", button: { text: "Stop promotions", payload: "promo_stop" } }).press, "promo_stop");
  const plain = one({ type: "button", button: { text: "Yes", payload: "Yes" } });
  assert.ok(plain.body === "Yes" && !("press" in plain));
});

test("what Meta decided about a template", () => {
  const news = (field: string, value: Record<string, unknown>) =>
    parse({ object: "whatsapp_business_account", entry: [{ id: "w1", changes: [{ field, value: { message_template_id: "1234567890123456", ...value } }] }] }).templates;
  const id = "1234567890123456";
  assert.deepEqual(news("message_template_status_update", { event: "APPROVED", reason: "NONE" }), [{ waba: "w1", event: { id, status: "approved", reason: null, advice: null } }]);
  assert.deepEqual(news("message_template_status_update", { event: "REJECTED", reason: "INVALID_FORMAT", rejection_info: { reason: "Bad blank.", recommendation: "Fix it." } })[0].event,
    { id, status: "rejected", reason: "INVALID_FORMAT", advice: "Bad blank. Fix it." });
  assert.deepEqual(news("message_template_quality_update", { new_quality_score: "RED" })[0].event, { id, quality: "red" });
  assert.deepEqual(news("template_category_update", { new_category: "UTILITY", correct_category: "MARKETING" })[0].event, { id, next: "marketing" });
  assert.deepEqual(news("template_category_update", { previous_category: "UTILITY", new_category: "MARKETING" })[0].event, { id, category: "marketing", next: null });
  assert.deepEqual(news("message_template_components_update", {}), []);
});

test("stop and start pressed inside WhatsApp", () => {
  const got = parse(wrap("user_preferences", { contacts: [contact], user_preferences: [
    { wa_id: "60111", user_id: "MY.a", category: "marketing_messages", value: "stop", timestamp: 1700000000 },
    { wa_id: "60111", category: "other", value: "stop", timestamp: 1 },
  ] }));
  assert.deepEqual(got.choices, [{ phone: "111", ids: ["60111", "MY.a"], value: "stop", at: 1700000000 }]);
  assert.deepEqual(got.live, []);
});
