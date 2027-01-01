/**
 * WhatsApp campaigns (p376): one template to many people. The database says who
 * is next and when (whatsapp_campaign_next); this only asks, sends, and tells
 * it what Meta said. A person starts once: a job that comes back, or two at the
 * same time, can never send twice.
 */
import type { Job } from './db';
import { callRpc } from './db';
import { info, warn } from './logger';
import { graph, inWords, loadNumber, signedOut, upload, type ChatFile } from './whatsapp';
import { whatsappError, whatsappSignedOut } from './whatsappErrors';
import { fillText } from './whatsappRules';
import { asText, filled, readValues, templateMessage, type StoredTemplate } from './whatsappTemplates';

const BATCH = 40;
/** At once. Slow on purpose: a problem shows after a few people, not after all of them. */
const LANES = 4;
/** Then the job ends and the next minute goes on, so posts never wait long. */
const RUN_MS = 45_000;
/** So many without an answer, and Meta is not there right now. */
const MAX_SILENT = 3;
/** Meta is too busy: everyone else in this batch would hear the same. */
const BUSY = new Set([4, 80007, 130429]);
/** Our own code for "the template's file does not work" (whatsapp_campaign_fail knows it). */
const BAD_FILE = -2;

interface Batch {
  people?: { id: string; name: string | null }[];
  channel: string;
  category: string;
  values: Record<string, string>;
  file: ChatFile | null;
  template_id: string;
  template: StoredTemplate;
}

/** The blanks for one person: {{name|friend}} becomes their first name. */
export function valuesFor(values: Record<string, string>, name: string | null): Record<string, string> {
  return Object.fromEntries(Object.entries(values ?? {}).map(([k, v]) => [k, fillText(String(v), name)]));
}

/** Promotions have their own door at Meta; until a business has signed for it, Meta sends them the old way by itself. */
export const doorFor = (category: string): string => (category === 'marketing' ? 'marketing_messages' : 'messages');

export async function handleWhatsappCampaign(job: Job, runMs = RUN_MS): Promise<void> {
  const campaign = String(job.payload?.campaign_id ?? '');
  const end = Date.now() + runMs;
  const media = { path: '', id: '' };
  let sent = 0;
  let silent = 0;

  while (Date.now() < end) {
    const b = await callRpc<Batch>('whatsapp_campaign_next', { p_campaign: campaign, p_n: BATCH });
    // Nobody now: the database already wrote down when to look again.
    if (!b?.people?.length) break;
    const c = await loadNumber(b.channel).catch(() => null);
    let stop: { code: number; error: string } | null = c?.token ? null : { code: 190, error: whatsappError(190) };
    if (c && !stop && b.file && media.path !== b.file.path) {
      const up = await upload(c, b.file, true).catch(() => ({ error: 'Sosial could not send the file of this template. Try again.', code: -1 }));
      if ('id' in up) Object.assign(media, { path: b.file.path, id: up.id });
      else stop = { code: whatsappSignedOut(up.code) ? up.code : BAD_FILE, error: up.error };
    }

    let halt = false;
    const line = [...b.people];
    const one = async (p: { id: string; name: string | null }) => {
      const got = readValues(b.template, valuesFor(b.values, p.name));
      const values = 'values' in got ? got.values : {};
      const view = filled(b.template, values);
      const start = await callRpc<{ phone?: string | null; user?: string | null; halt?: boolean } | null>('whatsapp_campaign_person_start', {
        p_person: p.id,
        p_said: { body: asText(view), extra: { template: b.template_id, ...(view.buttons.length ? { choices: view.buttons.map((x) => x.text) } : {}) }, file: b.file ?? null },
      });
      if (start?.halt) halt = true;
      if (!start || start.halt || (!start.phone && !start.user)) return;
      const done = (external: string | null, code: number | null, error: string | null) =>
        callRpc('whatsapp_campaign_person_done', { p_person: p.id, p_external: external, p_code: code, p_error: error });
      if (stop) {
        halt = true;
        return void (await done(null, stop.code, stop.error));
      }
      if ('error' in got) return void (await done(null, null, got.error));
      const a = await graph('POST', `${c!.external_id}/${doorFor(b.category)}`, c!.token, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...(start.phone ? { to: start.phone } : { recipient: start.user }),
        ...templateMessage(b.template, values, b.file, b.file ? media.id : undefined),
        biz_opaque_callback_data: p.id,
      });
      const id = String(a.body?.messages?.[0]?.id ?? '');
      if (id) {
        sent++;
        silent = 0;
        // It is sent. If this fails, the delivery mark settles it.
        await done(id, null, null).catch((e: any) => warn(`whatsapp campaign ${p.id}: sent, not saved (${String(e?.message ?? e).slice(0, 120)})`));
        return;
      }
      if (a.status === null || !a.body?.error) {
        // Nobody knows whether it went out, so it is not sent again.
        if (++silent >= MAX_SILENT) halt = true;
        return;
      }
      await done(null, a.code, inWords(a));
      if (BUSY.has(a.code)) halt = true;
      if (whatsappSignedOut(a.code)) {
        halt = true;
        await signedOut(c!);
      }
    };
    await Promise.all(Array.from({ length: stop ? 1 : LANES }, async () => {
      for (let p = line.shift(); p && !halt; p = line.shift()) {
        await one(p).catch((e: any) => {
          halt = true;
          warn(`whatsapp campaign ${campaign}: ${String(e?.message ?? e).slice(0, 160)}`);
        });
      }
    }));
    if (halt) break;
  }
  await callRpc('whatsapp_campaign_later', { p_campaign: campaign });
  if (sent) info(`whatsapp campaign ${campaign}: ${sent} sent`);
}
