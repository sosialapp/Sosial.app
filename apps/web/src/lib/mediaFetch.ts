import { createHash } from 'node:crypto';
import { publicHostProblem } from '@/lib/publicHost';

/**
 * Guarded media fetch shared by content-source imports (Notion):
 * https only, no private/loopback hosts, streamed 25 MB cap, image/video
 * type allowlist, 30s timeout. Failures return {error}, callers flag the
 * row and continue, per the import contract.
 */

const MAX_FILE_BYTES = 25 * 1024 * 1024;

export async function safeFetchFile(
  url: string,
  maxBytes: number = MAX_FILE_BYTES,
): Promise<{ bytes: Uint8Array; mime: string; name: string } | { error: string }> {
  try {
    // Follow redirects by hand so every hop gets the public-host check (lib/publicHost).
    let u = new URL(url);
    const signal = AbortSignal.timeout(30000);
    let res: Response | null = null;
    for (let hop = 0; hop < 5; hop += 1) {
      if (u.protocol !== 'https:') return { error: 'Media URL is not https.' };
      const bad = await publicHostProblem(u.hostname);
      if (bad) return { error: `Media URL ${bad}.` };
      const r = await fetch(u, { signal, redirect: 'manual' });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location');
        await r.body?.cancel().catch(() => {});
        if (!loc) return { error: 'Media redirect had no location.' };
        u = new URL(loc, u);
        continue;
      }
      res = r;
      break;
    }
    if (!res) return { error: 'Media URL redirected too many times.' };
    if (!res.ok) return { error: `Media download failed (HTTP ${res.status}).` };
    const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!/^(image|video)\//.test(mime)) return { error: `Unsupported media type (${mime || 'unknown'}).` };
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > maxBytes) return { error: `Media file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.` };
    const reader = res.body?.getReader();
    if (!reader) return { error: 'Media download returned no data.' };
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { error: `Media file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.` };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      bytes.set(c, off);
      off += c.byteLength;
    }
    const name = u.pathname.split('/').pop() || 'file';
    void createHash;
    return { bytes, mime, name };
  } catch (e) {
    if (e instanceof Error && e.name === 'TimeoutError') return { error: 'Media download timed out.' };
    return { error: 'Media download failed.' };
  }
}
