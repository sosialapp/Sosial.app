'use client';

import { useEffect, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { BrandIcon } from '@/components/BrandIcon';
import FrameStill from '@/components/FrameStill';
import { useT } from '@/lib/i18n/client';
import { coverMessages } from '@/lib/i18n/covers';
import { fill } from '@/lib/i18n/locales';
import { COVER_END_GAP_MS } from '@/lib/tiktokCover';
import type { CoverPicture, PicturePlatform, WebCovers } from '@/lib/webCovers';

/**
 * Video covers for the networks that take one, mobile parity
 * (src/components/CoverPicker.tsx, saved by lib/webCovers.ts).
 *
 * YouTube and Instagram Reels take a picture, cropped here to the shape each
 * network shows. TikTok takes a moment of the video or, on Business
 * connections only, an own picture; for a photo post, which photo leads.
 */

const SIZE: Record<'youtube' | 'instagram', { w: number; h: number }> = {
  youtube: { w: 1280, h: 720 },
  instagram: { w: 1080, h: 1920 },
};
/** TikTok's box for an own picture, and the smallest side it takes. */
const TT_LONG = 1920;
const TT_SHORT = 1080;
const TT_MIN = 360;

/** YouTube and Reels: centre-crop to their ratio. TikTok: fitted whole. A JPEG well under each cap. */
async function prepare(file: File, platform: PicturePlatform, texts: { small: string; bad: string }): Promise<File> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(texts.bad);
  let cw = bitmap.width;
  let ch = bitmap.height;
  let scale: number;
  if (platform === 'tiktok') {
    const wide = cw > ch;
    scale = Math.min(1, (wide ? TT_LONG : TT_SHORT) / cw, (wide ? TT_SHORT : TT_LONG) / ch);
    if (Math.round(Math.min(cw, ch) * scale) < TT_MIN) throw new Error(texts.small);
  } else {
    const { w, h } = SIZE[platform];
    const ratio = w / h;
    ch = Math.round(cw / ratio);
    if (ch > bitmap.height) {
      ch = bitmap.height;
      cw = Math.round(ch * ratio);
    }
    scale = Math.min(1, w / cw);
  }
  const sx = Math.round((bitmap.width - cw) / 2);
  const sy = Math.round((bitmap.height - ch) / 2);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cw * scale);
  canvas.height = Math.round(ch * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(texts.bad);
  // A JPEG has no see-through parts; white, like the worker does it.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
  if (!blob) throw new Error(texts.bad);
  return new File([blob], `${platform}-cover.jpg`, { type: 'image/jpeg' });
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
  /** The picked TikTok accounts: `own` = one takes an own picture, `old` = one does not. */
  tiktok: { own: boolean; old: boolean; shop: boolean } | null;
  videoUrl?: string;
  /** Attached photo URLs, in order (TikTok photo posts). */
  photos: string[];
}) {
  const t = useT(coverMessages);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ttVideo = !!tiktok && !!videoUrl;
  const ttPhotos = !!tiktok && !videoUrl && photos.length > 1;
  // Revoke object URLs this component made once they're gone.
  const made = useRef<string[]>([]);
  useEffect(() => () => made.current.forEach((u) => URL.revokeObjectURL(u)), []);

  if (!youtube && !instagram && !ttVideo && !ttPhotos) return null;

  const pick = async (platform: PicturePlatform, file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    try {
      const ready = await prepare(file, platform, { small: t('small'), bad: t('bad') });
      const url = URL.createObjectURL(ready);
      made.current.push(url);
      onChange((prev) => ({ ...prev, [platform]: { file: ready, url } }));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : t('bad'));
    }
  };
  const clear = (platform: PicturePlatform) => onChange((prev) => ({ ...prev, [platform]: undefined }));
  const own = tiktok?.own ? value.tiktok : undefined;
  const ttLabel = own ? t('own') : value.tiktokAtMs == null ? t('auto') : `${(value.tiktokAtMs / 1000).toFixed(1)}s`;

  return (
    <div className="mt-3 rounded-2xl border border-line px-3 py-3 sm:px-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-xs font-semibold text-ink">{t('title')}</p>
        <p className="truncate text-[11px] text-faint">{t('sub')}</p>
      </div>
      <div className="mt-2.5 flex flex-wrap items-end gap-3">
        {youtube ? <PictureTile platform="youtube" label="YouTube" cover={value.youtube} onPick={(f) => void pick('youtube', f)} onClear={() => clear('youtube')} /> : null}
        {instagram ? <PictureTile platform="instagram" label="Reels" cover={value.instagram} onPick={(f) => void pick('instagram', f)} onClear={() => clear('instagram')} /> : null}
        {ttVideo ? (
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className={`relative grid h-24 w-[54px] place-items-center overflow-hidden rounded-xl border bg-surface transition hover:border-ink/40 ${open ? 'border-ink' : 'border-line'}`}
              aria-label={`${fill(t('cover'), { name: 'TikTok' })}: ${ttLabel}`}
            >
              {own ? <Picture cover={own} /> : <FrameStill src={videoUrl!} atMs={value.tiktokAtMs ?? 0} />}
              <Badge provider="tiktok" />
              <span className="absolute bottom-1 right-1 grid h-6 w-6 place-items-center rounded-full bg-accent text-[#1C1A14] ring-2 ring-white" aria-hidden="true">
                <Pencil className="h-3 w-3" />
              </span>
            </button>
            <span className="text-[11px] font-medium text-muted">TikTok · {ttLabel}</span>
          </div>
        ) : null}
        {ttPhotos ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex gap-1.5" role="radiogroup" aria-label={fill(t('cover'), { name: 'TikTok' })}>
              {photos.slice(0, 10).map((u, i) => {
                const on = (value.tiktokIndex ?? 0) === i;
                return (
                  <button
                    key={`${u}-${i}`}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={`${t('photo')} ${i + 1}`}
                    onClick={() => onChange((prev) => ({ ...prev, tiktokIndex: i }))}
                    className={`relative h-12 w-12 overflow-hidden rounded-lg border-2 transition ${on ? 'border-ink' : 'border-transparent opacity-70 hover:opacity-100'}`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={u} alt="" className="h-full w-full object-cover" />
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] font-medium text-muted">TikTok · {t('photo')}</span>
          </div>
        ) : null}
      </div>
      {problem ? <p role="alert" className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">{problem}</p> : null}
      {ttVideo && open ? (
        <TikTokPanel
          accounts={tiktok!}
          value={value}
          onChange={onChange}
          videoUrl={videoUrl!}
          onPick={(f) => void pick('tiktok', f)}
          onDone={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

function Badge({ provider }: { provider: PicturePlatform }) {
  const bg = provider === 'youtube' ? '#FF0000' : provider === 'instagram' ? '#E1306C' : '#111111';
  return (
    <span className="absolute left-1 top-1 grid h-4 w-4 place-items-center rounded-[5px] text-white" style={{ background: bg }} aria-hidden="true">
      <BrandIcon provider={provider} mono mark={0.625} className="h-full w-full" />
    </span>
  );
}

/** A picked picture. A stored one has no link for a moment, until it is signed. */
function Picture({ cover, fit = 'object-cover' }: { cover: CoverPicture; fit?: string }) {
  if (!cover.url) return <span className="absolute inset-0 animate-pulse bg-line" aria-hidden="true" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={cover.url} alt="" className={`absolute inset-0 h-full w-full ${fit}`} />;
}

function FileInput({ inputRef, onPick }: { inputRef: React.RefObject<HTMLInputElement | null>; onPick: (file: File | undefined) => void }) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      className="hidden"
      onChange={(e) => {
        onPick(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );
}

function PictureTile({
  platform,
  label,
  cover,
  onPick,
  onClear,
}: {
  platform: 'youtube' | 'instagram';
  label: string;
  cover?: CoverPicture;
  onPick: (file: File | undefined) => void;
  onClear: () => void;
}) {
  const t = useT(coverMessages);
  const input = useRef<HTMLInputElement>(null);
  const wide = platform === 'youtube';
  const name = fill(t('cover'), { name: label });
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative">
        <button
          type="button"
          onClick={() => input.current?.click()}
          className={`relative grid place-items-center overflow-hidden rounded-xl border border-line bg-surface text-faint transition hover:border-ink/40 hover:text-ink ${wide ? 'h-[54px] w-24' : 'h-24 w-[54px]'}`}
          aria-label={`${name}: ${cover ? t('change') : t('choose')}`}
        >
          {cover ? <Picture cover={cover} /> : <span className="text-lg leading-none" aria-hidden="true">+</span>}
          <Badge provider={platform} />
        </button>
        {cover ? (
          <button
            type="button"
            onClick={onClear}
            aria-label={`${name}: ${t('remove')}`}
            className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-ink text-[11px] leading-none text-card shadow"
          >
            ×
          </button>
        ) : null}
        <FileInput inputRef={input} onPick={onPick} />
      </div>
      <span className="text-[11px] font-medium text-muted">{label}</span>
    </div>
  );
}

const PILL = 'rounded-full border border-line px-3 py-1.5 text-xs font-semibold transition hover:border-ink/40';

function TikTokPanel({
  accounts,
  value,
  onChange,
  videoUrl,
  onPick,
  onDone,
}: {
  accounts: { own: boolean; old: boolean; shop: boolean };
  value: WebCovers;
  onChange: (update: (prev: WebCovers) => WebCovers) => void;
  videoUrl: string;
  onPick: (file: File | undefined) => void;
  onDone: () => void;
}) {
  const t = useT(coverMessages);
  const input = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<'moment' | 'own'>(value.tiktok ? 'own' : 'moment');
  /** The picture stays at hand while looking at the video, so going back does not lose it. */
  const aside = useRef<CoverPicture | undefined>(undefined);
  const mode = accounts.own ? source : 'moment';
  const switchTo = (next: 'moment' | 'own') => {
    if (next === source) return;
    setSource(next);
    if (next === 'moment') {
      aside.current = value.tiktok;
      onChange((prev) => ({ ...prev, tiktok: undefined }));
    } else if (aside.current) {
      const kept = aside.current;
      onChange((prev) => ({ ...prev, tiktok: kept }));
    }
  };
  const note = accounts.shop ? t('shop') : !accounts.own ? t('old') : mode === 'own' ? [t('video'), accounts.old ? t('mixed') : ''].filter(Boolean).join(' ') : null;

  return (
    <div className="mt-3 space-y-3 rounded-xl bg-surface p-3">
      {accounts.own ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label={fill(t('cover'), { name: 'TikTok' })}>
          {(['moment', 'own'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={source === k}
              onClick={() => switchTo(k)}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${source === k ? 'border-ink bg-ink text-card' : 'border-line bg-card text-ink hover:border-ink/40'}`}
            >
              {t(k)}
            </button>
          ))}
        </div>
      ) : null}
      {mode === 'moment' ? (
        <FramePicker src={videoUrl} atMs={value.tiktokAtMs} onChange={(ms) => onChange((prev) => ({ ...prev, tiktokAtMs: ms }))} />
      ) : (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => input.current?.click()}
            aria-label={value.tiktok ? t('change') : t('choose')}
            className="relative grid h-40 w-[90px] shrink-0 place-items-center overflow-hidden rounded-xl border border-dashed border-line bg-card text-xl text-faint transition hover:border-ink/40 hover:text-ink"
          >
            {value.tiktok ? <Picture cover={value.tiktok} fit="bg-black object-contain" /> : <span aria-hidden="true">+</span>}
          </button>
          <div className="flex min-w-0 flex-1 flex-wrap gap-2">
            <button type="button" onClick={() => input.current?.click()} className={`${PILL} text-ink`}>{value.tiktok ? t('change') : t('choose')}</button>
            {value.tiktok ? (
              <button type="button" onClick={() => onChange((prev) => ({ ...prev, tiktok: undefined }))} className={`${PILL} text-muted`}>{t('remove')}</button>
            ) : null}
          </div>
          <FileInput inputRef={input} onPick={onPick} />
        </div>
      )}
      <div className="space-y-1 text-[11px] leading-relaxed text-muted">
        {note ? <p>{note}</p> : null}
        <p>{t('until')}</p>
      </div>
      <button type="button" onClick={onDone} className="rounded-full bg-ink px-4 py-1.5 text-xs font-semibold text-card transition hover:opacity-90">{t('done')}</button>
    </div>
  );
}

function FramePicker({ src, atMs, onChange }: { src: string; atMs?: number; onChange: (ms: number | undefined) => void }) {
  const t = useT(coverMessages);
  const [duration, setDuration] = useState(0);
  const ref = useRef<HTMLVideoElement>(null);
  const at = atMs ?? 0;
  useEffect(() => {
    const v = ref.current;
    if (v && v.readyState >= 1 && Math.abs(v.currentTime * 1000 - at) > 40) v.currentTime = at / 1000;
  }, [at]);
  const top = Math.max(0, duration * 1000 - COVER_END_GAP_MS);
  return (
    <div className="flex items-center gap-3">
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
        className="h-40 w-[90px] shrink-0 rounded-xl bg-black object-contain"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted">
          <span>{t('drag')}</span>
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
          aria-label={fill(t('cover'), { name: 'TikTok' })}
          aria-valuetext={`${(at / 1000).toFixed(1)}s`}
          className="mt-2 w-full"
          style={{ '--p': `${top ? (Math.min(at, top) / top) * 100 : 0}%` } as React.CSSProperties}
        />
        {atMs != null ? (
          <button type="button" onClick={() => onChange(undefined)} className={`${PILL} mt-2 text-muted hover:text-ink`}>{t('first')}</button>
        ) : null}
      </div>
    </div>
  );
}
