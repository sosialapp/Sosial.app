import type { SupabaseClient } from '@supabase/supabase-js';
import { edgeErrorMessage } from './functions';
import type { PlanKey } from './billing/plans';

/**
 * Content bank (p183): the workspace's own reference material for the AI,
 * organised like a file explorer: banks (a brand, a client) → folders →
 * items. Banks, folders, notes, templates and brand profiles are written here
 * directly under RLS; links (page fetch) and past-post imports go through the
 * `content-bank` edge function. The AI functions read one bank server-side.
 */

export type BankKind = 'note' | 'link' | 'post' | 'template' | 'media' | 'brand';

/** The media-library file behind a 'media' item (embedded on read). */
export interface BankMedia {
  id: string;
  kind: 'image' | 'video';
  thumb_path: string | null;
  storage_path: string;
  storage_backend: string | null;
  original_filename: string | null;
  byte_size: number | null;
  /** Intrinsic size (images); null for older rows and videos. */
  width?: number | null;
  height?: number | null;
}
export type BankUseFor = 'facts' | 'style' | 'both';

export interface Bank {
  id: string;
  name: string;
  is_default: boolean;
  created_at: string;
  /** Weekly auto-learn (p213): best posts become style examples. */
  autolearn?: boolean;
  autolearn_cap?: number;
  autolearn_folder_id?: string | null;
  autolearn_last_run_at?: string | null;
  autolearn_card_id?: string | null;
}

export interface BankFolder {
  id: string;
  bank_id: string;
  parent_id: string | null;
  name: string;
}

export interface BankItem {
  id: string;
  bank_id: string;
  folder_id: string | null;
  kind: BankKind;
  title: string;
  body: string;
  use_for: BankUseFor;
  pinned: boolean;
  source_url: string | null;
  source_post_target_id: string | null;
  template_ref: string | null;
  media_id: string | null;
  media?: BankMedia | null;
  created_at: string;
  updated_at: string;
  /** Set on items the weekly job learned from a post (p213). */
  learned_at?: string | null;
  provider?: string | null;
  has_media?: boolean;
  performance?: {
    likes?: number;
    comments?: number;
    shares?: number;
    views?: number | null;
    score?: number;
    provider?: string;
    at?: string | null;
  } | null;
}

/** What an AI reply says it was given (`bank` in generate-* responses). */
export interface BankUsed {
  id: string;
  kind: BankKind;
  title: string;
}

export interface ImportCandidate {
  post_target_id: string;
  provider: string;
  caption: string;
  remote_url: string | null;
  sent_at: string | null;
  likes: number;
  comments: number;
  shares: number;
  views: number | null;
}

/** Mirror plan_limits.banks / bank_items (p183); the database enforces them.
 *  Items count across all banks, brand profiles excluded. null = unlimited.
 *  CHANGE TOGETHER. */
export const BANK_LIMITS: Record<PlanKey, number | null> = {
  free: 1,
  solo: 3,
  team: 10,
  business: null,
  ultimate: null,
};
export const BANK_ITEM_LIMITS: Record<PlanKey, number | null> = {
  free: 10,
  solo: 100,
  team: 1000,
  business: null,
  ultimate: null,
};

/** Winners the weekly auto-learn may add, before the bank's own cap (p213).
 *  Mirror of the case in content_bank_learn_plan(). CHANGE TOGETHER. */
export const BANK_LEARN_WEEKLY: Record<PlanKey, number> = {
  free: 2,
  solo: 3,
  team: 5,
  business: 5,
  ultimate: 5,
};

export const BANK_NAME_MAX = 80;
export const BANK_TITLE_MAX = 200;
export const BANK_BODY_MAX = 20000;
export const FOLDER_DEPTH_MAX = 6;

const MEDIA_EMBED = 'media:media_assets(id,kind,thumb_path,storage_path,storage_backend,original_filename,byte_size)';
const ITEM_COLUMNS =
  `id,bank_id,folder_id,kind,title,body,use_for,pinned,source_url,source_post_target_id,template_ref,media_id,created_at,updated_at,${MEDIA_EMBED}`;

/** A readable message for the database's checks and caps. */
export function bankWriteError(message: string | undefined, itemLimit: number | null, bankLimit?: number | null): string {
  const m = message ?? '';
  if (m.includes('bank_count_limit')) {
    return bankLimit != null
      ? `Your plan includes ${bankLimit} content ${bankLimit === 1 ? 'bank' : 'banks'}. Upgrade to add more.`
      : 'You can’t add more banks on this plan.';
  }
  if (m.includes('bank_limit')) {
    return itemLimit != null
      ? `Your plan holds ${itemLimit} content bank items. Delete some or upgrade to add more.`
      : 'Your content bank is full on this plan.';
  }
  if (m.includes('folder_depth')) return `Folders go at most ${FOLDER_DEPTH_MAX} levels deep.`;
  if (m.includes('folder_loop')) return 'A folder can’t go inside itself.';
  if (m.includes('bank_mismatch')) return 'That folder is in another bank.';
  if (m.includes('content_bank_items_one_brand')) return 'This bank already has a brand profile.';
  if (m.includes('name_check')) return 'Give it a name.';
  return 'Couldn’t save to the content bank. Try again.';
}

