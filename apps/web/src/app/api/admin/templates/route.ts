import { bad, readJson, requireAdmin } from '@/lib/adminApi';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { id, status?: 'published' | 'hidden', featured?: boolean }: hide or
 * show a shared template, feature it or not. Admins only; the database
 * function (p195) checks is_app_admin again.
 */
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;
  const body = (await readJson(req)) as { id?: unknown; status?: unknown; featured?: unknown } | undefined;
  const id = typeof body?.id === 'string' && UUID.test(body.id) ? body.id : null;
  if (!id) return bad('Which template?');
  const status = body?.status === 'published' || body?.status === 'hidden' ? body.status : null;
  const featured = typeof body?.featured === 'boolean' ? body.featured : null;
  if (status === null && featured === null) return bad('Nothing to change.');
  const { error } = await auth.sb.rpc('link_template_moderate', { p_id: id, p_status: status, p_featured: featured });
  if (error) return bad(error.message.includes('not_admin') ? 'Admins only.' : 'Couldn’t save.', error.message.includes('not_admin') ? 403 : 400);
  return Response.json({ ok: true });
}
