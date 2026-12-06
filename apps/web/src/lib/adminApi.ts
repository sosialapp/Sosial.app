import 'server-only';
import { createClient } from '@/lib/supabase/server';

/**
 * Server side of the /admin tools. Every admin route calls requireAdmin()
 * first; RLS (is_app_admin) then re-checks the same session on the database.
 * Make someone an admin by adding their user id to public.app_admins.
 */

type Sb = Awaited<ReturnType<typeof createClient>>;

export async function requireAdmin(): Promise<{ sb: Sb } | { error: Response }> {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { error: Response.json({ error: 'Sign in first.' }, { status: 401 }) };
  const { data: isAdmin } = await sb.rpc('is_app_admin');
  if (isAdmin !== true) return { error: Response.json({ error: 'Admins only.' }, { status: 403 }) };
  return { sb };
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

export function bad(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}
