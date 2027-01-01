/**
 * Meta's WhatsApp updates as plain rows for whatsapp_ingest / whatsapp_import
 * (p364). No network and no database here, so all of it is tested.
 */
import { whatsappError } from "../_shared/whatsappErrors.ts";
import { templateStatus } from "../_shared/whatsappTemplates.ts";

type Any = Record<string, any>;

export interface Attachment {
  type: string;
  media_id?: string;
  mime?: string;
  name?: string;
  voice?: boolean;
}
export interface Thread {
  ids: string[];
  phone: string | null;
  user: string | null;
  name: string | null;
  messages: Any[];
}
export interface Parsed {
  /** In order, per number. */
  live: { phone: string; rows: Any[] }[];
  imports: { phone: string; threads: Thread[]; progress: number | null }[];
  history: { phone: string; state: string }[];
  accounts: { waba: string; reason: string | null }[];
  /** What Meta decided about a template (p375), for whatsapp_template_event. */
  templates: { waba: string; event: Any }[];
  /** "Stop promotions" or "start again", pressed inside WhatsApp. */
  choices: { phone: string; ids: string[]; value: "stop" | "resume"; at: number | null }[];
}

const MEDIA = new Set(["image", "video", "audio", "document", "sticker"]);
// The database cannot hold a zero character.
const str = (v: unknown): string => (typeof v === "string" ? v.replaceAll("\0", "") : typeof v === "number" ? String(v) : "");
const digits = (v: unknown): string => str(v).replace(/\D/g, "");
const ids = (...v: unknown[]): string[] => [...new Set(v.map(str).filter(Boolean))];
const arr = (v: unknown): Any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

/** The words and files of one message. */
export function content(m: Any): { body: string; attachments: Attachment[] } {
  const type = str(m.type);
  const part = (m[type] && typeof m[type] === "object" ? m[type] : {}) as Any;
  const say = (body: string) => ({ body, attachments: [] });
  if (MEDIA.has(type)) {
    if (!str(part.id)) return { body: str(part.caption), attachments: [{ type: "placeholder" }] };
    return {
      body: str(part.caption),
      attachments: [{
        type,
        media_id: str(part.id),
        ...(str(part.mime_type) ? { mime: str(part.mime_type).split(";")[0].trim() } : {}),
        ...(str(part.filename) ? { name: str(part.filename).slice(0, 200) } : {}),
        ...(part.voice === true ? { voice: true } : {}),
      }],
    };
  }
  switch (type) {
    case "text":
      return say(str(part.body));
    case "media_placeholder":
      return { body: "", attachments: [{ type: "placeholder" }] };
    case "button":
      return say(str(part.text) || str(part.payload));
    case "interactive": {
      const r = (part.button_reply ?? part.list_reply ?? {}) as Any;
      const sent = str((part.body as Any)?.text);
      return say(str(r.title) ? [str(r.title), str(r.description)].filter(Boolean).join("\n") : sent || "Answered a form.");
    }
    case "location": {
      const at = `https://maps.google.com/?q=${Number(part.latitude)},${Number(part.longitude)}`;
      return say(["Location", str(part.name), str(part.address), at].filter(Boolean).join("\n"));
    }
    case "contacts": {
      const people = arr(m.contacts).map((c) => {
        const name = str((c.name as Any)?.formatted_name) || str((c.name as Any)?.first_name);
        return [name, ...arr(c.phones).map((p) => str(p.phone) || str(p.wa_id))].filter(Boolean).join(" ");
      }).filter(Boolean);
      return say(["Contact", ...people].join("\n"));
    }
    case "order": {
      const items = arr(part.product_items);
      return say(["Order", `${items.length} ${items.length === 1 ? "item" : "items"}`, str(part.text)].filter(Boolean).join("\n"));
    }
    case "template":
      return say("Sent a template. Open your phone to see it.");
    default:
      return say("This kind of message only shows on your phone.");
  }
}

