import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { presign } from '@/lib/r2Sign';
import { liveContent } from '@/lib/linkPageServer';
import { r2, safeName } from '@/lib/linkFilesServer';
import { cleanFields, cleanFormGate, formStatus, type FormAnswer, type FormField, type FormFileAnswer, type FormGate, type FormStatus } from '@/lib/linkForms';
import type { LinkBlock } from '@/lib/linkPage';

/**
 * Form blocks (p208), server side. Visitors only ever reach a form through
 * a published page's live release, so a draft question or a hidden form
 * can't be answered. Files go straight from the browser to the store on
 * links signed here, under link-form-files/<env>/<workspace>/<block>/.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE = /^[a-z0-9._-]{1,40}$/i;

export interface LiveForm {
  page: { id: string; workspace_id: string };
  block: LinkBlock;
  fields: FormField[];
  /** Its response limit and open/close times. */
  gate: FormGate;
}

/** The form block a visitor can see on a published page, or null. */
export async function liveForm(admin: SupabaseClient, handle: unknown, blockId: unknown): Promise<LiveForm | null> {
  if (typeof handle !== 'string' || !HANDLE.test(handle) || typeof blockId !== 'string' || !UUID.test(blockId)) return null;
  const { data } = await admin.from('link_pages').select('id,workspace_id').eq('handle', handle.toLowerCase()).eq('published', true).maybeSingle();
  const page = data as { id: string; workspace_id: string } | null;
  if (!page) return null;
  const live = await liveContent(admin, page.id);
  const block = live?.blocks.find((b) => b.id === blockId && b.kind === 'form' && b.visible);
  if (!block) return null;
  const fields = cleanFields(block.data?.fields);
  return fields.length ? { page, block, fields, gate: cleanFormGate(block.data) } : null;
}

/** Where a live form stands now, counting its responses only when it has a limit (p308). */
export async function liveFormStatus(admin: SupabaseClient, form: LiveForm, now = Date.now()): Promise<FormStatus> {
  const byTime = formStatus(form.gate, null, now);
  if (byTime.state !== 'open' || !form.gate.limit) return byTime;
  const { count } = await admin.from('link_form_responses').select('id', { count: 'exact', head: true }).eq('block_id', form.block.id);
  return formStatus(form.gate, count ?? 0, now);
}

/* ------------------------------------------------------------ limits --- */

/**
 * A small in-memory limit per visitor and action, on top of the database
 * counts in the submit route: enough to blunt a script hammering one
 * server, without a store of its own.
 */
const hits = new Map<string, number[]>();
export function tooMany(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  }
  return false;
}

/* ------------------------------------------------------------- files --- */

export const formFilesConfigured = () => r2() !== null;

/** Where a form's uploads live; a submitted file key must start with it. */
export function formFilePrefix(workspaceId: string, blockId: string): string | null {
  const c = r2();
  return c ? `link-form-files/${c.env}/${workspaceId}/${blockId}/` : null;
}

function signKey(method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', key: string, expires: number, query: Record<string, string> = {}): string | null {
  const c = r2();
  if (!c) return null;
  return presign({ method, protocol: c.protocol, host: c.host, path: `${c.basePath}/${c.bucket}/${key}`, query, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, expires });
}

/** A new object key and a 15-minute PUT link for one visitor upload. */
export function startFormUpload(workspaceId: string, blockId: string, name: string): { key: string; url: string } | null {
  const prefix = formFilePrefix(workspaceId, blockId);
  if (!prefix) return null;
  const key = `${prefix}${crypto.randomUUID()}/${safeName(name)}`;
  const url = signKey('PUT', key, 15 * 60);
  return url ? { key, url } : null;
}

/** The stored size of an uploaded object, or null when it isn't there. */
export async function storedSize(key: string): Promise<number | null> {
  const url = signKey('HEAD', key, 120);
  if (!url) return null;
  const res = await fetch(url, { method: 'HEAD' }).catch(() => null);
  if (!res?.ok) return null;
  const n = Number(res.headers.get('content-length') ?? 0);
  return Number.isFinite(n) ? n : null;
}

export async function deleteObject(key: string): Promise<void> {
  const url = signKey('DELETE', key, 120);
  if (url) await fetch(url, { method: 'DELETE' }).catch(() => null);
}

/** A one-hour download link for a file a visitor sent. */
export function fileDownloadUrl(file: FormFileAnswer): string | null {
  const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return signKey('GET', file.key, 3600, { 'response-content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}` });
}

/** The file answers in a response. */
export function fileAnswers(answers: FormAnswer[]): FormFileAnswer[] {
  return answers.flatMap((a) => (a.type === 'file' && a.value && typeof a.value === 'object' && !Array.isArray(a.value) ? [a.value] : []));
}
