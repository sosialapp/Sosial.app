/**
 * WhatsApp templates (p375): messages Meta approves before they may go out.
 * What one looks like, what Meta would refuse, and Meta's own format for
 * creating and sending it. No network and no database here.
 *
 * The same file sits in supabase/functions/_shared, apps/web/src/lib and
 * apps/worker/src; tests keep them alike. Change all three together.
 */

export type TemplateCategory = "utility" | "marketing";
export type HeaderKind = "none" | "text" | "image" | "video" | "document";
export type TemplateButton =
  | { type: "reply"; text: string }
  | { type: "url"; text: string; url: string }
  | { type: "phone"; text: string; phone: string }
  | { type: "code"; code: string };

/** A template as a person writes it. {{name}} is a blank, filled in for each customer. */
export interface TemplateDraft {
  name: string;
  language: string;
  category: TemplateCategory;
  header: { kind: HeaderKind; text: string };
  body: string;
  footer: string;
  buttons: TemplateButton[];
  /** What Meta's reviewer sees in each blank. */
  examples: Record<string, string>;
}

type Any = Record<string, any>;
/** What we need to know about a stored template to show or send it. */
export interface StoredTemplate {
  name: string;
  language: string;
  format: string;
  components: Any[];
}

export const BODY_MAX = 1024;
export const HEADER_MAX = 60;
export const FOOTER_MAX = 60;
/** Meta takes 40, but longer ones are cut off on a phone. */
export const LABEL_MAX = 25;
export const CODE_MAX = 15;
export const NAME_MAX = 60;
export const EXAMPLE_MAX = 60;
/** How many of each button one template takes. More than three go behind a list. */
export const BUTTON_LIMITS: Record<TemplateButton["type"], number> = { reply: 3, url: 2, phone: 1, code: 1 };
/** What Meta takes on top of a template. */
export const HEADER_FILES: Record<string, { kind: HeaderKind; max: number }> = {
  "image/jpeg": { kind: "image", max: 5 * 1024 * 1024 },
  "image/png": { kind: "image", max: 5 * 1024 * 1024 },
  "video/mp4": { kind: "video", max: 16 * 1024 * 1024 },
  "application/pdf": { kind: "document", max: 16 * 1024 * 1024 },
};

/** Pressing this button ends promotions for that person. */
export const STOP_PRESS = "promo_stop";
export const STOP_LABELS: Record<string, string> = {
  en: "Stop promotions", ms: "Henti promosi", id: "Stop promosi", th: "หยุดรับโปรโมชัน", vi: "Ngừng khuyến mãi",
  zh: "停止推广消息", es: "Parar promociones", pt: "Parar promoções", fil: "Itigil ang promo", hi: "प्रमोशन बंद करें",
};
export const stopLabel = (language: string): string => STOP_LABELS[language.split("_")[0]] ?? STOP_LABELS.en;
export const isStopLabel = (text: string): boolean => {
  const t = text.trim().toLowerCase();
  return t === "stop" || Object.values(STOP_LABELS).some((l) => l.toLowerCase() === t);
};

export const LANGUAGES: [string, string][] = [
  ["en", "English"], ["en_US", "English (US)"], ["en_GB", "English (UK)"], ["ms", "Malay"], ["id", "Indonesian"], ["zh_CN", "Chinese (simplified)"],
  ["zh_TW", "Chinese (Taiwan)"], ["zh_HK", "Chinese (Hong Kong)"], ["ta", "Tamil"], ["th", "Thai"], ["vi", "Vietnamese"], ["fil", "Filipino"],
  ["ar", "Arabic"], ["bn", "Bengali"], ["nl", "Dutch"], ["fr", "French"], ["de", "German"], ["hi", "Hindi"], ["it", "Italian"], ["ja", "Japanese"],
  ["ko", "Korean"], ["pl", "Polish"], ["pt_BR", "Portuguese (Brazil)"], ["pt_PT", "Portuguese (Portugal)"], ["ru", "Russian"], ["es", "Spanish"],
  ["es_MX", "Spanish (Mexico)"], ["sw", "Swahili"], ["tr", "Turkish"], ["ur", "Urdu"],
];
export const languageName = (code: string): string => LANGUAGES.find(([c]) => c === code)?.[1] ?? code;

