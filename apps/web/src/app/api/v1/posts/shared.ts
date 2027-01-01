import type { ApiKeyContext } from '@/lib/apiAuth';
import type { ActionResult } from '@/lib/postActions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPostId(id: string): boolean {
  return UUID.test(id);
}

/**
 * Scope gate for the per-post endpoints. Keys made before scopes existed
 * (and every Zapier key) carry posts:write, which POST /posts already lets
 * create and schedule, so it also covers reading, editing and scheduling the
 * same posts. Any one of `anyOf` is enough.
 */
export function needAnyScope(ctx: ApiKeyContext, anyOf: string[]): Response | null {
  if (anyOf.some((s) => ctx.scopes.includes(s))) return null;
  return Response.json(
    { error: `This API key needs the ${anyOf[0]} permission. Create a key with it in Team → API keys.`, code: 'insufficient_scope' },
    { status: 403 },
  );
}

const STATUS: Record<string, number> = { forbidden: 403, not_found: 404, validation_failed: 400, scheduled_in_past: 400, insufficient_balance: 402, daily_spend_limit: 402, monthly_spend_limit: 402 };

/** A shared post action as an HTTP response: data on success, {error, code} otherwise. */
export function actionResponse<T>(r: ActionResult<T>): Response {
  if (r.ok) return Response.json(r.data);
  return Response.json({ error: r.message, code: r.code }, { status: STATUS[r.code] ?? 400 });
}

export const notFound = () =>
  Response.json({ error: 'Post not found in this workspace.', code: 'not_found' }, { status: 404 });

export const badRequest = (msg: string) =>
  Response.json({ error: msg, code: 'validation_failed' }, { status: 400 });

/** Optional JSON body: an empty body is {}, anything else must be an object. */
export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await req.text();
  if (!raw.trim()) return {};
  try {
    const b = JSON.parse(raw) as unknown;
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** `timezone` as a valid IANA name, undefined when absent, or an error string. */
export function readTimezone(v: unknown): string | undefined | { error: string } {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') return { error: '`timezone` must be an IANA name.' };
  try {
    Intl.DateTimeFormat(undefined, { timeZone: v });
    return v;
  } catch {
    return { error: `Unknown timezone '${v}'.` };
  }
}
