/**
 * The custom cover of a video, as bytes, for networks that take the image in
 * the request instead of a link. A stored cover (cover_path) wins over a
 * customer's own link (cover_url). A cover that can't be read is an error:
 * the caller stops before posting rather than leaving the cover out.
 */
import { storageDownload, storageSign } from './rest';
import { publicHostProblem } from './publicHost';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export interface CoverImage {
  blob: Blob;
  name: string;
}

/** JPEG, PNG or WebP by the file's first bytes, never by what the server claims. */
export function imageTypeOf(b: Uint8Array): 'jpeg' | 'png' | 'webp' | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  const text = (from: number) => String.fromCharCode(...b.slice(from, from + 4));
  return text(0) === 'RIFF' && text(8) === 'WEBP' ? 'webp' : null;
}

async function download(link: string): Promise<Uint8Array> {
  let url = link;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Error('Cover image: not a valid http(s) URL.');
    const problem = await publicHostProblem(new URL(url).hostname);
    if (problem) throw new Error(`Cover image: ${problem}.`);
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    const next = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
    if (next) {
      await r.body?.cancel();
      url = new URL(next, url).toString();
      continue;
    }
    if (!r.ok || !r.body) throw new Error(`Cover image: the link answered HTTP ${r.status}.`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error('Cover image: over 10 MB.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw new Error('Cover image: too many redirects.');
}

export async function coverImage(options: any): Promise<CoverImage | null> {
  const path = String(options?.cover_path ?? '');
  const link = String(options?.cover_url ?? '');
  if (!path && !link) return null;
  const bytes = path ? await storageDownload(await storageSign('post-media', path)) : await download(link);
  if (bytes.byteLength > MAX_BYTES) throw new Error('Cover image: over 10 MB.');
  const type = imageTypeOf(bytes);
  if (!type) throw new Error('Cover image: must be a JPEG, PNG or WebP file.');
  return {
    blob: new Blob([new Uint8Array(bytes) as unknown as BlobPart], { type: `image/${type}` }),
    name: `cover.${type === 'jpeg' ? 'jpg' : type}`,
  };
}
