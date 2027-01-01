import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Which teams an API key / MCP connection may work on (p173).
 *   own       the home team only (default, and every older key);
 *   all       every team the key's creator is an active member of;
 *   selected  the home team plus the listed teams.
 * Always intersected with the creator's CURRENT memberships, so leaving a
 * team (or being removed) cuts the key off from it on the next request.
 */
export type TeamAccess = 'own' | 'all' | 'selected';

export interface TeamRef {
  id: string;
  name: string;
  role: string;
  home: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Untrusted input (form or JSON) → a clean setting. */
export function parseTeamAccess(access: unknown, ids: unknown): { access: TeamAccess; ids: string[] } {
  const a: TeamAccess = access === 'all' || access === 'selected' ? access : 'own';
  if (a !== 'selected') return { access: a, ids: [] };
  const list = (Array.isArray(ids) ? ids : typeof ids === 'string' ? ids.split(',') : [])
    .map((x) => String(x).trim())
    .filter((x) => UUID.test(x));
  return { access: a, ids: [...new Set(list)].slice(0, 100) };
}

/**
 * True when the user is an active member of the workspace, or is the workspace
 * owner. A removed member's credentials fail this check on every request.
 */
export async function isActiveWorkspaceUser(
  admin: SupabaseClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('status', 'active')
    .maybeSingle();
  if (error) throw new Error('Could not check workspace membership.');
  if (data) return true;
  const { data: ws, error: wsErr } = await admin
    .from('workspaces')
    .select('owner_id')
    .eq('id', workspaceId)
    .maybeSingle();
  if (wsErr) throw new Error('Could not check workspace membership.');
  return (ws as { owner_id?: string } | null)?.owner_id === userId;
}

/** Every team the user is an active member of, with names and roles. */
export async function memberTeams(admin: SupabaseClient, userId: string): Promise<Omit<TeamRef, 'home'>[]> {
  const { data } = await admin
    .from('workspace_members')
    .select('workspace_id, role, workspaces(name)')
    .eq('user_id', userId)
    .eq('status', 'active');
  return ((data ?? []) as { workspace_id: string; role: string; workspaces: { name?: string } | { name?: string }[] | null }[]).map((r) => {
    const ws = Array.isArray(r.workspaces) ? r.workspaces[0] : r.workspaces;
    return { id: r.workspace_id, name: ws?.name || 'Team', role: r.role };
  });
}

/** The teams this key can reach right now, home team first. */
export async function allowedTeams(
  admin: SupabaseClient,
  p: { homeId: string; userId: string; access: TeamAccess; ids: string[] },
): Promise<TeamRef[]> {
  const mine = await memberTeams(admin, p.userId);
  const want = p.access === 'all' ? null : new Set([p.homeId, ...(p.access === 'selected' ? p.ids : [])]);
  const out = mine
    .filter((t) => !want || want.has(t.id))
    .map((t) => ({ ...t, home: t.id === p.homeId }));
  return out.sort((a, b) => Number(b.home) - Number(a.home) || a.name.localeCompare(b.name));
}

/** Short human label for lists ("This team", "All your teams", "3 teams"). */
export function teamAccessLabel(access: TeamAccess, ids: string[]): string {
  if (access === 'all') return 'All your teams';
  if (access === 'selected') return `This team + ${ids.length} more`;
  return 'This team';
}
