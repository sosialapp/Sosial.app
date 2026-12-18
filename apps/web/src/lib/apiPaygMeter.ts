import type { ApiKeyContext } from '@/lib/apiAuth';

/**
 * Self-hosted Sosial has no usage billing: every API call simply runs.
 * (The hosted service meters calls for a separate paid API product; that
 * code is not part of the open-source release. This module keeps the same
 * shape so the API routes stay identical to upstream.)
 */
export type PaygCharge = string | { action: string; amountMicros: number };

export async function meterPaygCall(
  _req: Request,
  _ctx: ApiKeyContext,
  _charge: PaygCharge,
  handler: () => Promise<Response> | Response,
): Promise<Response> {
  return handler();
}
