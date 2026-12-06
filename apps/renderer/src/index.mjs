/**
 * Sosial renderer: draws Studio designs to PNG on the server.
 *
 * The web app queues a row in design_renders (Studio downloads on plans that
 * force the watermark, and the MCP render_design / post_design tools). This
 * loop claims queued rows, screenshots each card from the web app's
 * /render/design page with headless Chromium, uploads the PNGs and writes
 * their URLs back. See src/designs.mjs.
 */
import { designTick } from './designs.mjs';

const LOOP_MS = Number(process.env.RENDERER_POLL_MS) || 3_000;
const log = (...a) => console.log('[renderer]', ...a);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (stopping = true));

log('started');
while (!stopping) {
  try {
    await designTick(log);
  } catch (e) {
    console.error('[renderer] tick failed:', e.message);
  }
  await new Promise((r) => setTimeout(r, LOOP_MS));
}
log('stopped');
