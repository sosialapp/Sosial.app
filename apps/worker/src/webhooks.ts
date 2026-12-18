import type { Job } from './db';

/**
 * Outgoing webhooks belong to the hosted paid API product and are not part
 * of the open-source release; nothing on a self-hosted install queues them.
 * A stray deliver_webhook job is simply completed.
 */
export async function handleDeliverWebhook(_job: Job): Promise<void> {}
