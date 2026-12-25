import 'server-only';
import { createClient as createSupabase, type SupabaseClient } from '@supabase/supabase-js';
import { createClient } from './server';

/**
 * The caller's own Supabase client, for routes the phone reads too. Phone:
 * Authorization: Bearer <session token>. Browser: its cookies. RLS sees the
 * signed-in person either way.
 */
export async function createClientFor(req: Request): Promise<SupabaseClient> {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token) return createClient();
  const sb = createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // This client has no stored session, so getUser() must always be told whose token to check.
  const getUser = sb.auth.getUser.bind(sb.auth);
  sb.auth.getUser = () => getUser(token);
  return sb;
}
