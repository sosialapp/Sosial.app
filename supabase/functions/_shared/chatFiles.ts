/**
 * Files a person may send to a customer on WhatsApp (p371): Meta's own list
 * and sizes. No network here, so all of it is tested. The chat page has the
 * same list for its first check (apps/web/src/lib/chatFiles.ts), and a test
 * there keeps the two alike.
 */
const MB = 1024 * 1024;
const OFFICE = "application/vnd.openxmlformats-officedocument.";

export interface ChatFileType {
  type: "image" | "video" | "audio" | "document";
  ext: string;
  max: number;
}
export const CHAT_FILE_TYPES: Record<string, ChatFileType> = {
  "image/jpeg": { type: "image", ext: "jpg", max: 5 * MB },
  "image/png": { type: "image", ext: "png", max: 5 * MB },
  "video/mp4": { type: "video", ext: "mp4", max: 16 * MB },
  "video/3gpp": { type: "video", ext: "3gp", max: 16 * MB },
  "audio/mpeg": { type: "audio", ext: "mp3", max: 16 * MB },
  "audio/mp4": { type: "audio", ext: "m4a", max: 16 * MB },
  "audio/aac": { type: "audio", ext: "aac", max: 16 * MB },
  "audio/amr": { type: "audio", ext: "amr", max: 16 * MB },
  "application/pdf": { type: "document", ext: "pdf", max: 50 * MB },
  "text/plain": { type: "document", ext: "txt", max: 50 * MB },
  "application/msword": { type: "document", ext: "doc", max: 50 * MB },
  "application/vnd.ms-excel": { type: "document", ext: "xls", max: 50 * MB },
  "application/vnd.ms-powerpoint": { type: "document", ext: "ppt", max: 50 * MB },
  [`${OFFICE}wordprocessingml.document`]: { type: "document", ext: "docx", max: 50 * MB },
  [`${OFFICE}spreadsheetml.sheet`]: { type: "document", ext: "xlsx", max: 50 * MB },
  [`${OFFICE}presentationml.presentation`]: { type: "document", ext: "pptx", max: 50 * MB },
};

/** Meta's limit for the words under a file. */
export const CAPTION_MAX = 1024;

/** Why this file cannot go, or null. */
export function chatFileProblem(mime: string, size: number): string | null {
  const t = CHAT_FILE_TYPES[mime];
  if (!t) return "WhatsApp does not take this kind of file. Send a photo, an MP4 video, audio, a PDF or an Office file.";
  if (!Number.isFinite(size) || size <= 0) return "This file is empty.";
  if (size > t.max) return `This file is too big. ${t.type === "image" ? "Photos" : t.type === "video" ? "Videos" : t.type === "audio" ? "Audio files" : "Documents"} can be up to ${t.max / MB} MB.`;
  return null;
}

export interface OutFile {
  type: string;
  mime: string;
  name: string;
  size: number;
  path: string;
  media_id: string;
  state: "ready";
}

/** Where an uploaded file goes: always inside the number's own folder. */
export const chatFilePath = (env: string, workspace: string, channel: string, id: string, mime: string): string =>
  `${env}/${workspace}/${channel}/out-${id}.${CHAT_FILE_TYPES[mime].ext}`;

/** The file a browser says it uploaded, checked. A string = what is wrong. */
export function readOutFile(v: unknown, workspace: string, channel: string): OutFile | string {
  const f = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const path = String(f.path ?? "");
  const mime = String(f.mime ?? "");
  const size = Number(f.size);
  const wrong = chatFileProblem(mime, size);
  if (wrong) return wrong;
  const m = /^[\w-]+\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/out-([0-9a-f-]{36})\.([a-z0-9]+)$/.exec(path);
  if (!m || m[1] !== workspace || m[2] !== channel || m[4] !== CHAT_FILE_TYPES[mime].ext) return "This file could not be read. Add it again.";
  // deno-lint-ignore no-control-regex
  const name = String(f.name ?? "").replace(/[\u0000-\u001f/\\]/g, "").trim().slice(-150) || `file.${m[4]}`;
  return { type: CHAT_FILE_TYPES[mime].type, mime, name, size, path, media_id: m[3], state: "ready" };
}

/** One emoji, or "" to take the reaction back. */
export const goodReaction = (v: unknown): v is string =>
  v === "" || (typeof v === "string" && v.length <= 20 && /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]*$/u.test(v));
