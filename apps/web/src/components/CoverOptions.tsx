'use client';

import { useEffect, useRef, useState } from 'react';
import { BrandIcon } from '@/components/BrandIcon';
import { uploadMedia } from '@/lib/mediaUpload';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Video covers ("thumbnails") for the networks that take one, mobile parity
 * (src/components/CoverPicker.tsx, the worker's cover_path / ttCoverMs).
 *
 * YouTube and Instagram Reels take a picture, cropped here to the shape each
 * network shows. TikTok's API only takes a frame of the video itself (or, for
 * a photo post, which photo leads), so that one is a scrubber, not an upload.
 */
export interface WebCovers {
  youtube?: { file: File; url: string };
  instagram?: { file: File; url: string };
  /** TikTok video: the frame, in ms from the start. */
  tiktokAtMs?: number;
  /** TikTok photo post: which photo is the cover (0-based). */
  tiktokIndex?: number;
}

type PicturePlatform = 'youtube' | 'instagram';

const SIZE: Record<PicturePlatform, { w: number; h: number }> = {
  youtube: { w: 1280, h: 720 },
  instagram: { w: 1080, h: 1920 },
};

/** Centre-crop to the network's ratio and encode a JPEG well under each cap (YouTube 2 MB). */
async function prepare(file: File, platform: PicturePlatform): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const { w, h } = SIZE[platform];
  const ratio = w / h;
  let cw = bitmap.width;
  let ch = Math.round(cw / ratio);
  if (ch > bitmap.height) {
    ch = bitmap.height;
    cw = Math.round(ch * ratio);
  }
  const sx = Math.round((bitmap.width - cw) / 2);
  const sy = Math.round((bitmap.height - ch) / 2);
  const scale = Math.min(1, w / cw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cw * scale);
  canvas.height = Math.round(ch * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot prepare pictures.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
  if (!blob) throw new Error('Could not read that picture.');
  return new File([blob], `${platform}-cover.jpg`, { type: 'image/jpeg' });
}

/**
 * Upload the chosen pictures and fold every cover into the per-network target
 * options the worker reads. A failed cover upload throws: the user picked it,
 * so posting without it silently would be a surprise.
 */
export async function coverTargetOptions(
  sb: SupabaseClient,
  workspaceId: string,
  covers: WebCovers,
  providers: Set<string>,
): Promise<Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const platform of ['youtube', 'instagram'] as const) {
    const c = covers[platform];
    if (!c || !providers.has(platform)) continue;
    const up = await uploadMedia(sb, workspaceId, c.file, 'image');
    out[platform] = { cover_path: up.storagePath };
  }
  for (const p of ['tiktok', 'tiktok_business'] as const) {
    if (!providers.has(p)) continue;
    if (covers.tiktokAtMs != null) out[p] = { ...(out[p] ?? {}), ttCoverMs: Math.max(0, Math.round(covers.tiktokAtMs)) };
    if (covers.tiktokIndex != null) out[p] = { ...(out[p] ?? {}), ttCoverIndex: covers.tiktokIndex };
  }
  return out;
}

