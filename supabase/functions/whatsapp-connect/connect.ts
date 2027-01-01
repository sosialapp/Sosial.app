/**
 * Connecting a WhatsApp Business number (p364): what happens between Meta's
 * window closing and the first message. Talks to Meta and the database only
 * through `Deps`, so every path is tested.
 */
import { whatsappError } from "../_shared/whatsappErrors.ts";

type Any = Record<string, any>;
export interface GraphAnswer {
  ok: boolean;
  body: Any;
}
export interface Deps {
  graph: (method: "GET" | "POST", path: string, token: string, data?: Any) => Promise<GraphAnswer>;
  /** Trades Meta's one-time code for this business's own login. */
  exchange: (code: string) => Promise<{ token: string; expiresIn: number | null } | { error: string }>;
  /** Keeps the login safe while someone with several numbers picks one. */
  hold: (value: Any) => Promise<string>;
  take: (id: string) => Promise<Any | null>;
  save: (channel: Any) => Promise<{ id: string } | { error: string }>;
  mark: (channelId: string, patch: { error?: string; metadata?: Any }) => Promise<void>;
  /** Six digits that are always the same for one number. */
  pin: (phoneId: string) => Promise<string>;
  now: () => number;
  /** Our Meta app: a key made for another app would not bring messages here. */
  appId: string;
}
export interface Input {
  who: string;
  code?: string;
  ticket?: string;
  /**
   * A system user key, for a number in the business that owns our Meta app:
   * Meta's window does not let that business be chosen. Testers only.
   */
  key?: string;
  wabaId?: string;
  phoneId?: string;
  /** Connecting this number again: any other one is refused. */
  expect?: string;
  zone?: string;
}
export interface NumberChoice {
  id: string;
  phone: string;
  name: string;
}
export type Result =
  | { ok: true; id: string; name: string; phone: string }
  | { ok: false; error: string }
  | { ok: false; choose: NumberChoice[]; ticket: string };

const PHONE_FIELDS = "id,display_phone_number,verified_name,is_on_biz_app,platform_type,status,quality_rating";
const ID = /^\d{5,25}$/;
const no = (error: string): Result => ({ ok: false, error });
const metaError = (b: Any): { code: number; text: string } => {
  const e = (b?.error ?? {}) as Any;
  return { code: Number(e.error_subcode && Number(e.code) === 100 ? e.error_subcode : e.code ?? -1), text: String(e.error_user_msg || e.message || "") };
};
const say = (b: Any): string => {
  const e = metaError(b);
  return whatsappError(e.code, e.text);
};

/** The WhatsApp accounts this login may manage, when Meta's window did not say. */
async function accounts(d: Deps, token: string): Promise<string[]> {
  const r = await d.graph("GET", `debug_token?input_token=${encodeURIComponent(token)}`, "app");
  const scopes = Array.isArray(r.body?.data?.granular_scopes) ? r.body.data.granular_scopes : [];
  const ids = scopes.filter((s: Any) => s?.scope === "whatsapp_business_management" || s?.scope === "whatsapp_business_messaging")
    .flatMap((s: Any) => (Array.isArray(s.target_ids) ? s.target_ids.map(String) : []));
  return [...new Set<string>(ids)].filter((x) => ID.test(x)).slice(0, 20);
}

/** Whether a system user key is good for us, and until when. */
async function readKey(d: Deps, key: string): Promise<{ expiresAt: string | null } | { error: string }> {
  const r = await d.graph("GET", `debug_token?input_token=${encodeURIComponent(key)}`, "app");
  const k = (r.body?.data ?? {}) as Any;
  if (!r.ok || k.is_valid !== true) return { error: "Meta does not know this key. Copy the whole key, or make a new one." };
  if (String(k.app_id) !== d.appId) return { error: "This key belongs to another app. Make it again and pick the app Sosial." };
  // A person's own login ends when they change their password; this one must not.
  if (k.type !== "SYSTEM_USER") return { error: "This is not a system user key. Make it under System users in Meta's business settings." };
  const scopes: string[] = Array.isArray(k.scopes) ? k.scopes.map(String) : [];
  const missing = ["whatsapp_business_management", "whatsapp_business_messaging"].filter((s) => !scopes.includes(s));
  if (missing.length) return { error: `This key misses a permission: ${missing.join(" and ")}. Make it again and tick it.` };
  const ends = Number(k.expires_at) || 0;
  return { expiresAt: ends > 0 ? new Date(ends * 1000).toISOString() : null };
}