/** "Order ready" as Meta stores it: order_ready. */
export const metaName = (name: string): string =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, NAME_MAX);
export const titleOf = (name: string): string => {
  const t = name.replace(/_/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
/** "Order number" as a blank: order_number. Meta only takes letters there. */
export const blankName = (label: string): string => label.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
export const blankLabel = (key: string): string => (/^\d+$/.test(key) ? `Blank ${key}` : titleOf(key));

const BLANK = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
/** The blanks in a text, each once, in order. */
export const blanksIn = (text: string): string[] => [...new Set([...text.matchAll(BLANK)].map((m) => m[1]))];

const EXAMPLES: Record<string, string> = {
  name: "Siti", order_number: "A1024", date: "12 May", time: "3:00 PM", amount: "RM 50.00", product: "Blue dress", shop: "Kedai Siti", place: "Main Street 12",
};
export const exampleFor = (key: string): string => EXAMPLES[key] ?? "";

/* ------------------------------ before it goes to Meta -------------------- */

export type DraftPart = "name" | "header" | "body" | "examples" | "footer" | "buttons";
const EMOJI = /\p{Extended_Pictographic}/u;

/** The first thing Meta would refuse, in plain words, or null. */
export function draftProblem(d: TemplateDraft, hasFile: boolean): { at: DraftPart; text: string } | null {
  const no = (at: DraftPart, text: string) => ({ at, text });
  if (!metaName(d.name)) return no("name", "Give it a name with English letters or numbers. Customers do not see it.");

  const head = d.header.text.trim();
  if (d.header.kind === "text") {
    if (!head) return no("header", "Write the title, or take it off.");
    if (head.length > HEADER_MAX) return no("header", `The title can be up to ${HEADER_MAX} characters.`);
    if (/[\n*{}]/.test(head) || EMOJI.test(head)) return no("header", "The title takes plain words only: no emoji, stars, blanks or new lines.");
  } else if (d.header.kind !== "none" && !hasFile) {
    return no("header", `Add the ${d.header.kind === "image" ? "photo" : d.header.kind === "video" ? "video" : "PDF"}, or take it off.`);
  }

  const body = d.body.trim();
  if (!body) return no("body", "Write the message.");
  if (body.length > BODY_MAX) return no("body", `The message can be up to ${BODY_MAX.toLocaleString("en")} characters.`);
  const left = body.replace(/\{\{\s*[a-z_]+\s*\}\}/g, "\u0001");
  if (/\{\{|\}\}/.test(left)) return no("body", "A blank is not written right. Use the buttons under the message to add one.");
  if (/^[\s\p{P}]*\u0001/u.test(left) || /\u0001[\s\p{P}]*$/u.test(left)) return no("body", "Meta does not take a message that starts or ends with a blank. Write a few words before the first one and after the last one.");
  if (/\u0001\s*\u0001/.test(left)) return no("body", "Two blanks stand next to each other. Put a word between them.");
  const count = left.split("\u0001").length - 1;
  const words = left.replaceAll("\u0001", " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  // Meta does not say its exact rule; this many words has always been enough.
  if (count && !/[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff]/.test(left) && words < count * 3) return no("body", "There are too many blanks for so few words. Write a little more.");
  for (const key of blanksIn(body)) {
    const e = (d.examples[key] ?? "").trim();
    if (!e) return no("examples", `Write an example for "${blankLabel(key)}". Meta checks the message with it.`);
    if (/[{}]/.test(e)) return no("examples", `The example for "${blankLabel(key)}" must be normal words.`);
  }

  const foot = d.footer.trim();
  if (foot.length > FOOTER_MAX) return no("footer", `The small line can be up to ${FOOTER_MAX} characters.`);
  if (/[\n{}]/.test(foot)) return no("footer", "The small line takes one line without blanks.");

  const labels = new Set<string>();
  for (const type of Object.keys(BUTTON_LIMITS) as TemplateButton["type"][]) {
    if (d.buttons.filter((b) => b.type === type).length > BUTTON_LIMITS[type]) return no("buttons", "There are too many buttons of one kind.");
  }
  for (const b of d.buttons) {
    if (b.type === "code") {
      if (!/^[A-Za-z0-9]+$/.test(b.code.trim()) || b.code.trim().length > CODE_MAX) return no("buttons", `Write the code with letters and numbers only, up to ${CODE_MAX}.`);
      continue;
    }
    const text = b.text.trim();
    if (!text) return no("buttons", "Every button needs words.");
    if (text.length > LABEL_MAX) return no("buttons", `A button can say up to ${LABEL_MAX} characters.`);
    if (/[{}\n]/.test(text) || EMOJI.test(text)) return no("buttons", `Use plain words on "${text}", without emoji.`);
    if (labels.has(text.toLowerCase())) return no("buttons", `Two buttons say "${text}".`);
    labels.add(text.toLowerCase());
    if (b.type === "url") {
      const u = URL.canParse(b.url.trim()) ? new URL(b.url.trim()) : null;
      if (!u || u.protocol !== "https:" || !u.hostname.includes(".") || /[{}\s]/.test(b.url.trim()) || b.url.length > 2000) return no("buttons", `Write the full link for "${text}", starting with https://`);
      if (/(^|\.)(wa\.me|whatsapp\.com)$/.test(u.hostname)) return no("buttons", "Meta does not take links to WhatsApp here. Use a reply button instead.");
    }
    if (b.type === "phone" && !/^\+?[1-9]\d{6,18}$/.test(b.phone.replace(/[\s().-]/g, ""))) return no("buttons", `Write the phone number for "${text}" with its country code, like +60 12 345 6789.`);
  }
  return null;
}

/** Meta wants the reply buttons together, so they always come first. */
const inOrder = (buttons: TemplateButton[]): TemplateButton[] => [...buttons.filter((b) => b.type === "reply"), ...buttons.filter((b) => b.type !== "reply")];
const tidy = (text: string): string => text.trim().replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(BLANK, (_, k) => `{{${k}}}`);

/** The parts as Meta's create and edit calls take them. `handle`: the uploaded example file. */
export function metaComponents(d: TemplateDraft, handle?: string): Any[] {
  const out: Any[] = [];
  if (d.header.kind === "text") out.push({ type: "HEADER", format: "TEXT", text: d.header.text.trim() });
  else if (d.header.kind !== "none") out.push({ type: "HEADER", format: d.header.kind.toUpperCase(), example: { header_handle: [handle ?? ""] } });
  const text = tidy(d.body);
  const keys = blanksIn(text);
  out.push({
    type: "BODY", text,
    ...(keys.length ? { example: { body_text_named_params: keys.map((k) => ({ param_name: k, example: (d.examples[k] ?? "").trim() })) } } : {}),
  });
  if (d.footer.trim()) out.push({ type: "FOOTER", text: d.footer.trim() });
  if (d.buttons.length) {
    out.push({
      type: "BUTTONS",
      buttons: inOrder(d.buttons).map((b) =>
        b.type === "reply" ? { type: "QUICK_REPLY", text: b.text.trim() }
          : b.type === "url" ? { type: "URL", text: b.text.trim(), url: b.url.trim() }
          : b.type === "phone" ? { type: "PHONE_NUMBER", text: b.text.trim(), phone_number: b.phone.replace(/\D/g, "") }
          : { type: "COPY_CODE", example: b.code.trim() }),
    });
  }
  return out;
}

/** Whatever the browser sent, as a draft that is safe to read. */
export function readDraft(v: unknown): TemplateDraft {
  const d = (v && typeof v === "object" ? v : {}) as Any;
  const str = (x: unknown, max = 3000): string => (typeof x === "string" ? x.replaceAll("\0", "").slice(0, max) : "");
  const kind = str(d.header?.kind) as HeaderKind;
  const examples: Record<string, string> = {};
  const body = str(d.body);
  for (const k of blanksIn(body)) examples[k] = str(d.examples?.[k], EXAMPLE_MAX).replace(/\s+/g, " ").trim();
  return {
    name: str(d.name, 200),
    language: LANGUAGES.some(([c]) => c === d.language) ? d.language : "en",
    category: d.category === "utility" ? "utility" : "marketing",
    header: { kind: ["text", "image", "video", "document"].includes(kind) ? kind : "none", text: str(d.header?.text, 200) },
    body,
    footer: str(d.footer, 200),
    buttons: (Array.isArray(d.buttons) ? d.buttons : []).slice(0, 10).map((b: Any): TemplateButton | null =>
      b?.type === "reply" ? { type: "reply", text: str(b.text, 100) }
        : b?.type === "url" ? { type: "url", text: str(b.text, 100), url: str(b.url) }
        : b?.type === "phone" ? { type: "phone", text: str(b.text, 100), phone: str(b.phone, 40) }
        : b?.type === "code" ? { type: "code", code: str(b.code, 40) } : null).filter((b): b is TemplateButton => !!b),
    examples,
  };
}

/* ------------------------------ reading a stored one ---------------------- */

const list = (v: unknown): Any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const part = (t: { components: Any[] }, type: string): Any | undefined => list(t.components).find((c) => String(c.type).toUpperCase() === type);
const FILE_KINDS = ["image", "video", "document"];

export interface TemplateView {
  header: { kind: HeaderKind; text: string };
  body: string;
  footer: string;
  /** The words on each button, as the customer sees them. */
  buttons: { type: string; text: string }[];
}

export function viewOf(t: { components: Any[] }): TemplateView {
  const h = part(t, "HEADER");
  const format = String(h?.format ?? "").toLowerCase();
  return {
    header: { kind: h ? (FILE_KINDS.includes(format) ? (format as HeaderKind) : format === "text" ? "text" : "none") : "none", text: String(h?.text ?? "") },
    body: String(part(t, "BODY")?.text ?? ""),
    footer: String(part(t, "FOOTER")?.text ?? ""),
    buttons: list(part(t, "BUTTONS")?.buttons).map((b) => ({ type: String(b.type).toUpperCase(), text: String(b.text ?? "") || (b.type === "COPY_CODE" ? "Copy offer code" : "Button") })),
  };
}

/** Why Sosial cannot send this one, or null. They can only come from WhatsApp Manager. */
export function cannotSend(t: { components: Any[] }): string | null {
  const known = ["HEADER", "BODY", "FOOTER", "BUTTONS"];
  const other = list(t.components).some((c) => !known.includes(String(c.type).toUpperCase()));
  const head = String(part(t, "HEADER")?.format ?? "TEXT").toUpperCase();
  const buttons = list(part(t, "BUTTONS")?.buttons).some((b) => !["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE"].includes(String(b.type).toUpperCase()));
  return other || buttons || !part(t, "BODY") || !["TEXT", "IMAGE", "VIDEO", "DOCUMENT"].includes(head)
    ? "This kind of template can only be sent from WhatsApp Manager." : null;
}

/** A stored one as a draft again, or null when it has parts Sosial cannot write. */
export function draftOf(t: StoredTemplate & { category: string }): TemplateDraft | null {
  const v = viewOf(t);
  const texts = [v.header.text, v.body, ...list(part(t, "BUTTONS")?.buttons).map((b) => String(b.url ?? ""))];
  if (cannotSend(t) || blanksIn(texts.join(" ")).some((k) => !/^[a-z_]+$/.test(k)) || blanksIn(v.header.text).length || /\{\{/.test(texts.slice(2).join(""))) return null;
  if (t.category !== "utility" && t.category !== "marketing") return null;
  const examples: Record<string, string> = {};
  for (const p of list(part(t, "BODY")?.example?.body_text_named_params)) examples[String(p.param_name)] = String(p.example ?? "");
  return {
    name: titleOf(t.name), language: t.language, category: t.category,
    header: { kind: v.header.kind, text: v.header.text }, body: v.body, footer: v.footer,
    buttons: list(part(t, "BUTTONS")?.buttons).map((b): TemplateButton => {
      const text = String(b.text ?? "");
      const type = String(b.type).toUpperCase();
      return type === "URL" ? { type: "url", text, url: String(b.url ?? "") }
        : type === "PHONE_NUMBER" ? { type: "phone", text, phone: `+${String(b.phone_number ?? "").replace(/\D/g, "")}` }
        : type === "COPY_CODE" ? { type: "code", code: String(Array.isArray(b.example) ? b.example[0] : b.example ?? "") }
        : { type: "reply", text };
    }),
    examples,
  };
}

/* ---------------------------------- sending ------------------------------- */

export interface TemplateField {
  /** h:name in the title, b:name in the message, u:0 at the end of a button's link, c:0 a code. */
  key: string;
  label: string;
  example: string;
}

/** What has to be filled in before it can go to someone. */
export function fieldsOf(t: { components: Any[] }): TemplateField[] {
  const out: TemplateField[] = [];
  const add = (where: string, c: Any | undefined, at: string) => {
    const named = list(c?.example?.[`${at}_named_params`]);
    const plain = at === "body_text" ? c?.example?.body_text?.[0] : c?.example?.header_text;
    blanksIn(String(c?.text ?? "")).forEach((k, i) => {
      const example = named.find((p) => p.param_name === k)?.example ?? (Array.isArray(plain) ? plain[i] : "");
      out.push({ key: `${where}:${k}`, label: blankLabel(k), example: String(example ?? "") });
    });
  };
  if (viewOf(t).header.kind === "text") add("h", part(t, "HEADER"), "header_text");
  add("b", part(t, "BODY"), "body_text");
  list(part(t, "BUTTONS")?.buttons).forEach((b, i) => {
    const type = String(b.type).toUpperCase();
    const example = String(Array.isArray(b.example) ? b.example[0] : b.example ?? "");
    if (type === "URL" && /\{\{/.test(String(b.url))) out.push({ key: `u:${i}`, label: `End of the link on "${b.text}"`, example });
    if (type === "COPY_CODE") out.push({ key: `c:${i}`, label: "Code to copy", example });
  });
  return out;
}

/** Meta refuses new lines, tabs and rows of spaces inside a blank. */
export const cleanValue = (v: unknown): string => (typeof v === "string" ? v.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, 500) : "");

/** Every blank filled in and clean, or what is missing. */
export function readValues(t: { components: Any[] }, v: unknown): { values: Record<string, string> } | { error: string } {
  const given = (v && typeof v === "object" ? v : {}) as Any;
  const values: Record<string, string> = {};
  for (const f of fieldsOf(t)) {
    const x = cleanValue(given[f.key]);
    if (!x) return { error: `Fill in "${f.label}".` };
    values[f.key] = x;
  }
  if (filled(t, values).body.length > BODY_MAX) return { error: `The message is longer than ${BODY_MAX.toLocaleString("en")} characters with these words in it.` };
  return { values };
}

/** The template with its blanks filled in. An empty one shows as [Name]. */
export function filled(t: { components: Any[] }, values: Record<string, string>): TemplateView {
  const v = viewOf(t);
  const put = (text: string, where: string) => text.replace(BLANK, (_, k) => values[`${where}:${k}`] || `[${blankLabel(k)}]`);
  return { ...v, header: { ...v.header, text: put(v.header.text, "h") }, body: put(v.body, "b") };
}
/** The same as one text, for the chat and its search. */
export const asText = (v: TemplateView): string => [v.header.kind === "text" ? v.header.text : "", v.body, v.footer].filter(Boolean).join("\n\n");

/** One message in Meta's words. `media` is the file's id at Meta. */
export function templateMessage(t: StoredTemplate, values: Record<string, string>, file?: { type: string; name: string } | null, media?: string): Any {
  const named = t.format === "named";
  const texts = (where: string) => fieldsOf(t).filter((f) => f.key.startsWith(`${where}:`)).map((f) => ({
    type: "text", ...(named ? { parameter_name: f.key.slice(2) } : {}), text: values[f.key] ?? "",
  }));
  // Numbered blanks go by their number, wherever they stand in the text.
  const inTurn = (where: string) => {
    const p = texts(where);
    if (named) return p;
    const keys = fieldsOf(t).filter((f) => f.key.startsWith(`${where}:`)).map((f) => Number(f.key.slice(2)));
    return p.map((x, i) => ({ x, n: keys[i] })).sort((a, b) => a.n - b.n).map(({ x }) => x);
  };
  const v = viewOf(t);
  const components: Any[] = [];
  if (file && media && v.header.kind === file.type) {
    components.push({ type: "header", parameters: [{ type: file.type, [file.type]: { id: media, ...(file.type === "document" ? { filename: file.name } : {}) } }] });
  } else if (v.header.kind === "text" && inTurn("h").length) components.push({ type: "header", parameters: inTurn("h") });
  if (inTurn("b").length) components.push({ type: "body", parameters: inTurn("b") });
  v.buttons.forEach((b, i) => {
    const add = (sub_type: string, p: Any) => components.push({ type: "button", sub_type, index: String(i), parameters: [p] });
    if (values[`u:${i}`]) add("url", { type: "text", text: encodeURIComponent(values[`u:${i}`]) });
    else if (values[`c:${i}`]) add("copy_code", { type: "coupon_code", coupon_code: values[`c:${i}`] });
    else if (b.type === "QUICK_REPLY" && isStopLabel(b.text)) add("quick_reply", { type: "payload", payload: STOP_PRESS });
  });
  return { type: "template", template: { name: t.name, language: { code: t.language }, ...(components.length ? { components } : {}) } };
}

/* -------------------------------- Meta's answers -------------------------- */

const FIELDS = "id,name,language,status,category,parameter_format,components";
const MORE_FIELDS = "correct_category,rejected_reason,quality_score";
/** Every template of one WhatsApp account, or Meta's error. `get` asks Meta. */
export async function listTemplates(get: (path: string) => Promise<{ ok: boolean; body: Any }>, waba: string): Promise<{ rows: Any[] } | { error: Any }> {
  const rows: Any[] = [];
  let fields = `${FIELDS},${MORE_FIELDS}`;
  let after = "";
  for (let page = 0; page < 70; page++) {
    const r = await get(`${waba}/message_templates?fields=${fields}&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    // The extra ones are nice to have; without them the list still works.
    if (!r.ok && Number(r.body?.error?.code) === 100 && fields !== FIELDS) {
      fields = FIELDS;
      continue;
    }
    if (!r.ok || !Array.isArray(r.body?.data)) return { error: r.body?.error ?? { code: -1 } };
    rows.push(...r.body.data);
    after = r.body.paging?.next ? String(r.body.paging?.cursors?.after ?? "") : "";
    if (!after) return { rows };
  }
  // Half a list would look like deleted templates.
  return { error: { code: -1, message: "Too many templates to read." } };
}

/** Meta's status as we keep it. */
export function templateStatus(raw: unknown): string {
  const s = String(raw ?? "").toUpperCase();
  return s === "IN_APPEAL" || !s ? "pending" : s === "REINSTATED" || s === "UNARCHIVED" || s === "UNPAUSED" ? "approved" : s.toLowerCase();
}

const REASONS: Record<string, string> = {
  ABUSIVE_CONTENT: "Meta thinks the words are abusive or threatening. Say it in a friendlier way.",
  INCORRECT_CATEGORY: "It is in the wrong group. If it sells or invites, make it a promotion.",
  INVALID_FORMAT: "Something is written in a way Meta does not take, often a blank or a link. Check them and send it again.",
  PROMOTIONAL: "It sells something, so it must be a promotion, not an update.",
  SCAM: "Meta thinks it looks like a scam. Say clearly who you are, and do not ask for money or private details.",
  TAG_CONTENT_MISMATCH: "The language or the group does not fit the words. Check both and send it again.",
};
export const reasonText = (reason: string | null, advice: string | null): string =>
  advice || REASONS[reason ?? ""] || "Meta did not say why. Change the words a little and send it again.";

const CREATE_ERRORS: Record<number, string> = {
  2388019: "Your WhatsApp account has as many templates as Meta allows. Delete one you do not use.",
  2388023: "Meta is still deleting the old template with this name. Use another name, or wait 4 weeks.",
  2388024: "You already have a template with this name in this language. Use another name.",
  2388039: "Meta does not let this template change right now. Wait until it is checked. An approved one can change once a day.",
  2388040: "One part is longer than Meta allows. Make it shorter.",
  2388047: "Meta does not take this title. Use plain words only.",
  2388072: "Meta does not take the way the message is written. Check the blanks and the empty lines.",
  2388073: "Meta does not take the small line. Use plain words only.",
  2388293: "There are too many blanks for so few words. Write a little more.",
  2388299: "The message cannot start or end with a blank.",
};
/** Why Meta did not take a template, in plain words; null for a general error. */
export function createError(error: Any | null | undefined): string | null {
  const known = CREATE_ERRORS[Number(error?.error_subcode)] ?? CREATE_ERRORS[Number(error?.code)];
  if (known) return known;
  const said = String(error?.error_user_msg ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  return said ? `Meta said: ${said}` : null;
}
