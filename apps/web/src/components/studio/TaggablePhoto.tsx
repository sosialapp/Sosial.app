'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useMessages } from '@/lib/i18n/client';
import { handleFits, normalizeHandle } from '@/lib/mentions';

/** Where one person sits on the photo, 0..1 from the top-left corner. */
export interface PhotoSpot {
  handle: string;
  x: number;
  y: number;
}

/** What the preview needs to let the user place Instagram photo tags. */
export interface PhotoTagging {
  /** Every tagged handle on the post (the Tag people list). */
  handles: string[];
  /** The ones placed on the photo. */
  spots: PhotoSpot[];
  /** Put `handle` at x/y (adds it to the post's tags when new). */
  onPlace: (handle: string, x: number, y: number) => void;
  /** Take `handle` off the photo; it stays tagged, in the default spot. */
  onUnplace: (handle: string) => void;
}

const round = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;

/**
 * The Instagram preview photo with tap-to-tag, as in the Instagram app: tap
 * where the person is, pick who it is (or type a new handle), and a label
 * marks the spot. Tapping a label takes that person off the photo.
 */
export default function TaggablePhoto({
  imageUrl,
  ratio,
  tagging,
}: {
  imageUrl: string;
  ratio: string;
  tagging: PhotoTagging;
}) {
  const t = useMessages();
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pick) inputRef.current?.focus();
  }, [pick]);

  const choices = tagging.handles.filter((h) => handleFits('instagram', h));

  function onTap(e: MouseEvent<HTMLButtonElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    // Keyboard "clicks" have no pointer position: use the middle.
    const keyboard = e.detail === 0 || r.width === 0 || r.height === 0;
    setPick({
      x: keyboard ? 0.5 : round((e.clientX - r.left) / r.width),
      y: keyboard ? 0.5 : round((e.clientY - r.top) / r.height),
    });
    setDraft('');
  }

  function choose(raw: string) {
    const handle = normalizeHandle(raw);
    if (!pick || !handle || !handleFits('instagram', handle)) return;
    tagging.onPlace(handle, pick.x, pick.y);
    setPick(null);
    setDraft('');
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      choose(draft);
    } else if (e.key === 'Escape') {
      setPick(null);
    }
  }

  return (
    <div>
      <div className="relative">
        <button
          type="button"
          onClick={onTap}
          aria-label={t('tagSpotHint')}
          className="block w-full cursor-crosshair rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imageUrl} alt="" className="w-full rounded-xl object-cover" style={{ aspectRatio: ratio }} />
        </button>

        {tagging.spots.map((s) => (
          <button
            key={s.handle}
            type="button"
            onClick={() => tagging.onUnplace(s.handle)}
            aria-label={t('tagSpotRemove').replace('{h}', `@${s.handle}`)}
            title={t('tagSpotRemove').replace('{h}', `@${s.handle}`)}
            className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-bold text-white shadow"
            style={{ left: `${s.x * 100}%`, top: `${s.y * 100}%` }}
          >
            @{s.handle} <span aria-hidden="true">×</span>
          </button>
        ))}

        {pick ? (
          <div
            role="dialog"
            aria-label={t('tagSpotPick')}
            className="absolute z-10 box-border w-48 max-w-full rounded-xl border border-line bg-card p-2 text-ink shadow-lg"
            style={{
              // Centred on the tap, but kept inside the photo (the card clips anything past it).
              left: `clamp(0px, calc(${pick.x * 100}% - 6rem), max(0px, calc(100% - 12rem)))`,
              top: `${pick.y * 100}%`,
              transform: `translateY(${pick.y > 0.55 ? 'calc(-100% - 8px)' : '8px'})`,
            }}
          >
            <p className="px-1 pb-1.5 text-[11px] font-bold text-muted">{t('tagSpotPick')}</p>
            {choices.length ? (
              <div className="mb-1.5 flex flex-wrap gap-1">
                {choices.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => choose(h)}
                    className="rounded-full bg-surface px-2 py-0.5 text-xs text-ink transition hover:bg-accent-soft"
                  >
                    @{h}
                  </button>
                ))}
              </div>
            ) : null}
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              placeholder={t('tagSpotAdd')}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="field !h-8 w-full !text-xs"
            />
            <div className="mt-1.5 flex justify-end gap-1">
              <button type="button" onClick={() => setPick(null)} className="btn btn-ghost !px-2 !py-1 !text-[11px]">
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => choose(draft)}
                disabled={!handleFits('instagram', normalizeHandle(draft))}
                className="btn btn-primary !px-2 !py-1 !text-[11px] disabled:opacity-50"
              >
                {t('tagSpotAddBtn')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <p className="mt-1.5 text-[11px] text-muted">{t('tagSpotHint')}</p>
    </div>
  );
}