export function health(waba: Any | null, number: Any | null): Any {
  const info = number?.health_status ?? waba?.health_status;
  const entities: Any[] = Array.isArray(info?.entities) ? info.entities : [];
  const bad = entities.find((e) => e?.can_send_message === "BLOCKED");
  const account = entities.find((e) => e?.entity_type === "WABA");
  const why = bad?.errors?.[0];
  return {
    waCurrency: typeof waba?.currency === "string" ? waba.currency : undefined,
    // Meta tells only its large partners about the card itself (asking fails the
    // whole read), but the account's health has 141006 while no card works.
    waCard: account ? !(account.errors ?? []).some((e: Any) => Number(e?.error_code) === 141006) : undefined,
    waVerified: typeof waba?.business_verification_status === "string" ? waba.business_verification_status : undefined,
    waHealth: info?.can_send_message
      ? { state: String(info.can_send_message), ...(why ? { why: [why.error_description, why.possible_solution].filter(Boolean).join(" ").slice(0, 300) } : {}) }
      : undefined,
  };
}

/**
 * Asks Meta for the contacts and up to 6 months of chats of a number that is on
 * the WhatsApp Business app. Meta takes this once, within 24 hours of the number
 * joining. What it says to a no is kept, or nobody can tell why nothing came.
 */
