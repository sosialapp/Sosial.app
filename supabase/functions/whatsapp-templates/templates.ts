/**
 * Creating, changing, deleting and reading WhatsApp templates (p375). Meta and
 * the database come in as functions, so every step is tested.
 */
import {
  blanksIn, createError, draftProblem, listTemplates, metaComponents, metaName, readDraft, templateStatus,
  type DraftPart, type StoredTemplate,
} from "../_shared/whatsappTemplates.ts";
import { whatsappError } from "../_shared/whatsappErrors.ts";
import type { OutFile } from "../_shared/chatFiles.ts";

type Any = Record<string, any>;
export interface GraphAnswer { ok: boolean; body: Any }
export interface Known extends StoredTemplate {
  meta_id: string;
  category: string;
  status: string;
  file: OutFile | null;
}
export interface Deps {
  now: () => number;
  graph: (method: string, path: string, data?: unknown) => Promise<GraphAnswer>;
  /** Gives Meta the example photo, video or PDF. */
  upload: (file: OutFile) => Promise<{ handle: string } | { error: string }>;
  /** whatsapp_templates_sync. `before`: when the whole list was asked for. */
  sync: (rows: Any[], before: string | null) => Promise<void>;
  /** Our own part of the row: the file, and who wrote it. */
  keep: (metaId: string, file: OutFile | null, isNew: boolean) => Promise<string | null>;
}
export type Answer = { ok: true; id?: string | null } | { ok: false; error: string; at?: DraftPart };

const said = (body: Any): string => {
  const e = body?.error ?? {};
  return createError(e) ?? whatsappError(Number(e.code ?? -1), String(e.error_data?.details || e.message || ""));
};

export async function refresh(d: Deps, waba: string): Promise<Answer> {
  const asked = new Date(d.now()).toISOString();
  const got = await listTemplates((path) => d.graph("GET", path), waba);
  if ("error" in got) return { ok: false, error: said({ error: got.error }) };
  await d.sync(got.rows, asked);
  return { ok: true };
}

/** A new template, or `old` with other words. Both go to Meta for approval. */
export async function save(d: Deps, waba: string, input: unknown, newFile: OutFile | null, old: Known | null): Promise<Answer> {
  const draft = readDraft(input);
  // Meta never changes these two after the first time.
  if (old) Object.assign(draft, { name: old.name, language: old.language });
  const media = !["none", "text"].includes(draft.header.kind);
  const file = media ? newFile ?? old?.file ?? null : null;
  if (file && file.type !== draft.header.kind) return { ok: false, at: "header", error: "Pick the file again." };
  const wrong = draftProblem(draft, !!file);
  if (wrong) return { ok: false, at: wrong.at, error: wrong.text };
  if (old) {
    if (!["approved", "rejected", "paused"].includes(old.status)) return { ok: false, error: "Meta is still checking this template. You can change it after that." };
    if (old.status === "approved" && old.category !== draft.category) return { ok: false, error: "The kind of an approved template cannot change. Make a new one." };
    if (old.format !== "named" && blanksIn(draft.body).length) return { ok: false, at: "body", error: "This template was made without blanks and cannot get any now. Make a new one." };
  }

  let handle: string | undefined;
  if (file) {
    const up = await d.upload(file);
    if ("error" in up) return { ok: false, at: "header", error: up.error };
    handle = up.handle;
  }
  const components = metaComponents(draft, handle);
  const category = draft.category.toUpperCase();
  const name = metaName(draft.name);
  const r = old
    ? await d.graph("POST", old.meta_id, { components, ...(old.status === "approved" ? {} : { category }) })
    : await d.graph("POST", `${waba}/message_templates`, { name, language: draft.language, category, parameter_format: "named", components });
  const id = old?.meta_id ?? String(r.body?.id ?? "");
  if (!r.ok || !id || (old && r.body?.success === false)) return { ok: false, error: said(r.body) };

  // Meta has it now; the list brings the rest, and our own copy shows at once.
  await d.sync([{
    id, name, language: draft.language, category: String(r.body?.category ?? category), parameter_format: old?.format ?? "named", components,
    status: old ? "PENDING" : templateStatus(r.body?.status).toUpperCase(),
  }], null);
  return { ok: true, id: await d.keep(id, file, !old) };
}

export async function remove(d: Deps, waba: string, old: Known): Promise<Answer> {
  const r = await d.graph("DELETE", `${waba}/message_templates?hsm_id=${encodeURIComponent(old.meta_id)}&name=${encodeURIComponent(old.name)}`);
  // Already gone at Meta: read the list again, which clears it here too.
  if (!r.ok && Number(r.body?.error?.code) !== 100) return { ok: false, error: said(r.body) };
  const list = await refresh(d, waba);
  return r.ok || list.ok ? { ok: true } : { ok: false, error: said(r.body) };
}
