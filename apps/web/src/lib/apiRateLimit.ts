import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Shared request rate limit for authenticated Sosial API, PAYG API and MCP
 * traffic. The budget belongs to the workspace / PAYG developer account, so
 * rotating API keys cannot multiply it. Counters live in Postgres and are
 * updated atomically by api_request_rate_take().
 */
export interface RateLimitInfo {
  allowed: boolean;
  limit: number;
  remaining: number;
  reset: number;
  retryAfterSeconds: number;
  unavailable?: boolean;
}

export function rateLimitHeaders(info: RateLimitInfo): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(info.limit),
    'X-RateLimit-Remaining': String(Math.max(0, info.remaining)),
    'X-RateLimit-Reset': String(info.reset),
  };
  if (!info.allowed) headers['Retry-After'] = String(Math.max(1, info.retryAfterSeconds));
  return headers;
}

export function attachRateLimitHeaders(
  response: Response,
  source: { rateLimit?: RateLimitInfo } | null | undefined,
): Response {
  const info = source?.rateLimit;
  if (!info) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(rateLimitHeaders(info))) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function rateLimitBlockedResponse(info: RateLimitInfo): Response {
  const unavailable = info.unavailable === true;
  const body = unavailable
    ? {
        error: 'The API rate limiter is unavailable. Try again in a moment.',
        code: 'rate_limit_unavailable',
        request_id: `rl_${Date.now().toString(36)}`,
        retry_after_seconds: info.retryAfterSeconds,
      }
    : {
        error: 'Rate limit exceeded for this account. Wait for the window to reset, then retry.',
        code: 'rate_limited',
        limit: info.limit,
        remaining: 0,
        reset: info.reset,
        retry_after_seconds: info.retryAfterSeconds,
      };
  return Response.json(body, {
    status: unavailable ? 503 : 429,
    headers: rateLimitHeaders(info),
  });
}

/**
 * Consume one request from the workspace's shared 60 second budget.
 * Returns a fail-closed info object when the counter RPC itself fails.
 */
export async function takeWorkspaceRequestLimit(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<RateLimitInfo> {
  const { data, error } = await admin.rpc('api_request_rate_take', { p_workspace_id: workspaceId });
  if (error || !data) {
    const now = Math.floor(Date.now() / 1000);
    return {
      allowed: false,
      limit: 0,
      remaining: 0,
      reset: now + 60,
      retryAfterSeconds: 60,
      unavailable: true,
    };
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
  const resetRaw = row.reset_at;
  const resetMs = typeof resetRaw === 'string' ? Date.parse(resetRaw) : Number.NaN;
  return {
    allowed: row.allowed === true,
    limit: Number(row.limit ?? 0),
    remaining: Number(row.remaining ?? 0),
    reset: Number.isFinite(resetMs) ? Math.floor(resetMs / 1000) : Math.floor(Date.now() / 1000) + 60,
    retryAfterSeconds: Math.max(1, Number(row.retry_after_seconds ?? 60)),
  };
}