/* -------------------------------------------------------------- banks */

/** The workspace's banks, default first. Creates "Main" when there are none. */
export async function listBanks(sb: SupabaseClient, workspaceId: string): Promise<Bank[]> {
  const read = () =>
    sb
      .from('content_banks')
      .select('id,name,is_default,created_at,autolearn,autolearn_cap,autolearn_folder_id,autolearn_last_run_at,autolearn_card_id')
      .eq('workspace_id', workspaceId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true });
  let { data, error } = await read();
  if (error) throw new Error('Couldn’t load your content banks.');
  if (!data?.some((b) => b.is_default)) {
    const { error: e } = await sb.rpc('content_bank_default', { p_workspace_id: workspaceId });
    if (e) throw new Error('Couldn’t set up your content bank.');
    ({ data, error } = await read());
    if (error) throw new Error('Couldn’t load your content banks.');
  }
  return (data ?? []) as Bank[];
}

export async function createBank(sb: SupabaseClient, workspaceId: string, name: string, bankLimit: number | null): Promise<Bank> {
  const { data, error } = await sb
    .from('content_banks')
    .insert({ workspace_id: workspaceId, name: name.trim().slice(0, BANK_NAME_MAX) })
    .select('id,name,is_default,created_at,autolearn,autolearn_cap,autolearn_folder_id,autolearn_last_run_at,autolearn_card_id')
    .single();
  if (error) throw new Error(bankWriteError(error.message, null, bankLimit));
  return data as Bank;
}

export async function renameBank(sb: SupabaseClient, workspaceId: string, id: string, name: string): Promise<void> {
  const { error } = await sb
    .from('content_banks')
    .update({ name: name.trim().slice(0, BANK_NAME_MAX) })
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (error) throw new Error(bankWriteError(error.message, null));
}

/** Deletes the bank with its folders and items. */
export async function deleteBank(sb: SupabaseClient, workspaceId: string, id: string): Promise<void> {
  const { error } = await sb.from('content_banks').delete().eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t delete that bank.');
}

/** Turn the weekly auto-learn on or off, and set how many winners it adds.
 *  The database caps the value (1–5, and lower again by plan). */
export async function setAutolearn(
  sb: SupabaseClient,
  workspaceId: string,
  bankId: string,
  patch: { autolearn?: boolean; autolearn_cap?: number },
): Promise<void> {
  const { error } = await sb
    .from('content_banks')
    .update(patch)
    .eq('id', bankId)
    .eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t save that setting.');
}

/** What one learn run did. `card` is the Style card it wrote or refreshed. */
export interface LearnResult {
  added: number;
  duplicates: number;
  folder_id: string;
  learned: number | null;
  pinned: number | null;
  pruned: number;
  card: { id: string; title: string } | null;
  note?: string;
}

/** Run the auto-learn now (the weekly job does the same thing on its own).
 *  Adds the folder, the winners and the Style card; one AI credit for the card
 *  when the workspace has no AI key of its own. */
export async function learnNow(
  sb: SupabaseClient,
  workspaceId: string,
  bankId: string,
  opts: { card?: boolean } = {},
): Promise<LearnResult> {
  return callBank<LearnResult>(sb, {
    action: 'learn',
    workspace_id: workspaceId,
    bank_id: bankId,
    card: opts.card !== false,
  });
}

/* ------------------------------------------------------------ folders */

export async function listFolders(sb: SupabaseClient, workspaceId: string, bankId: string): Promise<BankFolder[]> {
  const { data, error } = await sb
    .from('content_bank_folders')
    .select('id,bank_id,parent_id,name')
    .eq('workspace_id', workspaceId)
    .eq('bank_id', bankId)
    .order('name', { ascending: true });
  if (error) throw new Error('Couldn’t load your folders.');
  return (data ?? []) as BankFolder[];
}

export async function createFolder(
  sb: SupabaseClient,
  workspaceId: string,
  bankId: string,
  parentId: string | null,
  name: string,
): Promise<BankFolder> {
  const { data, error } = await sb
    .from('content_bank_folders')
    .insert({ workspace_id: workspaceId, bank_id: bankId, parent_id: parentId, name: name.trim().slice(0, BANK_NAME_MAX) })
    .select('id,bank_id,parent_id,name')
    .single();
  if (error) throw new Error(bankWriteError(error.message, null));
  return data as BankFolder;
}

