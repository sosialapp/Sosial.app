// _shared/mediaDescribe.ts · text the AI can read for an image or video in
// the content bank (p183).
//
//   image  a vision model describes it (what's shown, colours, any text on
//          it). It reads the 640px WebP thumbnail when there is one: plenty
//          for a description, and far fewer tokens than the original.
//   video  a transcript of the speech (files up to 25 MB, the transcription
//          API's limit) plus a description of the thumbnail when there is one.
//
// File URLs are signed by the `media` function with the caller's own token,
// so its membership check applies; nothing here can read another
// workspace's files.

import { OPENAI_MODEL } from "./openaiModel.ts";
import { aiComplete, aiTranscribe, type AiTarget } from "./ai.ts";

export interface MediaAsset {
  id: string;
  kind: "image" | "video";
  storage_path: string;
  thumb_path: string | null;
  storage_backend: string | null;
  mime_type: string | null;
  byte_size: number | null;
  duration_ms: number | null;
  original_filename: string | null;
}

/** Model for image descriptions; override with OPENAI_VISION_MODEL. */
const VISION_MODEL = Deno.env.get("OPENAI_VISION_MODEL") || OPENAI_MODEL;
export const TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024;

const DESCRIBE_PROMPT =
  "Describe this image for a social media team's reference library, so a writer who can't see it can use it. " +
  "Say what it shows, the setting, main colours and style, any products, and the mood. " +
  "Quote any visible text exactly. Don't guess who real people are. " +
  "Plain text, 2 to 5 short sentences, no preamble.";

async function signUrl(supaUrl: string, anonKey: string, authHeader: string, path: string): Promise<string> {
  const r = await fetch(`${supaUrl}/functions/v1/media`, {
    method: "POST",
    headers: { Authorization: authHeader, apikey: anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "sign", items: [{ path, bucket: "post-media" }], expiresIn: 600 }),
  });
  const data = (await r.json().catch(() => null)) as { urls?: string[]; error?: string } | null;
  const url = data?.urls?.[0];
  if (!r.ok || !url) throw new Error(data?.error ?? "Couldn't open that file.");
  return url;
}

async function describeImage(target: AiTarget, url: string): Promise<string> {
  // On Sosial's key the server may pin a vision model; a workspace's own key
  // uses the model it picked.
  const t = target.byo ? target : { ...target, model: VISION_MODEL };
  return await aiComplete(t, {
    user: DESCRIBE_PROMPT,
    images: [url],
    temperature: 0.2,
    maxTokens: 300,
    timeoutMs: 45_000,
  });
}

/** Transcript text, "" when there is no speech, null when the provider can't transcribe. */
async function transcribe(target: AiTarget, url: string, filename: string, mime: string): Promise<string | null> {
  if (target.provider !== "openai") return null;
  const file = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!file.ok) throw new Error("Couldn't read that video.");
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > TRANSCRIBE_MAX_BYTES) return "";
  return await aiTranscribe(target, new Blob([bytes], { type: mime || "video/mp4" }), filename || "video.mp4");
}

/**
 * Describe an image or video. Returns the text to store as the AI part of
 * the bank item's body, and a note when part of it couldn't be done (legacy
 * storage, a video over 25 MB). Throws on a provider failure so the caller
 * can refund the credit.
 */
export async function describeMedia(opts: {
  supaUrl: string;
  anonKey: string;
  authHeader: string;
  target: AiTarget;
  asset: MediaAsset;
}): Promise<{ text: string; note: string }> {
  const { supaUrl, anonKey, authHeader, target, asset } = opts;
  if (asset.storage_backend && asset.storage_backend !== "r2") {
    return { text: "", note: "This file is in older storage, so the AI can't read it. Add your own notes instead." };
  }
  const sign = (p: string) => signUrl(supaUrl, anonKey, authHeader, p);

  if (asset.kind === "image") {
    const url = await sign(asset.thumb_path || asset.storage_path);
    return { text: `[Image] ${await describeImage(target, url)}`, note: "" };
  }

  // Video: transcript, plus the thumbnail's description when there is one.
  const parts: string[] = [];
  let note = "";
  if (asset.thumb_path) {
    const look = await describeImage(target, await sign(asset.thumb_path)).catch(() => "");
    if (look) parts.push(`[Video] ${look}`);
  }
  if ((asset.byte_size ?? 0) > TRANSCRIBE_MAX_BYTES) {
    note = "Videos over 25 MB aren't transcribed yet. Add the key points in your notes.";
  } else {
    const text = await transcribe(target, await sign(asset.storage_path), asset.original_filename ?? "", asset.mime_type ?? "");
    if (text === null) note = "Video transcripts need an OpenAI key, so only the thumbnail was described.";
    else if (text) parts.push(`Transcript: ${text}`);
    else note = "No speech was found in this video.";
  }
  if (!parts.length) parts.push("[Video]");
  return { text: parts.join("\n\n"), note };
}
