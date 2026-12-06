import 'server-only';
import { getWorkspaceContext } from '@/lib/supabase/server';

/** Signed-in caller, or a ready-made error response. */
export type AutomationCaller =
  | { ctx: NonNullable<Awaited<ReturnType<typeof getWorkspaceContext>>> }
  | { error: Response };

export function isAutomationAdmin(role: string): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Only owners/admins may change auto-replies. Free workspaces get them with
 * limits (rule count here, delay and daily cap in the worker).
 */
export async function requireAutomationAdmin(): Promise<AutomationCaller> {
  const ctx = await getWorkspaceContext();
  if (!ctx) return { error: Response.json({ error: 'Sign in first.' }, { status: 401 }) };
  if (!isAutomationAdmin(ctx.workspace.role)) {
    return {
      error: Response.json(
        { error: 'Only workspace owners and admins can edit auto-replies.' },
        { status: 403 },
      ),
    };
  }
  return { ctx };
}

/** Read-only access (members can see the rules and the activity log). */
export async function requireAutomationMember(): Promise<AutomationCaller> {
  const ctx = await getWorkspaceContext();
  if (!ctx) return { error: Response.json({ error: 'Sign in first.' }, { status: 401 }) };
  return { ctx };
}
