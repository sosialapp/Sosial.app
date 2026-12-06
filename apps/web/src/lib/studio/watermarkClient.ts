'use client';

import type { StudioProject } from './model';

/**
 * Studio exports are watermarked SERVER-SIDE. The rendered PNG is posted to
 * /api/export/watermark, which reads the workspace's plan + watermark setting
 * from the database and returns the composited image. The client can't opt out,
 * and the clean bytes never leave the request, devtools can't strip the mark.
 *
 * Fails closed: if the round-trip fails, no file is produced rather than an
 * un-watermarked one.
 */
export async function watermarkBlob(blob: Blob): Promise<Blob> {
  const res = await fetch('/api/export/watermark', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: blob,
    cache: 'no-store',
  });
  if (!res.ok) {
    let msg = 'Could not prepare the export. Try again.';
    try {
      const j = (await res.json()) as { error?: string };
      if (j?.error) msg = String(j.error);
    } catch {
      /* keep the generic message */
    }
    throw new Error(msg);
  }
  const out = await res.blob();
  if (!out.size) throw new Error('Could not prepare the export. Try again.');
  return out;
}

/* ------------------------- server export (Free) -------------------------- */


let serverExportCache: Promise<boolean> | null = null;

/**
 * True when this workspace's plan requires the watermark: downloads are then
 * drawn by the server from the design (/api/export/render), so a mark hidden
 * in the page never reaches the file. Fails closed (server export) on error.
 */
export function needsServerExport(): Promise<boolean> {
  serverExportCache ??= fetch('/api/export/render', { cache: 'no-store' })
    .then(async (r) => (r.ok ? Boolean(((await r.json()) as { server?: boolean }).server) : true))
    .catch(() => true);
  return serverExportCache;
}

/** One card, rendered and watermarked by the server. */
export async function serverExportPng(project: StudioProject, page: number): Promise<Blob> {
  const res = await fetch('/api/export/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, page }),
    cache: 'no-store',
  });
  if (!res.ok) {
    let msg = 'Could not prepare the export. Try again.';
    try {
      const j = (await res.json()) as { error?: string };
      if (j?.error) msg = String(j.error);
    } catch {
      /* keep the generic message */
    }
    throw new Error(msg);
  }
  const out = await res.blob();
  if (!out.size) throw new Error('Could not prepare the export. Try again.');
  return out;
}
