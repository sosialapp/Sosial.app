import { createHmac } from 'node:crypto';
import type { Job } from './db';
import { rest } from './db';
import { info, warn } from './logger';

interface EndpointRow {
  id: string;
  url: string;
  secret: string;
  active: boolean;
}

async function recordDelivery(row: {
  endpointId: string;
  workspaceId: string;
  event: string;
  eventId: string;
  payload: unknown;
  status: 'delivered' | 'failed';
  responseStatus?: number | null;
  error?: string | null;
  durationMs: number;
}): Promise<void> {
  try {
    await rest('/rest/v1/payg_webhook_deliveries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({
        endpoint_id: row.endpointId,
        workspace_id: row.workspaceId,
        event: row.event,
        event_id: row.eventId,
        payload: row.payload,
        status: row.status,
        response_status: row.responseStatus ?? null,
        error: row.error ? row.error.slice(0, 500) : null,
        duration_ms: row.durationMs,
      }),
    });
  } catch (e: any) {
    warn(`webhook delivery log failed: ${String(e?.message ?? e)}`);
  }
}

export async function handleDeliverWebhook(job: Job): Promise<void> {
  const endpointId = String(job.payload?.endpoint_id ?? '');
  const workspaceId = String(job.payload?.workspace_id ?? '');
  const event = String(job.payload?.event ?? '');
  const eventId = String(job.payload?.event_id ?? '');
  const data = job.payload?.payload ?? {};
  if (!endpointId || !workspaceId || !event || !eventId) {
    throw new Error(`job ${job.id}: deliver_webhook needs endpoint_id, workspace_id, event and event_id`);
  }
  const rows = await rest<EndpointRow[]>(
    `/rest/v1/payg_webhook_endpoints?id=eq.${encodeURIComponent(endpointId)}&select=id,url,secret,active`,
  );
  const endpoint = rows?.[0];
  if (!endpoint) {
    info(`webhook ${event} skipped: endpoint ${endpointId} no longer exists`);
    return;
  }
  if (!endpoint.active) {
    info(`webhook ${event} skipped: endpoint ${endpointId} is inactive`);
    return;
  }

  const bodyObj = {
    id: eventId,
    event,
    createdAt: new Date().toISOString(),
    data,
  };
  const raw = JSON.stringify(bodyObj);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', endpoint.secret).update(`${timestamp}.${raw}`).digest('hex');
  const started = Date.now();
  let responseStatus: number | null = null;
  let errorText: string | null = null;
  let retry = false;

  try {
    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Sosial-Webhooks/1.0',
        'Sosial-Event': event,
        'Sosial-Event-Id': eventId,
        'Sosial-Signature': `t=${timestamp},v1=${signature}`,
      },
      body: raw,
      signal: AbortSignal.timeout(10_000),
    });
    responseStatus = res.status;
    const text = (await res.text().catch(() => '')).slice(0, 300);
    if (!res.ok) {
      errorText = `HTTP ${res.status}${text ? `: ${text}` : ''}`;
      retry = res.status === 429 || res.status >= 500;
    }
  } catch (e: any) {
    errorText = String(e?.message ?? e ?? 'delivery failed');
    retry = true;
  }

  const durationMs = Date.now() - started;
  const delivered = responseStatus !== null && responseStatus >= 200 && responseStatus < 300;
  await recordDelivery({
    endpointId,
    workspaceId,
    event,
    eventId,
    payload: bodyObj,
    status: delivered ? 'delivered' : 'failed',
    responseStatus,
    error: errorText,
    durationMs,
  });

  if (delivered) {
    info(`webhook ${event} delivered to ${endpointId} (${responseStatus}, ${durationMs}ms)`);
    return;
  }
  if (retry) throw new Error(`webhook ${event} failed: ${errorText}`);
  warn(`webhook ${event} rejected by ${endpointId}: ${errorText}`);
}
