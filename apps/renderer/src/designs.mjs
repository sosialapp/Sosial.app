/**
 * Design renders on request (p144, MCP post_design).
 *
 * The web app queues a row in design_renders with a Studio project snapshot.
 * This draws every card with the same /render/design page the Studio uses
 * (WYSIWYG), one PNG per card at the design's
 * own size (full cards: the card's own height, transparent rounded corners),
 * uploads them and writes the URLs back. Polled every few seconds by its own
 * loop.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { removeObjects, rest, upload } from './store.mjs';
import { withRenderKey } from './renderKey.mjs';

// Where the renderer reaches your web app. In selfhost/docker-compose.yml it
// talks to the web container directly (http://web:3000).
const SITE = (process.env.RENDER_SITE_URL || process.env.SITE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const KEEP_HOURS = 24;
const MAX_PAGES = 10;

let lastCleanup = 0;

async function claim() {
  const rows = (await rest('design_renders?status=eq.queued&select=id,project&order=created_at.asc&limit=1')) ?? [];
  const row = rows[0];
  if (!row) return null;
  // Only one worker may take it: the update only matches while still queued.
  const won = await rest(`design_renders?id=eq.${row.id}&status=eq.queued`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ status: 'rendering', updated_at: new Date().toISOString() }),
  });
  return Array.isArray(won) && won.length ? row : null;
}

async function renderOne(browser, row) {
  const pages = Array.isArray(row.project?.pages) ? row.project.pages.slice(0, MAX_PAGES) : [];
  if (!pages.length) throw new Error('design has no pages');
  const dir = path.join(os.tmpdir(), 'design-renders', row.id);
  await fs.mkdir(dir, { recursive: true });
  // _scale 2: Studio downloads (2160 px wide, same as the browser export).
  const scale = row.project?._scale === 2 ? 2 : 1;
  const ctx = await withRenderKey(await browser.newContext({ viewport: { width: 1080, height: 1350 }, colorScheme: 'light', deviceScaleFactor: scale }), SITE);
  const urls = [];
  try {
    for (let i = 0; i < pages.length; i++) {
      const p = await ctx.newPage();
      try {
        await p.addInitScript((d) => {
          window.__SOSIAL_RENDER__ = d;
        }, { project: { ...row.project, pages } });
        await p.goto(`${SITE}/render/design?page=${i}`, { waitUntil: 'load', timeout: 45_000 });
        await p.waitForSelector('#design[data-state="ready"]', { timeout: 30_000 });
        const file = path.join(dir, `p${i + 1}.png`);
        // omitBackground: a full card's rounded corners stay transparent.
        await p.locator('#design').screenshot({ path: file, type: 'png', omitBackground: true });
        urls.push(await upload(file, `designs/${row.id}/p${i + 1}.png`, 'image/png'));
      } finally {
        await p.close();
      }
    }
  } finally {
    await ctx.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
  return urls;
}

/** Old renders: the post holds its own copies, so files and rows go. */
async function cleanup(log) {
  if (Date.now() - lastCleanup < 60 * 60_000) return;
  lastCleanup = Date.now();
  const before = new Date(Date.now() - KEEP_HOURS * 3600_000).toISOString();
  const rows = (await rest(`design_renders?created_at=lt.${before}&select=id,image_urls&limit=200`)) ?? [];
  if (!rows.length) return;
  const paths = rows.flatMap((r) => (r.image_urls ?? []).map((u) => String(u).split('/blog-media/')[1]).filter(Boolean));
  await removeObjects(paths);
  await rest(`design_renders?id=in.(${rows.map((r) => r.id).join(',')})`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  log(`design renders cleaned: ${rows.length}`);
}

export async function designTick(log) {
  await cleanup(log).catch((e) => console.error('[renderer] design cleanup failed:', e.message));
  let row = await claim();
  if (!row) return;
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  try {
    while (row) {
      const t0 = Date.now();
      try {
        const urls = await renderOne(browser, row);
        await rest(`design_renders?id=eq.${row.id}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status: 'done', image_urls: urls, updated_at: new Date().toISOString() }),
        });
        log(`design ${row.id}: ${urls.length} card(s) in ${Math.round((Date.now() - t0) / 1000)}s`);
      } catch (e) {
        console.error(`[renderer] design ${row.id} failed:`, e.message);
        await rest(`design_renders?id=eq.${row.id}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status: 'failed', error: String(e.message).slice(0, 300), updated_at: new Date().toISOString() }),
        }).catch(() => {});
      }
      row = await claim();
    }
  } finally {
    await browser.close();
  }
}
