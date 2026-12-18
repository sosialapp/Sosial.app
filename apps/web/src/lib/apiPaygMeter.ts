import 'server-only';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { apiClientId, isValidIdempotencyKey } from '@/lib/apiKeys';
import type { ApiKeyContext } from '@/lib/apiAuth';
import { attachRateLimitHeaders } from '@/lib/apiRateLimit';
import { apiPaygPriceMicros, type ApiPaygAction } from './apiPaygPricing';
import { maybeAutoTopup } from './apiPaygAutoTopup';

export type PaygCharge =
  | ApiPaygAction
  | {
      action: string;
      amountMicros: number;
    };

interface ReserveResult {
  ok?: boolean;
  duplicate?: boolean;
  hold_id?: string;
  status?: string;
  amount_micros?: number;
  available_micros?: number;
  required_micros?: number;
  limit_micros?: number;
  spent_micros?: number;
  remaining_micros?: number;
  code?: string | null;
}

function requestId(): string {
  return `req_${randomUUID()}`;
}

async function releaseHold(
  admin: ReturnType<typeof supabaseAdmin>,
  holdId: string,
  reason: string,
): Promise<void> {
  try {
    await admin.rpc('api_wallet_release', { p_hold_id: holdId, p_reason: reason });
  } catch {
    /* release is best-effort on the error path */
  }
}

/**
 * Meter one API action for a PAYG key.
 *
 * Plan keys pass straight through, unchanged. PAYG keys reserve the action
 * price before the handler runs; a 2xx response captures the hold, anything
 * else releases it so failed calls are never charged. Idempotent replays reuse
 * the same ledger row and cannot be billed twice.
 */
export async function meterPaygCall(
  req: Request,
  ctx: ApiKeyContext,
  charge: PaygCharge,
  handler: () => Promise<Response> | Response,
): Promise<Response> {
  if (ctx.billingMode !== 'payg') return handler();
  const withHeaders = (res: Response) => attachRateLimitHeaders(res, ctx);

  const reqId = requestId();
  const rawIdem = req.headers.get('idempotency-key');
  let idempotencyKey: string | null = null;
  if (rawIdem !== null) {
    if (!isValidIdempotencyKey(rawIdem)) {
      return withHeaders(Response.json(
        {
          error: '`Idempotency-Key` must be 1-128 characters with no whitespace.',
          code: 'invalid_idempotency_key',
          request_id: reqId,
        },
        { status: 400 },
      ));
    }
    idempotencyKey = apiClientId(ctx.keyId, rawIdem);
  }

  const action = typeof charge === 'string' ? charge : charge.action;
  const amountMicros = typeof charge === 'string' ? apiPaygPriceMicros(charge) : charge.amountMicros;
  if (!Number.isInteger(amountMicros) || amountMicros <= 0) {
    return withHeaders(Response.json(
      { error: 'Could not price this API call.', code: 'wallet_error', request_id: reqId },
      { status: 500 },
    ));
  }
  const admin = supabaseAdmin();
  const reserve = () =>
    admin.rpc('api_wallet_reserve', {
      p_workspace_id: ctx.workspaceId,
      p_api_key_id: ctx.keyId,
      p_action: action,
      p_amount_micros: amountMicros,
      p_request_id: reqId,
      p_idempotency_key: idempotencyKey,
    });

  let { data, error } = await reserve();
  if (error) {
    return withHeaders(Response.json(
      { error: 'Could not reserve API credit.', code: 'wallet_error', request_id: reqId },
      { status: 500 },
    ));
  }
  let reservation = (Array.isArray(data) ? data[0] : data) as ReserveResult | null;

  if (reservation && !reservation.ok && reservation.code === 'insufficient_balance') {
    const toppedUp = await maybeAutoTopup(ctx.workspaceId).catch(() => null);
    if (toppedUp?.ok) {
      const retry = await reserve();
      if (!retry.error) {
        data = retry.data;
        reservation = (Array.isArray(data) ? data[0] : data) as ReserveResult | null;
      }
    }
  }

  if (!reservation || !reservation.ok) {
    const code = reservation?.code ?? 'wallet_error';
    if (code === 'insufficient_balance') {
      return withHeaders(Response.json(
        {
          error: 'Top up your API wallet to continue.',
          code,
          request_id: reqId,
          available_micros: reservation?.available_micros ?? 0,
          required_micros: reservation?.required_micros ?? amountMicros,
        },
        { status: 402 },
      ));
    }
    if (code === 'daily_spend_limit' || code === 'monthly_spend_limit') {
      return withHeaders(Response.json(
        {
          error:
            code === 'daily_spend_limit'
              ? 'Daily API spend limit reached. It resets at 00:00 UTC or raise the limit in PAYG settings.'
              : 'Monthly API spend limit reached. It resets at the start of the next UTC month or raise the limit in PAYG settings.',
          code,
          request_id: reqId,
          limit_micros: reservation?.limit_micros ?? 0,
          spent_micros: reservation?.spent_micros ?? 0,
          remaining_micros: reservation?.remaining_micros ?? 0,
        },
        { status: 402 },
      ));
    }
    if (code === 'wallet_paused' || code === 'wallet_frozen') {
      return withHeaders(Response.json(
        { error: 'This API wallet is not active. Check billing or contact support.', code, request_id: reqId },
        { status: 403 },
      ));
    }
    if (code.startsWith('idempotent_')) {
      return withHeaders(Response.json(
        {
          error: 'This Idempotency-Key was already used by a failed request. Retry with a new key.',
          code: 'idempotency_key_used',
          request_id: reqId,
        },
        { status: 409 },
      ));
    }
    return withHeaders(Response.json(
      { error: 'Could not reserve API credit.', code, request_id: reqId },
      { status: 500 },
    ));
  }

  if (reservation.duplicate && reservation.status === 'held') {
    return withHeaders(Response.json(
      {
        error: 'A request with this Idempotency-Key is still in progress.',
        code: 'idempotency_in_progress',
        request_id: reqId,
      },
      { status: 409 },
    ));
  }

  const holdId = reservation.hold_id;
  if (!holdId) {
    return withHeaders(Response.json(
      { error: 'Could not reserve API credit.', code: 'wallet_error', request_id: reqId },
      { status: 500 },
    ));
  }

  let response: Response;
  try {
    response = await handler();
  } catch (e) {
    await releaseHold(admin, holdId, 'handler_error');
    throw e;
  }

  if (response.status >= 200 && response.status < 300) {
    const { error: captureErr } = await admin.rpc('api_wallet_capture', {
      p_hold_id: holdId,
      p_provider_request_id: reqId,
    });
    if (captureErr) {
      await releaseHold(admin, holdId, 'capture_error');
      return withHeaders(Response.json(
        { error: 'Could not finalize API billing for this call.', code: 'wallet_capture_failed', request_id: reqId },
        { status: 500 },
      ));
    }
    await maybeAutoTopup(ctx.workspaceId).catch(() => undefined);
  } else {
    await releaseHold(admin, holdId, `http_${response.status}`);
  }

  return withHeaders(response);
}
