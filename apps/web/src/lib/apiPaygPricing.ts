/**
 * Paid API pay-as-you-go price book in USD micro-dollars.
 * Pure (no server imports) so vitest can cover it.
 *
 * One dollar is 1,000,000 micros. X calls are priced at 1.3x the provider
 * cost and use the same wallet as every other API action.
 */

export const API_PAYG_PRICES_MICROS = {
  /** Any read, list or get request (including profile and webhook setup). */
  read: 500,
  /** Create or update a profile, connect session or webhook endpoint. */
  profile_write: 500,
  webhook_delivery: 500,
  /** Connecting a social account is free. */
  connect_account: 0,
  /** Publish one post target to a non-X network. */
  publish_target: 10_000,
  comment_reply: 2_000,
  dm_send: 2_000,
  dm_start: 2_000,
  remote_edit_delete: 2_000,
  comment_moderate: 1_000,
  /** Legacy v1 temporary media upload minimum; PAYG v2 post media is included. */
  media_upload_min: 2_000,
  /** X plain post: $0.015 provider cost x 1.3 = $0.0195 (kept unchanged). */
  x_post: 19_500,
  /** X post with link: $0.200 provider cost x 1.3 = $0.26 (kept unchanged). */
  x_link_post: 260_000,
  /** X read: $0.005 provider cost x 1.3 = $0.0065 (kept unchanged). */
  x_read: 6_500,
} as const;

export type ApiPaygAction = keyof typeof API_PAYG_PRICES_MICROS;

export function apiPaygPriceMicros(action: ApiPaygAction): number {
  return API_PAYG_PRICES_MICROS[action];
}
