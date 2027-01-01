import type { UsageSnapshot } from '@/lib/billing/usage';

/** The hosted service sells extra credits here. A self-hosted Sosial has none to sell. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function CreditsSection(_: { usage: UsageSnapshot; canBuy: boolean; justBought: boolean }) {
  return null;
}
