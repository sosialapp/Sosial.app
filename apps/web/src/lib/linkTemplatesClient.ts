import type { SupabaseClient } from '@supabase/supabase-js';
import { readTemplate, templateText, TEMPLATE_MAX, type LinkTemplate, type TemplateDoc } from './linkTemplates';

/**
 * Templates' reads and writes (p195), under RLS: the gallery (published
 * templates, featured first, then the most used), a workspace's own, sharing
 * and deleting. Moderation is the admin console's.
 */

const COLUMNS = 'id,name,description,author_handle,featured,uses,doc,status,workspace_id';

const rows = (data: unknown): LinkTemplate[] => (Array.isArray(data) ? data.map(readTemplate).filter((x): x is LinkTemplate => !!x) : []);

export async function galleryTemplates(sb: SupabaseClient, limit = 24): Promise<LinkTemplate[]> {
  const { data } = await sb.from('link_templates').select(COLUMNS).eq('status', 'published').order('featured', { ascending: false }).order('uses', { ascending: false }).order('created_at', { ascending: false }).limit(limit);
  return rows(data);
}

export async function oneTemplate(sb: SupabaseClient, id: string): Promise<LinkTemplate | null> {
  const { data } = await sb.from('link_templates').select(COLUMNS).eq('id', id).maybeSingle();
  return readTemplate(data);
}

export async function workspaceTemplates(sb: SupabaseClient, workspaceId: string): Promise<(LinkTemplate & { hidden: boolean })[]> {
  const { data } = await sb.from('link_templates').select(COLUMNS).eq('workspace_id', workspaceId).order('created_at', { ascending: false });
  const list = Array.isArray(data) ? (data as { status?: string }[]) : [];
  return list.flatMap((r) => {
    const t = readTemplate(r);
    return t ? [{ ...t, hidden: r.status === 'hidden' }] : [];
  });
}

/** Template errors from the database → what the editor says. */
export function templateError(message: string | undefined): string {
  const m = message ?? '';
  if (m.includes('template_limit')) return 'A workspace can share up to 20 templates. Delete one to share another.';
  if (m.includes('author_mismatch')) return 'That page isn’t in this workspace.';
  return 'Couldn’t share the template. Try again.';
}

export async function shareTemplate(
  sb: SupabaseClient,
  input: { workspaceId: string; name: string; description: string; authorHandle: string | null; doc: TemplateDoc },
): Promise<void> {
  const name = templateText(input.name, TEMPLATE_MAX.name);
  if (!name) throw new Error('Give the template a name.');
  const { error } = await sb.from('link_templates').insert({
    // created_by: the database fills in the signed-in member (p195).
    workspace_id: input.workspaceId,
    name,
    description: templateText(input.description, TEMPLATE_MAX.description),
    author_handle: input.authorHandle,
    doc: input.doc,
  });
  if (error) throw new Error(templateError(error.message));
}

export async function deleteTemplate(sb: SupabaseClient, id: string): Promise<void> {
  const { error } = await sb.from('link_templates').delete().eq('id', id);
  if (error) throw new Error('Couldn’t delete the template. Try again.');
}