/** The message this one answers (a quote), by its WhatsApp id. */
const quoted = (m: Any): { reply_to?: string } => (str(m.context?.id) ? { reply_to: str(m.context.id).slice(0, 300) } : {});

/** The button or list row they pressed, by the id we gave it. A template's button
 *  without an id of ours says its own words again. */
const pressed = (m: Any): { press?: string } => {
  const id = str(m.type) === "interactive" ? str(m.interactive?.button_reply?.id) || str(m.interactive?.list_reply?.id)
    : str(m.type) === "button" && str(m.button?.payload) !== str(m.button?.text) ? str(m.button?.payload) : "";
  return id ? { press: id.slice(0, 256) } : {};
};

/** Meta's news about one template, or null for a field that is not about one. */
function templateNews(field: string, v: Any): Any | null {
  const id = str(v.message_template_id);
  if (!id) return null;
  if (field === "message_template_status_update") {
    const status = templateStatus(v.event);
    const why = [str(v.rejection_info?.reason), str(v.rejection_info?.recommendation)].filter(Boolean).join(" ") || str(v.other_info?.description);
    const code = str(v.reason).toUpperCase();
    return { id, status, reason: code && code !== "NONE" ? code : null, advice: ["rejected", "paused", "disabled"].includes(status) && why ? why.slice(0, 500) : null };
  }
  if (field === "message_template_quality_update") {
    const q = str(v.new_quality_score).toLowerCase();
    return { id, quality: q && q !== "unknown" ? q : null };
  }
  if (field === "template_category_update") {
    // With correct_category it is only announced; Meta changes it a day later.
    const now = str(v.new_category).toLowerCase();
    const soon = str(v.correct_category).toLowerCase();
    return soon && soon !== now ? { id, next: soon } : now ? { id, category: now, next: null } : null;
  }
  return null;
}

/** One message, edit, deletion or reaction. `dir` is who wrote it. */
function messageRow(m: Any, dir: "in" | "out", who: { ids: string[]; phone: string | null; user: string | null; name: string | null }): Any | null {
  const base = { ids: who.ids, phone: who.phone, user: who.user };
  const type = str(m.type);
  if (type === "reaction") {
    return { kind: "reaction", target: str(m.reaction?.message_id), emoji: str(m.reaction?.emoji), dir, ...base };
  }
  if (type === "revoke") return { kind: "revoke", target: str(m.revoke?.original_message_id), ...base };
  if (type === "edit") {
    return { kind: "edit", target: str(m.edit?.original_message_id), body: content((m.edit?.message ?? {}) as Any).body, ...base };
  }
  if (!str(m.id)) return null;
  const c = content(m);
  const code = Number(arr(m.errors)[0]?.code);
  return {
    kind: "message",
    id: str(m.id),
    dir,
    at: Number(m.timestamp) || null,
    body: type === "unsupported" && code === 131060 ? whatsappError(131060) : c.body,
    attachments: c.attachments,
    ...quoted(m),
    ...(dir === "in" ? pressed(m) : {}),
    name: who.name,
    ...base,
  };
}

function customer(phone: unknown, user: unknown, parent: unknown, contacts: Any[]) {
  const p = digits(phone) || null;
  const u = str(user) || null;
  const c = contacts.find((x) => (p && digits(x.wa_id) === p) || (u && str(x.user_id) === u)) ??
    (contacts.length === 1 ? contacts[0] : undefined);
  const phoneOut = p ?? (digits(c?.wa_id) || null);
  const userOut = u ?? (str(c?.user_id) || null);
  const username = str(c?.profile?.username);
  return {
    ids: ids(phoneOut, userOut, parent, c?.parent_user_id),
    phone: phoneOut,
    user: userOut,
    name: str(c?.profile?.name) || (username ? `@${username}` : "") || null,
  };
}