export async function renameFolder(sb: SupabaseClient, workspaceId: string, id: string, name: string): Promise<void> {
  const { error } = await sb
    .from('content_bank_folders')
    .update({ name: name.trim().slice(0, BANK_NAME_MAX) })
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (error) throw new Error(bankWriteError(error.message, null));
}

/** Deletes the folder and its subfolders; their items move to the bank's top level. */
export async function deleteFolder(sb: SupabaseClient, workspaceId: string, id: string): Promise<void> {
  const { error } = await sb.from('content_bank_folders').delete().eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t delete that folder.');
}

/** The folder and every folder below it (for counts, and for moves that would loop). */
export function folderAndBelow(folders: BankFolder[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) {
      if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

/** "Products / Shirts" for a folder id, root-first. */
export function folderPath(folders: BankFolder[], id: string | null): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: string[] = [];
  let cur = id ? byId.get(id) : undefined;
  let guard = 0;
  while (cur && guard++ < FOLDER_DEPTH_MAX + 1) {
    out.unshift(cur.name);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return out;
}

/* -------------------------------------------------------------- items */

export async function listItems(sb: SupabaseClient, workspaceId: string, bankId: string): Promise<BankItem[]> {
  const { data, error } = await sb
    .from('content_bank_items')
    .select(ITEM_COLUMNS)
    .eq('workspace_id', workspaceId)
    .eq('bank_id', bankId)
    .order('pinned', { ascending: false })
    .order('updated_at', { ascending: false });
  if (error) throw new Error('Couldn’t load your content bank.');
  return (data ?? []).map(normItem);
}

/** The media join is many-to-one, so PostgREST returns an object; the client
 *  types it as an array. Accept either. */
export function normItem(row: unknown): BankItem {
  const r = row as Omit<BankItem, 'media'> & { media?: BankMedia | BankMedia[] | null };
  const media = Array.isArray(r.media) ? (r.media[0] ?? null) : (r.media ?? null);
  return { ...r, media };
}

/** Items in every bank of the workspace (for the plan counter). */
export async function countItems(sb: SupabaseClient, workspaceId: string): Promise<number> {
  const { count, error } = await sb
    .from('content_bank_items')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .neq('kind', 'brand');
  if (error) return 0;
  return count ?? 0;
}

export interface ItemDraft {
  id?: string;
  bank_id: string;
  folder_id?: string | null;
  kind?: 'note' | 'brand' | 'template' | 'post';
  title: string;
  body: string;
  use_for: BankUseFor;
  pinned?: boolean;
  template_ref?: string | null;
}

export async function saveItem(sb: SupabaseClient, workspaceId: string, itemLimit: number | null, d: ItemDraft): Promise<BankItem> {
  const row = {
    title: d.title.trim().slice(0, BANK_TITLE_MAX),
    body: d.body.trim().slice(0, BANK_BODY_MAX),
    use_for: d.use_for,
    ...(d.pinned !== undefined ? { pinned: d.pinned } : {}),
    ...(d.folder_id !== undefined ? { folder_id: d.folder_id } : {}),
  };
  const q = d.id
    ? sb.from('content_bank_items').update(row).eq('id', d.id).eq('workspace_id', workspaceId)
    : sb.from('content_bank_items').insert({
        ...row,
        workspace_id: workspaceId,
        bank_id: d.bank_id,
        kind: d.kind ?? 'note',
        template_ref: d.template_ref ?? null,
      });
  const { data, error } = await q.select(ITEM_COLUMNS).single();
  if (error) throw new Error(bankWriteError(error.message, itemLimit));
  return normItem(data);
}

export async function moveItem(sb: SupabaseClient, workspaceId: string, id: string, folderId: string | null): Promise<void> {
  const { error } = await sb.from('content_bank_items').update({ folder_id: folderId }).eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error(bankWriteError(error.message, null));
}

export async function setPinned(sb: SupabaseClient, workspaceId: string, id: string, pinned: boolean): Promise<void> {
  const { error } = await sb.from('content_bank_items').update({ pinned }).eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t update that item.');
}

export async function deleteBankItem(sb: SupabaseClient, workspaceId: string, id: string): Promise<void> {
  const { error } = await sb.from('content_bank_items').delete().eq('id', id).eq('workspace_id', workspaceId);
  if (error) throw new Error('Couldn’t delete that item.');
}

async function callBank<T>(sb: SupabaseClient, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.functions.invoke('content-bank', { body });
  if (error) throw new Error((await edgeErrorMessage(error)) ?? 'The content bank didn’t respond. Try again.');
  const payload = data as (T & { error?: string }) | null;
  if (!payload || payload.error) throw new Error(payload?.error ?? 'The content bank didn’t respond. Try again.');
  return payload;
}

export async function addLink(
  sb: SupabaseClient,
  workspaceId: string,
  link: { url: string; title?: string; use_for: BankUseFor; bank_id: string; folder_id: string | null },
): Promise<BankItem> {
  const res = await callBank<{ item: BankItem }>(sb, { action: 'add_link', workspace_id: workspaceId, ...link });
  return res.item;
}

export async function importCandidates(sb: SupabaseClient, workspaceId: string): Promise<ImportCandidate[]> {
  const res = await callBank<{ posts: ImportCandidate[] }>(sb, { action: 'import_candidates', workspace_id: workspaceId, limit: 20 });
  return res.posts;
}

export async function importPosts(
  sb: SupabaseClient,
  workspaceId: string,
  ids: string[],
  place: { bank_id: string; folder_id: string | null },
): Promise<BankItem[]> {
  const res = await callBank<{ items: BankItem[] }>(sb, { action: 'import_posts', workspace_id: workspaceId, ids, ...place });
  return res.items;
}

/* -------------------------------------------------------------- media */

/** A file from the workspace's media library, for the "From your media" picker. */
export interface LibraryMedia extends BankMedia {
  created_at: string;
}

/** The workspace's most recent ready images and videos. */
export async function recentMedia(sb: SupabaseClient, workspaceId: string, limit = 24): Promise<LibraryMedia[]> {
  const { data, error } = await sb
    .from('media_assets')
    .select('id,kind,thumb_path,storage_path,storage_backend,original_filename,byte_size,width,height,created_at')
    .eq('workspace_id', workspaceId)
    .eq('status', 'ready')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error('Couldn’t load your media.');
  return (data ?? []) as LibraryMedia[];
}

/** Signed preview URLs for R2 paths (thumbnails). Missing ones are left out. */
export async function signPaths(sb: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = [...new Set(paths.filter(Boolean))];
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const { data, error } = await sb.functions.invoke('media', {
      body: { action: 'sign', items: chunk.map((path) => ({ path, bucket: 'post-media' })), expiresIn: 3600 },
    });
    const urls = (data as { urls?: string[] } | null)?.urls;
    if (error || !urls) continue;
    chunk.forEach((p, j) => urls[j] && out.set(p, urls[j]));
  }
  return out;
}

/** Add a media-library file to a bank; the AI describes it unless `describe` is false. */
export async function addMediaItem(
  sb: SupabaseClient,
  workspaceId: string,
  m: { media_id: string; notes?: string; describe?: boolean; bank_id: string; folder_id: string | null },
): Promise<{ item: BankItem; note?: string }> {
  return callBank<{ item: BankItem; note?: string }>(sb, { action: 'add_media', workspace_id: workspaceId, ...m });
}

/** Ask the AI to describe a media item again (keeps the user's notes). */
export async function describeItem(sb: SupabaseClient, workspaceId: string, itemId: string): Promise<{ item: BankItem; note?: string }> {
  return callBank<{ item: BankItem; note?: string }>(sb, { action: 'describe', workspace_id: workspaceId, item_id: itemId });
}

/* ---------------------------------------------- AI panels: which bank */

const USE_KEY = 'sosial_ai_bank_v1';

/** The AI panels' bank choice, per device: off, the default bank, or a named bank. */
export type BankChoice = { on: false } | { on: true; bankId: string | null };

export function readBankChoice(): BankChoice {
  try {
    const v = window.localStorage.getItem(USE_KEY);
    if (v === 'off') return { on: false };
    return { on: true, bankId: v && /^[0-9a-f-]{36}$/i.test(v) ? v : null };
  } catch {
    return { on: true, bankId: null };
  }
}

export function writeBankChoice(c: BankChoice): void {
  try {
    if (!c.on) window.localStorage.setItem(USE_KEY, 'off');
    else if (c.bankId) window.localStorage.setItem(USE_KEY, c.bankId);
    else window.localStorage.removeItem(USE_KEY);
  } catch {
    /* private mode: the choice lasts this visit */
  }
}

/** Request fields for a generate-* call. */
export function bankRequest(c: BankChoice): { useBank?: false; bank_id?: string } {
  if (!c.on) return { useBank: false };
  return c.bankId ? { bank_id: c.bankId } : {};
}

/** Parse the `bank` field of a generate-* response defensively. */
export function parseBankUsed(v: unknown): BankUsed[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is BankUsed => !!x && typeof x === 'object' && typeof (x as BankUsed).id === 'string')
    .map((x) => ({ id: x.id, kind: x.kind, title: String(x.title ?? '').slice(0, 80) }))
    .slice(0, 12);
}
