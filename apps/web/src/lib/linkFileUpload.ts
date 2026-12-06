import type { SellFile } from './linkSelling';

/**
 * Upload a file a link page product sells (p201): the bytes go straight to
 * storage on links from /api/sell/files. Small files in one PUT; big ones in
 * parts, three at a time, each retried. Reports progress from 0 to 1.
 */

const CONCURRENCY = 3;
const MAX_ATTEMPTS = 3;

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/sell/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || data.error) throw new Error(data.error || `Upload failed (error ${res.status}).`);
  return data;
}

/** PUT a body, reporting bytes sent; resolves with the ETag. */
function put(url: string, body: Blob, onBytes: (sent: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => onBytes(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve(xhr.getResponseHeader('etag') ?? '') : reject(new Error(`storage ${xhr.status}`)));
    xhr.onerror = () => reject(new Error('network'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

async function putWithRetry(url: string, body: Blob, onBytes: (sent: number) => void, signal?: AbortSignal): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await put(url, body, onBytes, signal);
    } catch (e) {
      if ((e as Error).name === 'AbortError' || attempt >= MAX_ATTEMPTS) throw e;
      onBytes(0);
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
}

type Init = { fileId: string; mode: 'single'; url: string } | { fileId: string; mode: 'multipart'; partSize: number; totalParts: number };

export async function uploadSellFile(file: File, onProgress: (p: number) => void, signal?: AbortSignal): Promise<SellFile> {
  const init = await call<Init>({ action: 'init', name: file.name, size: file.size, mime: file.type || null });
  try {
    if (init.mode === 'single') {
      await putWithRetry(init.url, file, (sent) => onProgress(sent / file.size), signal);
      const { file: done } = await call<{ file: SellFile }>({ action: 'complete', fileId: init.fileId });
      onProgress(1);
      return done;
    }
    const { partSize, totalParts } = init;
    const sent = new Array<number>(totalParts + 1).fill(0);
    const report = () => onProgress(Math.min(0.99, sent.reduce((a, b) => a + b, 0) / file.size));
    const parts: { partNumber: number; etag: string }[] = [];
    let next = 1;
    const worker = async () => {
      while (next <= totalParts) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const n = next++;
        const { urls } = await call<{ urls: { partNumber: number; url: string }[] }>({ action: 'parts', fileId: init.fileId, partNumbers: [n] });
        const chunk = file.slice((n - 1) * partSize, Math.min(file.size, n * partSize));
        const etag = await putWithRetry(urls[0].url, chunk, (b) => { sent[n] = b; report(); }, signal);
        if (!etag) throw new Error('Storage didn’t confirm a part. Check the storage CORS settings expose ETag.');
        parts.push({ partNumber: n, etag });
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, totalParts) }, worker));
    const { file: done } = await call<{ file: SellFile }>({ action: 'complete', fileId: init.fileId, parts });
    onProgress(1);
    return done;
  } catch (e) {
    // Give back the space an unfinished upload holds.
    void call({ action: 'remove', fileId: init.fileId }).catch(() => {});
    throw e;
  }
}
