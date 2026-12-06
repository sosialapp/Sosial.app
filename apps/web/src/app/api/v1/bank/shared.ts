import { BankError } from '@/lib/bankService';
import type { ApiKeyContext } from '@/lib/apiAuth';

/** Content bank endpoints are opt-in: the key needs bank:read / bank:write. */
export function needScope(ctx: ApiKeyContext, scope: 'bank:read' | 'bank:write'): Response | null {
  if (ctx.scopes.includes(scope)) return null;
  return Response.json(
    { error: `This API key needs the ${scope} permission. Create a key with it in Team → API keys.` },
    { status: 403 },
  );
}

/** A bank service error as an HTTP response. */
export function bankErrorResponse(e: unknown): Response {
  if (e instanceof BankError) {
    const status = e.code === 'not_found' ? 404 : e.code === 'invalid_input' ? 400 : e.code === 'limit_reached' ? 409 : 500;
    return Response.json({ error: e.message }, { status });
  }
  return Response.json({ error: 'The content bank failed. Try again.' }, { status: 500 });
}
