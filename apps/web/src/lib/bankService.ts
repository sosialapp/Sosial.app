import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { bankWriteError, BANK_BODY_MAX, BANK_TITLE_MAX, type BankUseFor } from './contentBank';
import { buildBankMarkdown, pathOf, type MdFolder, type MdItem } from './bankMarkdown';

/**
 * Content bank reads and writes for API keys and AI agents (MCP tools and
 * /api/v1/bank). Takes the service-role client and the workspace the key was
 * verified for; every query is filtered by that workspace. The browser uses
 * lib/contentBank.ts under RLS instead.
 */

export class BankError extends Error {
  constructor(public code: 'not_found' | 'invalid_input' | 'limit_reached' | 'internal_error', message: string) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The named bank (must be in this workspace), or the default bank. */
export async function resolveBank(admin: SupabaseClient, workspaceId: string, bankId?: string | null): Promise<{ id: string; name: string }> {
  if (bankId) {
    if (!UUID.test(bankId)) throw new BankError('invalid_input', 'bank_id must be a bank id from list_content_banks.');
    const { data } = await admin.from('content_banks').select('id,name').eq('id', bankId).eq('workspace_id', workspaceId).maybeSingle();
    if (!data) throw new BankError('not_found', 'No content bank with that id in this team.');
    return data as { id: string; name: string };
  }
  const { data: id, error } = await admin.rpc('content_bank_default', { p_workspace_id: workspaceId });
  if (error || !id) throw new BankError('internal_error', 'Could not open the content bank.');
  const { data } = await admin.from('content_banks').select('id,name').eq('id', id as string).maybeSingle();
  return (data ?? { id: id as string, name: 'Main' }) as { id: string; name: string };
}

/** Banks with their folder trees and item counts. */
export async function listBanksSummary(admin: SupabaseClient, workspaceId: string) {
  await resolveBank(admin, workspaceId); // makes sure "Main" exists
  const [banks, folders, items] = await Promise.all([
    admin.from('content_banks').select('id,name,is_default').eq('workspace_id', workspaceId).order('is_default', { ascending: false }).order('created_at'),
    admin.from('content_bank_folders').select('id,bank_id,parent_id,name').eq('workspace_id', workspaceId),
    admin.from('content_bank_items').select('bank_id,folder_id,kind').eq('workspace_id', workspaceId),
  ]);
  if (banks.error || folders.error || items.error) throw new BankError('internal_error', 'Could not list content banks.');
  const f = (folders.data ?? []) as (MdFolder & { bank_id: string })[];
  const it = (items.data ?? []) as { bank_id: string; folder_id: string | null; kind: string }[];
  return (banks.data ?? []).map((b) => {
    const mine = f.filter((x) => x.bank_id === b.id);
    return {
      id: b.id as string,
      name: b.name as string,
      default: b.is_default as boolean,
      has_brand_profile: it.some((x) => x.bank_id === b.id && x.kind === 'brand'),
      items: it.filter((x) => x.bank_id === b.id && x.kind !== 'brand').length,
      folders: mine
        .map((x) => ({
          id: x.id,
          path: pathOf(mine, x.id).join(' / '),
          items: it.filter((i) => i.folder_id === x.id).length,
        }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    };
  });
}

/** Full-text search in one bank: brand profile and pinned items, then the best matches. */
export async function searchBank(
  admin: SupabaseClient,
  workspaceId: string,
  args: { query: string; bank_id?: string | null; limit?: number },
) {
  const bank = await resolveBank(admin, workspaceId, args.bank_id);
  const { data, error } = await admin.rpc('content_bank_search', {
    p_workspace_id: workspaceId,
    p_query: args.query.slice(0, 500),
    p_limit: Math.min(10, Math.max(1, args.limit ?? 5)),
    p_bank_id: bank.id,
  });
  if (error) throw new BankError('internal_error', 'Could not search the content bank.');
  const rows = (data ?? []) as { id: string; kind: string; title: string; body: string; use_for: string; pinned: boolean; source_url: string | null }[];
  // Folder and media ids aren't in the search result; fetch them in one go.
  const ids = rows.map((r) => r.id);
  const extra = ids.length
    ? await admin.from('content_bank_items').select('id,folder_id,media_id').in('id', ids).eq('workspace_id', workspaceId)
    : { data: [] };
  const byId = new Map(((extra.data ?? []) as { id: string; folder_id: string | null; media_id: string | null }[]).map((r) => [r.id, r]));
  return {
    bank,
    results: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      text: r.body,
      use_for: r.use_for,
      always_used: r.pinned || r.kind === 'brand',
      source_url: r.source_url,
      folder_id: byId.get(r.id)?.folder_id ?? null,
      media_id: byId.get(r.id)?.media_id ?? null,
    })),
  };
}