export default function CoverOptions({
  value,
  onChange,
  youtube,
  instagram,
  tiktok,
  videoUrl,
  photos,
}: {
  value: WebCovers;
  /** A state setter: picks finish asynchronously, so updates merge into the latest value. */
  onChange: (update: (prev: WebCovers) => WebCovers) => void;
  /** Which tiles apply to this post (channel picked and the media fits). */
  youtube: boolean;
  instagram: boolean;
  tiktok: boolean;
  videoUrl?: string;
  /** Attached photo URLs, in order (TikTok photo posts). */
  photos: string[];
}) {
  const [framing, setFraming] = useState(false);
  const ttVideo = tiktok && !!videoUrl;
  const ttPhotos = tiktok && !videoUrl && photos.length > 1;
  // Revoke object URLs this component made once they're replaced or gone.
  const made = useRef<string[]>([]);
  useEffect(() => () => made.current.forEach((u) => URL.revokeObjectURL(u)), []);

  if (!youtube && !instagram && !ttVideo && !ttPhotos) return null;

  const pick = async (platform: PicturePlatform, file: File | undefined) => {
    if (!file) return;
    try {
      const ready = await prepare(file, platform);
      const url = URL.createObjectURL(ready);
      made.current.push(url);
      onChange((prev) => ({ ...prev, [platform]: { file: ready, url } }));
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'Could not use that picture.');
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-line px-3 py-3 sm:px-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-xs font-semibold text-ink">Cover</p>
        <p className="truncate text-[11px] text-faint">Optional. Each network uses its own.</p>
      </div>
      <div className="mt-2.5 flex flex-wrap items-end gap-3">
        {youtube ? (
          <PictureTile platform="youtube" label="YouTube" cover={value.youtube} onPick={(f) => void pick('youtube', f)} onClear={() => onChange((prev) => ({ ...prev, youtube: undefined }))} />
        ) : null}
        {instagram ? (
          <PictureTile platform="instagram" label="Reels" cover={value.instagram} onPick={(f) => void pick('instagram', f)} onClear={() => onChange((prev) => ({ ...prev, instagram: undefined }))} />
        ) : null}
        {ttVideo ? (
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFraming((v) => !v)}
              aria-expanded={framing}
              className={`relative grid h-24 w-[54px] place-items-center overflow-hidden rounded-xl border bg-surface transition hover:border-ink/40 ${framing ? 'border-ink' : 'border-line'}`}
              aria-label="Pick the TikTok cover frame"
            >
              <FrameStill src={videoUrl!} atMs={value.tiktokAtMs ?? 0} />
              <Badge provider="tiktok" />
            </button>
            <span className="text-[11px] font-medium text-muted">{value.tiktokAtMs == null ? 'TikTok · auto' : `TikTok · ${(value.tiktokAtMs / 1000).toFixed(1)}s`}</span>
          </div>
        ) : null}
        {ttPhotos ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex gap-1.5" role="radiogroup" aria-label="TikTok cover photo">
              {photos.slice(0, 10).map((u, i) => {
                const on = (value.tiktokIndex ?? 0) === i;
                return (
                  <button
                    key={`${u}-${i}`}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={`Photo ${i + 1}`}
                    onClick={() => onChange((prev) => ({ ...prev, tiktokIndex: i }))}
                    className={`relative h-12 w-12 overflow-hidden rounded-lg border-2 transition ${on ? 'border-ink' : 'border-transparent opacity-70 hover:opacity-100'}`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={u} alt="" className="h-full w-full object-cover" />
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] font-medium text-muted">TikTok · cover photo</span>
          </div>
        ) : null}
      </div>
      {ttVideo && framing ? (
        <FramePicker src={videoUrl!} atMs={value.tiktokAtMs} onChange={(ms) => onChange((prev) => ({ ...prev, tiktokAtMs: ms }))} onDone={() => setFraming(false)} />
      ) : null}
    </div>
  );
}

function Badge({ provider }: { provider: 'youtube' | 'instagram' | 'tiktok' }) {
  const bg = provider === 'youtube' ? '#FF0000' : provider === 'instagram' ? '#E1306C' : '#111111';
  return (
    <span className="absolute left-1 top-1 grid h-4 w-4 place-items-center rounded-[5px] text-white" style={{ background: bg }} aria-hidden="true">
      <BrandIcon provider={provider} mono className="h-2.5 w-2.5" />
    </span>
  );
}

function PictureTile({
  platform,
  label,
  cover,
  onPick,
  onClear,
}: {
  platform: PicturePlatform;
  label: string;
  cover?: { url: string };
  onPick: (file: File | undefined) => void;
  onClear: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const wide = platform === 'youtube';
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative">
        <button
          type="button"
          onClick={() => input.current?.click()}
          className={`relative grid place-items-center overflow-hidden rounded-xl border border-line bg-surface text-faint transition hover:border-ink/40 hover:text-ink ${wide ? 'h-[54px] w-24' : 'h-24 w-[54px]'}`}
          aria-label={cover ? `Change the ${label} cover` : `Add a ${label} cover`}
        >
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover.url} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <span className="text-lg leading-none" aria-hidden="true">+</span>
          )}
          <Badge provider={platform} />
        </button>
        {cover ? (
          <button
            type="button"
            onClick={onClear}
            aria-label={`Remove the ${label} cover`}
            className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-ink text-[11px] leading-none text-card shadow"
          >
            ×
          </button>
        ) : null}
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            onPick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      <span className="text-[11px] font-medium text-muted">{label}</span>
    </div>
  );
}

