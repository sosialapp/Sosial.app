/**
 * Sending a file to a WhatsApp customer (p371): what may go, making photos
 * fit, and the upload. The server checks the same list again
 * (supabase/functions/_shared/chatFiles.ts); a test keeps the two alike.
 */
import { edgeErrorMessage } from '@/lib/functions';
import { createClient } from '@/lib/supabase/client';

const MB = 1024 * 1024;
const OFFICE = 'application/vnd.openxmlformats-officedocument.';

export const CHAT_FILE_TYPES: Record<string, { type: 'image' | 'video' | 'audio' | 'document'; ext: string; max: number }> = {
  'image/jpeg': { type: 'image', ext: 'jpg', max: 5 * MB },
  'image/png': { type: 'image', ext: 'png', max: 5 * MB },
  'video/mp4': { type: 'video', ext: 'mp4', max: 16 * MB },
  'video/3gpp': { type: 'video', ext: '3gp', max: 16 * MB },
  'audio/mpeg': { type: 'audio', ext: 'mp3', max: 16 * MB },
  'audio/mp4': { type: 'audio', ext: 'm4a', max: 16 * MB },
  'audio/aac': { type: 'audio', ext: 'aac', max: 16 * MB },
  'audio/amr': { type: 'audio', ext: 'amr', max: 16 * MB },
  'application/pdf': { type: 'document', ext: 'pdf', max: 50 * MB },
  'text/plain': { type: 'document', ext: 'txt', max: 50 * MB },
  'application/msword': { type: 'document', ext: 'doc', max: 50 * MB },
  'application/vnd.ms-excel': { type: 'document', ext: 'xls', max: 50 * MB },
  'application/vnd.ms-powerpoint': { type: 'document', ext: 'ppt', max: 50 * MB },
  [`${OFFICE}wordprocessingml.document`]: { type: 'document', ext: 'docx', max: 50 * MB },
  [`${OFFICE}spreadsheetml.sheet`]: { type: 'document', ext: 'xlsx', max: 50 * MB },
  [`${OFFICE}presentationml.presentation`]: { type: 'document', ext: 'pptx', max: 50 * MB },
};
export const CAPTION_MAX = 1024;
/** Photos of any kind may be picked: the others are turned into a JPEG first. */
const accept = (...kinds: string[]) => Object.entries(CHAT_FILE_TYPES).filter(([, t]) => kinds.includes(t.type)).flatMap(([m, t]) => [m, `.${t.ext}`]);
export const CHAT_ACCEPT = {
  photos: ['image/*', ...accept('image', 'video')].join(','),
  document: accept('document').join(','),
  audio: accept('audio').join(','),
};

/** Browsers name some files differently, and Windows without Office not at all. */
export function mimeOf(f: { name: string; type: string }): string {
  const said = f.type.split(';')[0].toLowerCase();
  if (CHAT_FILE_TYPES[said] || said.startsWith('image/')) return said;
  if (said === 'audio/x-m4a') return 'audio/mp4';
  if (said === 'audio/mp3') return 'audio/mpeg';
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase();
  return (!said || said === 'application/octet-stream') && ext ? Object.keys(CHAT_FILE_TYPES).find((m) => CHAT_FILE_TYPES[m].ext === ext) ?? said : said;
}

export function chatFileProblem(mime: string, size: number): string | null {
  const t = CHAT_FILE_TYPES[mime];
  if (mime === 'video/quicktime') return 'WhatsApp only takes MP4 videos. This one is a MOV file.';
  if (!t) return 'WhatsApp does not take this kind of file. Send a photo, an MP4 video, audio, a PDF or an Office file.';
  if (!size) return 'This file is empty.';
  if (size > t.max) return `This file is too big. ${{ image: 'Photos', video: 'Videos', audio: 'Audio files', document: 'Documents' }[t.type]} can be up to ${t.max / MB} MB.`;
  return null;
}

export interface PickedFile {
  blob: Blob;
  name: string;
  mime: string;
  kind: 'image' | 'video' | 'audio' | 'document';
  /** A local link to show it with. Take it back with URL.revokeObjectURL. */
  url: string;
}

/** The picked file, ready to send. Throws an Error that says what is wrong. */
export async function pickFile(f: File): Promise<PickedFile> {
  let blob: Blob = f;
  let mime = mimeOf(f);
  let name = f.name || 'file';
  if (mime.startsWith('image/') && (!CHAT_FILE_TYPES[mime] || f.size > CHAT_FILE_TYPES[mime].max)) {
    blob = await asJpeg(f);
    mime = 'image/jpeg';
    name = `${name.replace(/\.[^.]*$/, '')}.jpg`;
  }
  const wrong = chatFileProblem(mime, blob.size);
  if (wrong) throw new Error(wrong);
  return { blob, name, mime, kind: CHAT_FILE_TYPES[mime].type, url: URL.createObjectURL(blob) };
}

async function asJpeg(f: File): Promise<Blob> {
  const pic = await createImageBitmap(f).catch(() => null);
  if (!pic) throw new Error('This photo could not be opened here. Save it as a JPG first.');
  const k = Math.min(1, 2560 / Math.max(pic.width, pic.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(pic.width * k));
  c.height = Math.max(1, Math.round(pic.height * k));
  const x = c.getContext('2d')!;
  // A see-through picture gets white behind it, not black.
  x.fillStyle = '#fff';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(pic, 0, 0, c.width, c.height);
  pic.close();
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.88));
  if (!out) throw new Error('This photo could not be opened here. Save it as a JPG first.');
  return out;
}

/** Puts it in the store and gives back what inbox-send needs. */
export async function uploadChatFile(to: { conversationId: string } | { channelId: string }, f: PickedFile): Promise<{ path: string; mime: string; name: string; size: number }> {
  const { data, error } = await createClient().functions.invoke('media', {
    body: { action: 'chat-upload', ...to, mimeType: f.mime, size: f.blob.size },
  });
  const up = data as { path?: string; url?: string } | null;
  if (error || !up?.path || !up.url) throw new Error((error && (await edgeErrorMessage(error))) || 'The file could not be uploaded. Try again.');
  const r = await fetch(up.url, { method: 'PUT', headers: { 'Content-Type': f.mime }, body: f.blob }).catch(() => null);
  if (!r?.ok) throw new Error('The file could not be uploaded. Try again.');
  return { path: up.path, mime: f.mime, name: f.name, size: f.blob.size };
}