/** A bank, or one folder of it, as Markdown. */
export async function exportBank(
  admin: SupabaseClient,
  workspaceId: string,
  args: { bank_id?: string | null; folder_id?: string | null; include_subfolders?: boolean; max_chars?: number },
) {
  const bank = await resolveBank(admin, workspaceId, args.bank_id);
  const [folders, items] = await Promise.all([
    admin.from('content_bank_folders').select('id,parent_id,name').eq('workspace_id', workspaceId).eq('bank_id', bank.id),
    admin
      .from('content_bank_items')
      .select('id,folder_id,kind,title,body,use_for,pinned,source_url,media_id,media:media_assets(kind)')
      .eq('workspace_id', workspaceId)
      .eq('bank_id', bank.id),
  ]);
  if (folders.error || items.error) throw new BankError('internal_error', 'Could not read the content bank.');
  const fl = (folders.data ?? []) as MdFolder[];
  if (args.folder_id && !fl.some((f) => f.id === args.folder_id)) {
    throw new BankError('not_found', 'No folder with that id in this bank. Call list_content_banks for folder ids.');
  }
  const its: MdItem[] = ((items.data ?? []) as (Omit<MdItem, 'media_kind'> & { media?: { kind?: string } | { kind?: string }[] | null })[]).map((r) => {
    const m = Array.isArray(r.media) ? r.media[0] : r.media;
    return { ...r, media_kind: m?.kind ?? null };
  });
  const out = buildBankMarkdown({
    bank,
    folders: fl,
    items: its,
    folderId: args.folder_id ?? null,
    includeSubfolders: args.include_subfolders !== false,
    maxChars: Math.min(400_000, Math.max(2_000, args.max_chars ?? 100_000)),
  });
  return { bank, ...out };
}

/** Add a note (the kind agents can write). The plan's item cap applies. */
export async function addBankNote(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string | null,
  args: { title: string; text: string; bank_id?: string | null; folder_id?: string | null; use_for?: BankUseFor; always_use?: boolean },
  itemLimit: number | null,
) {
  const text = args.text.trim();
  if (!text) throw new BankError('invalid_input', 'text is required.');
  const bank = await resolveBank(admin, workspaceId, args.bank_id);
  if (args.folder_id && !UUID.test(args.folder_id)) throw new BankError('invalid_input', 'folder_id must be a folder id from list_content_banks.');
  const { data, error } = await admin
    .from('content_bank_items')
    .insert({
      workspace_id: workspaceId,
      bank_id: bank.id,
      folder_id: args.folder_id ?? null,
      created_by: userId,
      kind: 'note',
      title: args.title.trim().slice(0, BANK_TITLE_MAX),
      body: text.slice(0, BANK_BODY_MAX),
      use_for: args.use_for ?? 'facts',
      pinned: args.always_use === true,
    })
    .select('id,bank_id,folder_id,title,use_for,pinned')
    .single();
  if (error) {
    const msg = bankWriteError(error.message, itemLimit);
    throw new BankError(error.message.includes('bank_limit') ? 'limit_reached' : error.message.includes('bank_mismatch') ? 'not_found' : 'internal_error', msg);
  }
  return { bank, item: data };
}