const OFF: Record<string, string> = {
  ACCOUNT_DISCONNECTED: "This number was disconnected from Sosial in WhatsApp. Connect it again to keep receiving messages.",
  BUSINESS_DOWNGRADE: "This number moved back to the normal WhatsApp app. Sosial needs the WhatsApp Business app.",
  CHANGE_NUMBER: "The phone changed its number, so WhatsApp disconnected Sosial. Connect the new number.",
  COMPANION_INACTIVITY: "WhatsApp disconnected Sosial after a long time without use. Connect it again.",
  PRIMARY_INACTIVITY: "The WhatsApp Business app was not opened on the phone for about 14 days, so WhatsApp disconnected Sosial. Open the app, then connect again.",
  USER_RE_REGISTERED: "WhatsApp was set up again on the phone, which disconnected Sosial. Connect it again.",
};

const PER_CALL = 200;

export function parse(body: Any): Parsed {
  const out: Parsed = { live: [], imports: [], history: [], accounts: [], templates: [], choices: [] };
  if (body?.object !== "whatsapp_business_account") return out;
  const live = (phone: string, rows: (Any | null)[]) => {
    const keep = rows.filter((r): r is Any => !!r && (r.kind !== "message" || r.ids.length > 0));
    for (let i = 0; i < keep.length; i += PER_CALL) out.live.push({ phone, rows: keep.slice(i, i + PER_CALL) });
  };

  for (const entry of arr(body.entry)) {
    for (const change of arr(entry.changes)) {
      const field = str(change.field);
      const v = (change.value ?? {}) as Any;
      const phone = str(v.metadata?.phone_number_id);
      const ours = digits(v.metadata?.display_phone_number);
      const contacts = arr(v.contacts);

      if (field === "account_update") {
        const event = str(v.event);
        const waba = str(v.waba_info?.waba_id) || str(entry.id);
        if (event === "PARTNER_REMOVED" || event === "ACCOUNT_OFFBOARDED") {
          const why = str(v.disconnection_info?.reason);
          out.accounts.push({ waba, reason: OFF[why] ?? "WhatsApp disconnected this number from Sosial. Connect it again to keep receiving messages." });
        } else if (event === "ACCOUNT_RECONNECTED") out.accounts.push({ waba, reason: null });
        continue;
      }
      const news = templateNews(field, v);
      if (news) out.templates.push({ waba: str(entry.id), event: news });
      if (!phone) continue;

      if (field === "messages") {
        const rows: (Any | null)[] = [];
        for (const m of arr(v.messages)) {
          // A group chat is not one customer: leave it to the phone.
          if (str(m.group_id)) continue;
          const who = customer(m.from, m.from_user_id, m.from_parent_user_id, contacts);
          if (str(m.type) === "system") {
            const s = (m.system ?? {}) as Any;
            rows.push({
              kind: "number",
              ids: ids(...who.ids, digits(s.wa_id), s.user_id, s.previous_user_id, s.parent_user_id, s.previous_parent_user_id),
              phone: digits(s.wa_id) || null,
              user: str(s.user_id) || null,
            });
            continue;
          }
          rows.push(messageRow(m, "in", who));
        }
        for (const s of arr(v.statuses)) {
          const status = str(s.status) === "played" ? "read" : str(s.status);
          if (!["sent", "delivered", "read", "failed"].includes(status) || str(s.recipient_type) === "group") continue;
          const e = arr(s.errors)[0];
          rows.push({
            kind: "status",
            id: str(s.id),
            ref: str(s.biz_opaque_callback_data) || null,
            status,
            at: Number(s.timestamp) || null,
            to: digits(s.recipient_id) || str(s.recipient_user_id),
            ...(e ? { code: Number(e.code) || null, error: whatsappError(Number(e.code), str(e.error_data?.details) || str(e.message) || str(e.title)) } : {}),
            ...(s.pricing && typeof s.pricing === "object"
              ? { pricing: { type: str(s.pricing.type), category: str(s.pricing.category), subtype: str(s.pricing.subtype) } }
              : {}),
          });
        }
        live(phone, rows);
      } else if (field === "user_preferences") {
        for (const p of arr(v.user_preferences)) {
          const value = str(p.value);
          const who = customer(p.wa_id, p.user_id, null, contacts);
          if (str(p.category) === "marketing_messages" && (value === "stop" || value === "resume") && who.ids.length) {
            out.choices.push({ phone, ids: who.ids, value, at: Number(p.timestamp) || null });
          }
        }
      } else if (field === "smb_message_echoes") {
        live(phone, arr(v.message_echoes).filter((m) => !str(m.group_id)).map((m) => {
          const row = messageRow(m, "out", customer(m.to, m.to_user_id, m.to_parent_user_id, contacts));
          return row?.kind === "message" ? { ...row, name: null, source: "phone" } : row;
        }));
      } else if (field === "smb_app_state_sync") {
        live(phone, arr(v.state_sync).filter((s) => str(s.type) === "contact").map((s) => {
          const c = (s.contact ?? {}) as Any;
          return {
            kind: "contact",
            ids: ids(digits(c.phone_number), c.user_id, c.parent_user_id),
            phone: digits(c.phone_number) || null,
            user: str(c.user_id) || null,
            name: str(c.full_name) || str(c.first_name),
            ...(str(s.action) === "remove" ? { remove: true } : {}),
          };
        }));
      } else if (field === "history") {
        for (const h of arr(v.history)) {
          if (arr(h.errors).length) {
            out.history.push({ phone, state: Number(arr(h.errors)[0].code) === 2593109 ? "declined" : "failed" });
            continue;
          }
          const threads = arr(h.threads).map((t) => oldThread(t, ours, contacts)).filter((t): t is Thread => !!t);
          const p = Number(h.metadata?.progress);
          const progress = Number.isFinite(p) && h.metadata?.progress !== undefined ? Math.min(100, Math.max(0, Math.round(p))) : null;
          for (let i = 0; i === 0 || i < threads.length; i += 50) {
            const last = i + 50 >= threads.length;
            out.imports.push({ phone, threads: threads.slice(i, i + 50), progress: last ? progress : null });
          }
        }
        // Files of the last two weeks follow on their own, one message each.
        const files: Thread[] = [];
        for (const m of [...arr(v.message_echoes), ...arr(v.messages)]) {
          const own = digits(m.from) === ours && !!ours;
          const who = own ? customer(m.to, m.to_user_id, null, contacts) : customer(m.from, m.from_user_id, null, contacts);
          const row = oldMessage(m, own ? "out" : "in");
          if (row && who.ids.length) files.push({ ...who, messages: [row] });
        }
        if (files.length) out.imports.push({ phone, threads: files, progress: null });
      }
    }
  }
  return out;
}