/** The chosen frame, drawn by a paused video element (no canvas: a signed URL would taint it). */
function FrameStill({ src, atMs }: { src: string; atMs: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const seek = () => {
      try {
        v.currentTime = Math.max(0, atMs / 1000);
      } catch {
        /* not seekable yet */
      }
    };
    if (v.readyState >= 1) seek();
    else v.addEventListener('loadedmetadata', seek, { once: true });
    return () => v.removeEventListener('loadedmetadata', seek);
  }, [src, atMs]);
  return <video ref={ref} src={src} muted playsInline preload="metadata" className="absolute inset-0 h-full w-full object-cover" aria-hidden="true" />;
}

function FramePicker({
  src,
  atMs,
  onChange,
  onDone,
}: {
  src: string;
  atMs?: number;
  onChange: (ms: number | undefined) => void;
  onDone: () => void;
}) {
  const [duration, setDuration] = useState(0);
  const ref = useRef<HTMLVideoElement>(null);
  const at = atMs ?? 0;
  useEffect(() => {
    const v = ref.current;
    if (v && v.readyState >= 1 && Math.abs(v.currentTime * 1000 - at) > 40) v.currentTime = at / 1000;
  }, [at]);
  const top = Math.max(0, duration * 1000 - 250);
  return (
    <div className="mt-3 flex items-center gap-3 rounded-xl bg-surface p-2.5">
      <video
        ref={ref}
        src={src}
        muted
        playsInline
        preload="metadata"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          const known = () => Number.isFinite(v.duration) && v.duration > 0.1;
          if (known()) {
            setDuration(v.duration);
            v.currentTime = at / 1000;
            return;
          }
          // Recorded WebM files often carry no duration: seeking far past the
          // end makes the browser work it out, then come back to the frame.
          const settle = () => {
            if (!known()) return;
            v.removeEventListener('durationchange', settle);
            setDuration(v.duration);
            v.currentTime = at / 1000;
          };
          v.addEventListener('durationchange', settle);
          v.currentTime = 1e7;
        }}
        className="h-28 w-16 shrink-0 rounded-lg bg-black object-cover"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted">
          <span>Drag to the frame TikTok shows</span>
          <span className="tabular-nums text-ink">{(at / 1000).toFixed(1)}s</span>
        </div>
        <input
          type="range"
          min={0}
          max={Math.max(1, Math.round(top))}
          step={50}
          value={Math.min(at, top || at)}
          onChange={(e) => onChange(Number(e.target.value))}
          disabled={!duration}
          aria-label="TikTok cover frame"
          className="mt-2 w-full"
          style={{ '--p': `${top ? (Math.min(at, top) / top) * 100 : 0}%` } as React.CSSProperties}
        />
        <div className="mt-1.5 flex gap-3 text-xs font-semibold">
          <button type="button" onClick={onDone} className="text-ink hover:underline">Done</button>
          {atMs != null ? (
            <button type="button" onClick={() => onChange(undefined)} className="text-muted hover:text-ink">Use the first frame</button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
