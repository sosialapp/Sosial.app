/**
 * learn_bank (p213) · the weekly content bank auto-learn run.
 *
 * The work lives in the `content-bank` edge function (`action: "learn"`),
 * because that function already owns the bank, the AI call and the credit
 * ledger. This job only carries the payload, so a failure shows up in the
 * queue (retry, backoff, dead letter) instead of dying inside pg_cron.
 */
import type { Job } from './db';
import { callFunction } from './db';

export async function handleLearnBank(job: Job): Promise<void> {
  const workspaceId = String(job.payload?.workspace_id ?? '');
  const bankId = job.payload?.bank_id ? String(job.payload.bank_id) : undefined;
  if (!workspaceId) throw new Error('learn_bank: workspace_id missing');

  const res = await callFunction<{ added?: number; learned?: number; note?: string; error?: string }>(
    'content-bank',
    { action: 'learn', workspace_id: workspaceId, bank_id: bankId },
    // Under the worker's 120 s job ceiling: the AI card is capped at 45 s.
    100_000,
  );
  if (!res) throw new Error('learn_bank: content-bank did not answer');
  if (res.error) throw new Error(`learn_bank: ${res.error}`);
}