export async function askHistory(d: Pick<Deps, "graph">, phoneId: string, token: string): Promise<{ ok: true } | { ok: false; error: string; code: string }> {
  await d.graph("POST", `${phoneId}/smb_app_data`, token, { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" });
  const r = await d.graph("POST", `${phoneId}/smb_app_data`, token, { messaging_product: "whatsapp", sync_type: "history" });
  if (r.ok) return { ok: true };
  const e = (r.body?.error ?? {}) as Any;
  const said = [e.error_user_msg || e.message, e.error_data?.details].filter(Boolean).map(String).join(" ").replace(/\s+/g, " ").trim().slice(0, 300);
  const code = [e.code, e.error_subcode].filter((x) => x !== undefined && x !== null).join("/") || "?";
  return { ok: false, code, error: `Meta did not share the older chats. It said: ${said || "nothing"} (${code})` };
}

export async function connect(d: Deps, input: Input): Promise<Result> {
  let token = "";
  let expiresAt: string | null = null;
  let wabas: string[] = [];

  if (input.ticket) {
    const held = await d.take(input.ticket);
    if (!held || held.who !== input.who || d.now() - Number(held.at) > 15 * 60_000) return no("That took too long. Press Connect and do it once more.");
    token = String(held.token);
    expiresAt = held.expiresAt ?? null;
    wabas = held.wabas ?? [];
  } else if (input.key) {
    if (!input.wabaId || !ID.test(input.wabaId)) return no("Write the ID of the WhatsApp account too. It is a long number in WhatsApp Manager.");
    const k = await readKey(d, input.key);
    if ("error" in k) return no(k.error);
    token = input.key;
    expiresAt = k.expiresAt;
    wabas = [input.wabaId];
  } else {
    if (!input.code) return no("Meta did not finish. Press Connect and do it once more.");
    const got = await d.exchange(input.code);
    if ("error" in got) return no(got.error);
    token = got.token;
    expiresAt = got.expiresIn ? new Date(d.now() + got.expiresIn * 1000).toISOString() : null;
    // What the browser said is only a hint: Meta refuses an account that is not theirs.
    wabas = input.wabaId && ID.test(input.wabaId) ? [input.wabaId] : await accounts(d, token);
  }
  if (!wabas.length) return no("Meta did not share a WhatsApp account. Press Connect and allow Sosial to manage your WhatsApp.");

  const numbers: { waba: string; n: Any }[] = [];
  let refused: Any | null = null;
  for (const waba of wabas) {
    const r = await d.graph("GET", `${waba}/phone_numbers?fields=${PHONE_FIELDS}&limit=100`, token);
    if (!r.ok) refused = r.body;
    else for (const n of Array.isArray(r.body?.data) ? r.body.data : []) if (ID.test(String(n?.id))) numbers.push({ waba, n });
  }
  if (!numbers.length) return no(refused ? say(refused) : "This WhatsApp account has no phone number yet. Add one in Meta's window, then connect again.");

  const want = input.phoneId || input.expect;
  let pick = want ? numbers.find((x) => String(x.n.id) === want) : undefined;
  if (input.expect && (!pick || String(pick.n.id) !== input.expect)) {
    return no("That is a different number. Choose the same number as before, or use Connect a number to add this one.");
  }
  if (!pick && numbers.length === 1) pick = numbers[0];
  if (!pick) {
    const ticket = await d.hold({ who: input.who, token, expiresAt, wabas, at: d.now() });
    return {
      ok: false,
      ticket,
      choose: numbers.map(({ n }) => ({ id: String(n.id), phone: String(n.display_phone_number ?? ""), name: String(n.verified_name ?? "") })),
    };
  }

  const { waba, n } = pick;
  const phoneId = String(n.id);
  const onPhone = n.is_on_biz_app === true;
  // A number still used in the WhatsApp Business app must not be registered again.
  if (!onPhone && !(n.platform_type === "CLOUD_API" && n.status === "CONNECTED")) {
    const r = await d.graph("POST", `${phoneId}/register`, token, { messaging_product: "whatsapp", pin: await d.pin(phoneId) });
    if (!r.ok) {
      const code = metaError(r.body).code;
      return no(code === 133005
        ? "This number has its own WhatsApp PIN. Turn off two-step verification for it in WhatsApp Manager, then connect again."
        : say(r.body));
    }
  }

  const [w, h] = await Promise.all([
    d.graph("GET", `${waba}?fields=name,currency,business_verification_status`, token),
    d.graph("GET", `${phoneId}?fields=health_status`, token),
  ]);
  const name = String(n.verified_name || (w.ok ? w.body.name : "") || "WhatsApp");
  const phone = String(n.display_phone_number ?? "");
  const saved = await d.save({
    external_id: phoneId,
    display_name: name,
    handle: phone,
    access_token: token,
    expires_at: expiresAt,
    metadata: JSON.parse(JSON.stringify({
      wabaId: waba,
      waOnPhone: onPhone,
      waOff: null,
      waZone: input.zone,
      ...health(w.ok ? w.body : null, h.ok ? h.body : null),
      ...(onPhone ? {} : { waHistory: "none" }),
    })),
  });
  if ("error" in saved) return no(saved.error);

  // From here messages come in. Without this nothing would, so say so.
  const sub = await d.graph("POST", `${waba}/subscribed_apps`, token);
  if (!sub.ok) {
    const error = `Meta did not turn on messages for this number. ${say(sub.body)}`;
    await d.mark(saved.id, { error });
    return no(error);
  }
  if (onPhone) {
    const old = await askHistory(d, phoneId, token);
    // Connecting again: a no must not hide that the chats came in the first time.
    if (old.ok || !input.expect) await d.mark(saved.id, { metadata: { waHistory: old.ok ? "waiting" : "failed" } });
    if (!old.ok) console.error(`whatsapp-connect: older chats refused (${old.code})`);
  }
  return { ok: true, id: saved.id, name, phone };
}