function oldMessage(m: Any, dir: "in" | "out"): Any | null {
  const type = str(m.type);
  if (!str(m.id) || !Number(m.timestamp) || ["reaction", "revoke", "edit", "system"].includes(type)) return null;
  const said = str(m.history_context?.status).toLowerCase();
  const c = content(m);
  return {
    id: str(m.id),
    dir,
    at: Number(m.timestamp),
    body: c.body,
    attachments: c.attachments,
    delivery: said === "played" ? "read" : ["delivered", "read"].includes(said) ? said : "sent",
    failed: said === "error",
    ...quoted(m),
  };
}

function oldThread(t: Any, ours: string, contacts: Any[]): Thread | null {
  const c = (t.context ?? {}) as Any;
  if (str(t.group_id) || str(c.group_id)) return null;
  const phone = digits(c.wa_id) || digits(t.id) || null;
  const who = customer(phone, c.user_id, c.parent_user_id, contacts.length > 1 ? contacts : []);
  if (!who.ids.length) return null;
  const messages = arr(t.messages).map((m) => {
    const from = digits(m.from);
    return oldMessage(m, ours && from === ours ? "out" : "in");
  }).filter((m): m is Any => !!m);
  return { ...who, name: who.name ?? (str(c.username) ? `@${str(c.username)}` : null), messages };
}
