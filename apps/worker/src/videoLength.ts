/**
 * How long a stored video is, read from its own header. Videos sent in through
 * the API are saved without a length, and TikTok refuses a whole Business post
 * when its cover time lies past the end of the video.
 *
 * MP4 and MOV only (the header sits in the moov box, at the start or the end
 * of the file). Only a few bytes are fetched, never the video itself.
 */
import { storageHeadSize, storageStream } from './rest';

/** Boxes to walk before giving up; a normal file has fewer than ten. */
const MAX_BOXES = 40;

export type ReadAt = (start: number, length: number) => Promise<Buffer | null>;

/** Length in ms, or null when the file does not say. */
export async function mp4LengthMs(read: ReadAt, size: number): Promise<number | null> {
  let at = 0;
  let end = size;
  for (let i = 0; i < MAX_BOXES && at + 8 <= end; i += 1) {
    const head = await read(at, 32);
    if (!head || head.length < 8) return null;
    const type = head.toString('latin1', 4, 8);
    let boxSize = head.readUInt32BE(0);
    let headSize = 8;
    if (boxSize === 1) {
      if (head.length < 16) return null;
      boxSize = Number(head.readBigUInt64BE(8));
      headSize = 16;
    } else if (boxSize === 0) {
      boxSize = end - at;
    }
    if (boxSize < headSize) return null;
    if (type === 'mvhd') {
      const b = await read(at + headSize, 32);
      const long = b?.[0] === 1;
      if (!b || b.length < (long ? 32 : 20)) return null;
      const scale = b.readUInt32BE(long ? 20 : 12);
      const units = long ? Number(b.readBigUInt64BE(24)) : b.readUInt32BE(16);
      // All ones means "unknown"; live recordings say 0.
      if (!scale || !units || (!long && units === 0xffffffff)) return null;
      return Math.round((units / scale) * 1000);
    }
    if (type === 'moov') {
      // Look inside: the length is in its mvhd box.
      end = Math.min(end, at + boxSize);
      at += headSize;
    } else {
      at += boxSize;
    }
  }
  return null;
}

async function readStored(path: string, start: number, length: number): Promise<Buffer | null> {
  const got = await storageStream('post-media', path, { start, end: start + length - 1 });
  if (!got) return null;
  const reader = got.body.getReader();
  const parts: Buffer[] = [];
  let have = 0;
  while (have < length) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(Buffer.from(value));
    have += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(parts).subarray(0, length);
}

/** Best effort: a video whose length can't be read answers null, never an error. */
export async function storedVideoLengthMs(path: string, knownSize?: number | null): Promise<number | null> {
  try {
    const size = knownSize || (await storageHeadSize('post-media', path));
    return size ? await mp4LengthMs((start, length) => readStored(path, start, length), size) : null;
  } catch {
    return null;
  }
}
