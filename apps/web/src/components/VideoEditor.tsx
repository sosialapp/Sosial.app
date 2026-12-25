'use client';

/**
 * Simple video editor for Create: trim, split and join clips, add text, pick
 * the shape. The canvas draws text with the same code as the finished file
 * (lib/videoEdit drawText). Everything runs in the browser.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Pause, Play, Plus, Scissors, Trash2, Type, Volume2, VolumeX, X } from 'lucide-react';
import SegmentedPills from '@/components/ui/segmented-pills';
import { useT } from '@/lib/i18n/client';
import { videoEditorMessages } from '@/lib/i18n/videoEditor';
import {
  MAX_CLIPS, MAX_SECONDS, MIN_SECONDS, clipAt, clipLength, clock, drawText, frameSize, offsetsOf, placeClip, splitAt, textShows, totalLength,
  type Clip, type Shape, type TextItem, type VideoEdit,
} from '@/lib/videoEdit';
import { VideoEditError, exportVideo, readClip } from '@/lib/videoExport';

const COLORS = ['#FFFFFF', '#FFC62E', '#1C1A14', '#FF4D4D', '#2ED3B7'];
const SHAPES: Shape[] = ['original', '9:16', '1:1', '16:9'];
const EMPTY: VideoEdit = { clips: [], texts: [], shape: 'original', fill: false };

const newId = () => Math.random().toString(36).slice(2, 10);
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));

export default function VideoEditor({
  source,
  initial,
  onClose,
  onSave,
}: {
  /** The video that was opened. Ignored when `initial` continues an earlier edit. */
  source: File;
  initial?: VideoEdit;
  onClose: () => void;
  onSave: (file: File, edit: VideoEdit) => void;
}) {
  const t = useT(videoEditorMessages);
  const [edit, setEdit] = useState<VideoEdit>(initial ?? EMPTY);
  const [clipId, setClipId] = useState<string | null>(initial?.clips[0]?.id ?? null);
  const [textId, setTextId] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [opening, setOpening] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const changed = useRef(false);

  const { clips, texts } = edit;
  const total = totalLength(clips);
  const frame = frameSize(edit.shape, clips[0]);
  const clip = clips.find((c) => c.id === clipId) ?? null;
  const text = texts.find((x) => x.id === textId) ?? null;

  const change = useCallback((fn: (e: VideoEdit) => VideoEdit) => {
    changed.current = true;
    setErr(null);
    setEdit(fn);
  }, []);
  const patchClip = (id: string, p: Partial<Clip>) => change((e) => ({ ...e, clips: e.clips.map((c) => (c.id === id ? { ...c, ...p } : c)) }));
  const patchText = useCallback(
    (id: string, p: Partial<TextItem>) => change((e) => ({ ...e, texts: e.texts.map((x) => (x.id === id ? { ...x, ...p } : x)) })),
    [change],
  );

  /* ---------------------------------------------------------- files ---- */

  const addFiles = useCallback(
    async (files: File[]) => {
      setErr(null);
      setOpening(true);
      try {
        for (const file of files) {
          try {
            const c: Clip = { id: newId(), ...(await readClip(file, file.name)) };
            setEdit((e) => (e.clips.length >= MAX_CLIPS ? e : { ...e, clips: [...e.clips, c] }));
            setClipId((id) => id ?? c.id);
          } catch (e) {
            setErr(fill(t(e instanceof VideoEditError ? e.code : 'errOpen'), { name: file.name }));
          }
        }
      } finally {
        setOpening(false);
      }
    },
    [t],
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || initial) return;
    opened.current = true;
    void addFiles([source]);
  }, [addFiles, initial, source]);

  // One address per file: the two halves of a split clip share it.
  const urls = useRef(new Map<Blob, string>());
  const freeing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const urlOf = (file: Blob) => {
    let u = urls.current.get(file);
    if (!u) urls.current.set(file, (u = URL.createObjectURL(file)));
    return u;
  };
  useEffect(() => {
    const map = urls.current;
    clearTimeout(freeing.current);
    // Later, not now: React's development double mount would free live ones.
    return () => {
      freeing.current = setTimeout(() => map.forEach((u) => URL.revokeObjectURL(u)), 0);
    };
  }, []);

  /* -------------------------------------------------------- preview ---- */

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const live = useRef({ edit, time, playing, textId });
  live.current.edit = edit;
  live.current.playing = playing;
  live.current.textId = textId;
  const boxes = useRef<{ id: string; x: number; y: number; w: number; h: number }[]>([]);

  const seek = useCallback((to: number) => {
    const at = Math.min(Math.max(0, to), Math.max(0, totalLength(live.current.edit.clips) - 0.01));
    live.current.time = at;
    setTime(at);
    const hit = clipAt(live.current.edit.clips, at);
    if (!hit) return;
    const id = live.current.edit.clips[hit.index].id;
    videos.current.forEach((v, k) => k !== id && v.pause());
    const v = videos.current.get(id);
    if (v) v.currentTime = hit.local;
  }, []);

  useEffect(() => {
    let raf = 0;
    let shown = 0;
    let current = '';
    const font = getComputedStyle(document.body).fontFamily;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      const { edit: e, playing: on } = live.current;
      if (!canvas || !ctx || !e.clips.length) return;
      const offsets = offsetsOf(e.clips);
      const hit = clipAt(e.clips, live.current.time)!;
      let { index } = hit;
      let c = e.clips[index];
      let v = videos.current.get(c.id);
      if (on && v) {
        if (current !== c.id) {
          // A new clip takes over: start it at its cut.
          current = c.id;
          if (Math.abs(v.currentTime - hit.local) > 0.15) v.currentTime = hit.local;
        }
        if (v.currentTime >= c.end - 0.02 || v.ended) {
          v.pause();
          index++;
          if (index >= e.clips.length) {
            live.current.time = totalLength(e.clips);
            setTime(live.current.time);
            setPlaying(false);
            return;
          }
          c = e.clips[index];
          current = c.id;
          v = videos.current.get(c.id);
          live.current.time = offsets[index];
          if (v) v.currentTime = c.start;
        } else if (!v.seeking) {
          live.current.time = offsets[index] + Math.max(0, v.currentTime - c.start);
        }
        if (v) {
          v.muted = c.muted;
          if (v.paused) void v.play().catch((e: DOMException) => e.name === 'NotAllowedError' && setPlaying(false));
        }
        if (Math.abs(live.current.time - shown) > 0.08) {
          shown = live.current.time;
          setTime(shown);
        }
      } else {
        current = '';
      }
      // Keep the last picture while a clip is still seeking.
      if (v && v.readyState >= 2) {
        const p = placeClip(c.width, c.height, canvas.width, canvas.height, e.fill);
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(v, p.x, p.y, p.w, p.h);
      } else {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      boxes.current = [];
      for (const x of e.texts) {
        if (!x.text.trim() || !textShows(x, live.current.time)) continue;
        const b = drawText(ctx, x, canvas.width, canvas.height, font);
        boxes.current.push({ id: x.id, ...b });
        if (x.id === live.current.textId && !on) {
          ctx.save();
          ctx.strokeStyle = '#FFC62E';
          ctx.lineWidth = canvas.width / 270;
          ctx.setLineDash([canvas.width / 60, canvas.width / 90]);
          ctx.strokeRect(b.x, b.y, b.w, b.h);
          ctx.restore();
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (!playing) videos.current.forEach((v) => v.pause());
  }, [playing]);

  // A hidden tab draws nothing, so the clip would run on past its cut.
  useEffect(() => {
    const stop = () => document.hidden && setPlaying(false);
    document.addEventListener('visibilitychange', stop);
    return () => document.removeEventListener('visibilitychange', stop);
  }, []);

  // A cut, a new order or a removed clip can leave the playhead past the end.
  useEffect(() => {
    if (live.current.time > total) seek(total);
  }, [total, seek]);

  function togglePlay() {
    if (!clips.length) return;
    if (!playing && live.current.time >= total - 0.05) seek(0);
    setPlaying((p) => !p);
  }

  /* ---------------------------------------------------- moving text ---- */

  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  function pickUp(e: PointerEvent<HTMLCanvasElement>) {
    const p = point(e);
    const hit = [...boxes.current].reverse().find((b) => {
      const x = p.x * frame.width;
      const y = p.y * frame.height;
      return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
    });
    if (!hit) return setTextId(null);
    const item = texts.find((x) => x.id === hit.id)!;
    setPlaying(false);
    setTextId(hit.id);
    drag.current = { id: hit.id, dx: item.x - p.x, dy: item.y - p.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moveText(e: PointerEvent<HTMLCanvasElement>) {
    if (!drag.current) return;
    const p = point(e);
    const keep = (n: number) => Math.min(0.96, Math.max(0.04, n));
    patchText(drag.current.id, { x: keep(p.x + drag.current.dx), y: keep(p.y + drag.current.dy) });
  }

  /* -------------------------------------------------------- actions ---- */

  function addText() {
    const at = Math.min(live.current.time, Math.max(0, total - 1));
    const item: TextItem = { id: newId(), text: t('textNew'), x: 0.5, y: 0.25, size: 0.085, color: COLORS[0], style: 'outline', from: at < 0.2 ? 0 : at, to: null };
    change((e) => ({ ...e, texts: [...e.texts, item] }));
    setTextId(item.id);
  }
  function split() {
    const next = splitAt(clips, time, newId());
    if (!next) return setErr(t('splitNo'));
    if (next.length > MAX_CLIPS) return setErr(fill(t('tooMany'), { n: MAX_CLIPS }));
    setPlaying(false);
    change((e) => ({ ...e, clips: next }));
  }
  function move(id: string, by: number) {
    setPlaying(false);
    change((e) => {
      const list = [...e.clips];
      const i = list.findIndex((c) => c.id === id);
      const [c] = list.splice(i, 1);
      list.splice(i + by, 0, c);
      return { ...e, clips: list };
    });
  }
  function trim(c: Clip, start: number, end: number) {
    setPlaying(false);
    const movedStart = start !== c.start;
    patchClip(c.id, { start, end });
    // Show the frame at the edge being dragged.
    const at = offsetsOf(clips)[clips.findIndex((x) => x.id === c.id)];
    live.current.time = movedStart ? at : at + Math.max(0, end - start - 0.03);
    setTime(live.current.time);
    const v = videos.current.get(c.id);
    if (v) v.currentTime = movedStart ? start : Math.max(start, end - 0.03);
  }

  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  async function save() {
    if (total > MAX_SECONDS) return setErr(fill(t('tooLong'), { n: MAX_SECONDS / 60 }));
    setPlaying(false);
    setErr(null);
    setProgress(0);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const font = getComputedStyle(document.body).fontFamily;
      const file = await exportVideo(edit, { font, signal: ctl.signal, onProgress: (p) => setProgress(p) });
      if (!ctl.signal.aborted) onSave(file, edit);
    } catch (e) {
      if (!ctl.signal.aborted) setErr(fill(t(e instanceof VideoEditError ? e.code : 'errMake'), { name: clips[0]?.name ?? '' }));
    } finally {
      setProgress(null);
      // The Cancel button is gone: keep the keyboard inside the editor.
      dialog.current?.focus();
    }
  }
  const close = useCallback(() => {
    if (abort.current && progress !== null) return abort.current.abort();
    if (changed.current && !window.confirm(t('discard'))) return;
    onClose();
  }, [onClose, progress, t]);

  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      return close();
    }
    if (e.key !== 'Tab') return;
    const all = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(.hidden), textarea, [tabindex="0"]')].filter((x) => x.offsetParent);
    const edge = e.shiftKey ? all[0] : all[all.length - 1];
    if (document.activeElement === edge || document.activeElement === dialog.current) {
      e.preventDefault();
      (e.shiftKey ? all[all.length - 1] : all[0])?.focus();
    }
  }

  const fileRef = useRef<HTMLInputElement>(null);
  const making = progress !== null;
  const shapeOptions = useMemo(() => SHAPES.map((s) => ({ value: s, label: s === 'original' ? t('original') : s })), [t]);
  const small = 'inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-ink/40 disabled:opacity-40';

  return createPortal(
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('title')} onKeyDown={onKey} className="fixed inset-0 z-[80] flex flex-col bg-paper text-ink outline-none">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
        <button type="button" onClick={close} aria-label={t('cancel')} className="grid h-9 w-9 place-items-center rounded-full hover:bg-surface">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
        <h2 className="flex-1 truncate text-base font-bold">{t('title')}</h2>
        <button type="button" onClick={() => void save()} disabled={!clips.length || making || opening} className="rounded-full bg-accent px-5 py-2 text-sm font-bold text-on-accent transition hover:opacity-90 disabled:opacity-40">
          {t('save')}
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row" inert={making}>
        <div className="flex h-[44vh] shrink-0 flex-col items-center gap-3 p-4 lg:h-auto lg:min-w-0 lg:flex-1">
          <div className="relative min-h-0 w-full flex-1">
            {clips.length ? (
              <canvas
                ref={canvasRef}
                width={frame.width}
                height={frame.height}
                onPointerDown={pickUp}
                onPointerMove={moveText}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
                className="absolute inset-0 m-auto max-h-full max-w-full touch-none rounded-2xl bg-black"
              />
            ) : (
              <p className="absolute inset-0 grid place-items-center text-sm text-muted">{opening ? t('opening') : ''}</p>
            )}
          </div>
          <div className="flex w-full max-w-xl items-center gap-3">
            <button type="button" onClick={togglePlay} disabled={!clips.length} aria-label={playing ? t('pause') : t('play')} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ink text-paper disabled:opacity-40">
              {playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0.1, total)}
              step={0.05}
              value={Math.min(time, total)}
              onChange={(e) => {
                setPlaying(false);
                seek(Number(e.target.value));
              }}
              aria-label={t('position')}
              aria-valuetext={clock(time)}
              className="min-w-0 flex-1"
              style={{ '--p': `${total ? (Math.min(time, total) / total) * 100 : 0}%` } as React.CSSProperties}
            />
            <span className="shrink-0 text-xs font-semibold tabular-nums text-muted">{clock(time)} / {clock(total)}</span>
          </div>
        </div>

        <aside className="min-h-0 flex-1 space-y-6 overflow-y-auto border-t border-line p-4 lg:w-[400px] lg:flex-none lg:border-l lg:border-t-0">
          {err ? <p role="alert" className="rounded-xl bg-accent-soft px-3 py-2 text-sm font-medium">{err}</p> : null}

          <section>
            <h3 className="text-sm font-bold">{t('clips')}</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {clips.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={c.id === clipId}
                  onClick={() => {
                    setClipId(c.id);
                    setPlaying(false);
                    seek(offsetsOf(clips)[i]);
                  }}
                  className={`relative h-20 w-14 overflow-hidden rounded-xl border-2 bg-black ${c.id === clipId ? 'border-accent' : 'border-line'}`}
                  aria-label={fill(t('clip'), { n: i + 1 })}
                >
                  <video src={`${urlOf(c.file)}#t=${c.start.toFixed(2)}`} muted playsInline preload="metadata" className="h-full w-full object-cover" aria-hidden="true" />
                  <span className="absolute inset-x-0 bottom-0 bg-black/65 text-center text-[10px] font-bold tabular-nums text-white">{clock(clipLength(c))}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => (clips.length >= MAX_CLIPS ? setErr(fill(t('tooMany'), { n: MAX_CLIPS })) : fileRef.current?.click())}
                disabled={opening}
                className="grid h-20 w-20 place-items-center rounded-xl border border-dashed border-line px-1 text-center text-[11px] font-semibold text-muted hover:border-ink/40 hover:text-ink"
              >
                <span className="grid place-items-center gap-1">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {opening ? t('opening') : t('add')}
                </span>
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="video/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  if (!list.length) return;
                  if (clips.length + list.length > MAX_CLIPS) return setErr(fill(t('tooMany'), { n: MAX_CLIPS }));
                  changed.current = true;
                  void addFiles(list);
                }}
              />
            </div>

            {clip ? (
              <div className="mt-4">
                <RangeBar label={t('trim')} startLabel={t('start')} endLabel={t('end')} max={clip.duration} start={clip.start} end={clip.end} onChange={(s, e) => trim(clip, s, e)} />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={split} className={small}><Scissors className="h-3.5 w-3.5" aria-hidden="true" />{t('split')}</button>
                  {clip.hasAudio ? (
                    <button type="button" onClick={() => patchClip(clip.id, { muted: !clip.muted })} className={small}>
                      {clip.muted ? <VolumeX className="h-3.5 w-3.5" aria-hidden="true" /> : <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />}
                      {clip.muted ? t('unmute') : t('mute')}
                    </button>
                  ) : null}
                  {clips.length > 1 ? (
                    <>
                      <button type="button" onClick={() => move(clip.id, -1)} disabled={clips[0].id === clip.id} aria-label={t('earlier')} title={t('earlier')} className={small}><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /></button>
                      <button type="button" onClick={() => move(clip.id, 1)} disabled={clips[clips.length - 1].id === clip.id} aria-label={t('later')} title={t('later')} className={small}><ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
                      <button
                        type="button"
                        onClick={() => {
                          setPlaying(false);
                          const rest = clips.filter((c) => c.id !== clip.id);
                          change((e) => ({ ...e, clips: rest }));
                          setClipId(rest[0].id);
                        }}
                        className={small}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('remove')}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          <section>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{t('text')}</h3>
              <button type="button" onClick={addText} disabled={!clips.length} className={small}><Type className="h-3.5 w-3.5" aria-hidden="true" />{t('addText')}</button>
            </div>
            {texts.length > 1 || (texts.length && !text) ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {texts.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    aria-pressed={x.id === textId}
                    onClick={() => {
                      setTextId(x.id);
                      setPlaying(false);
                      if (!textShows(x, live.current.time)) seek(x.from + 0.01);
                    }}
                    className={`max-w-[160px] truncate rounded-full border px-3 py-1 text-xs font-semibold ${x.id === textId ? 'border-ink bg-ink text-paper' : 'border-line'}`}
                  >
                    {x.text.trim() || t('text')}
                  </button>
                ))}
              </div>
            ) : null}
            {text ? (
              <div className="mt-3 space-y-4">
                <textarea
                  value={text.text}
                  onChange={(e) => patchText(text.id, { text: e.target.value })}
                  rows={2}
                  maxLength={200}
                  placeholder={t('textPh')}
                  aria-label={t('text')}
                  className="w-full resize-none rounded-xl border border-line bg-card px-3 py-2 text-sm"
                />
                <p className="text-xs text-muted">{t('dragHint')}</p>
                <div className="flex flex-wrap items-center gap-4">
                  <div role="radiogroup" aria-label={t('color')} className="flex gap-2">
                    {COLORS.map((c) => (
                      <button key={c} type="button" role="radio" aria-checked={text.color === c} aria-label={c} onClick={() => patchText(text.id, { color: c })} style={{ background: c, boxShadow: text.color === c ? undefined : 'inset 0 0 0 1px rgba(120,113,108,.45)' }} className={`h-7 w-7 rounded-full ${text.color === c ? 'ring-2 ring-accent ring-offset-2 ring-offset-paper' : ''}`} />
                    ))}
                  </div>
                  <SegmentedPills size="sm" ariaLabel={t('look')} value={text.style} onChange={(style) => patchText(text.id, { style })} options={[{ value: 'outline', label: t('outline') }, { value: 'box', label: t('box') }]} />
                </div>
                <label className="block text-xs font-semibold text-muted">
                  {t('size')}
                  <input type="range" min={0.04} max={0.2} step={0.005} value={text.size} onChange={(e) => patchText(text.id, { size: Number(e.target.value) })} className="mt-2 w-full" style={{ '--p': `${((text.size - 0.04) / 0.16) * 100}%` } as React.CSSProperties} />
                </label>
                <RangeBar
                  label={t('shows')}
                  startLabel={t('start')}
                  endLabel={t('end')}
                  max={total}
                  start={Math.min(text.from, Math.max(0, total - MIN_SECONDS))}
                  end={Math.min(text.to ?? total, total)}
                  onChange={(from, to) => {
                    patchText(text.id, { from, to: to >= total - 0.05 ? null : to });
                    setPlaying(false);
                    seek(from !== text.from ? from : to - 0.05);
                  }}
                />
                <button type="button" onClick={() => { change((e) => ({ ...e, texts: e.texts.filter((x) => x.id !== text.id) })); setTextId(null); }} className={small}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('remove')}
                </button>
              </div>
            ) : null}
          </section>

          <section>
            <h3 className="text-sm font-bold">{t('shape')}</h3>
            <div className="mt-2 flex flex-wrap items-center gap-4">
              <SegmentedPills size="md" ariaLabel={t('shape')} value={edit.shape} onChange={(shape) => change((e) => ({ ...e, shape }))} options={shapeOptions} />
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={edit.fill} onChange={(e) => { const on = e.target.checked; change((x) => ({ ...x, fill: on })); }} />
                {t('fill')}
              </label>
            </div>
          </section>
        </aside>
      </div>

      {/* The players the canvas copies from. On screen, or phones stop them. */}
      <div aria-hidden="true" className="pointer-events-none fixed bottom-0 left-0 h-px w-px overflow-hidden opacity-0">
        {clips.map((c) => (
          <video
            key={c.id}
            ref={(el) => {
              if (el) videos.current.set(c.id, el);
              else videos.current.delete(c.id);
            }}
            src={urlOf(c.file)}
            playsInline
            preload="auto"
            tabIndex={-1}
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime = c.start;
            }}
          />
        ))}
      </div>

      {making ? (
        <div className="absolute inset-0 grid place-items-center bg-black/60 p-6">
          <div className="w-full max-w-sm rounded-2xl bg-card p-6 text-center" role="status">
            <p className="font-bold tabular-nums">{fill(t('making'), { n: Math.round(progress * 100) })}</p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface"><div className="h-full bg-accent transition-[width]" style={{ width: `${progress * 100}%` }} /></div>
            <p className="mt-3 text-xs text-muted">{t('stay')}</p>
            <button type="button" onClick={() => abort.current?.abort()} className={`mt-4 ${small}`}>{t('cancel')}</button>
          </div>
        </div>
      ) : null}
    </div>,
    // Inside the theme root, so dark mode applies.
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}

/** A bar with a start and an end handle, for cutting a clip and timing a text. */
function RangeBar({ label, startLabel, endLabel, max, start, end, onChange }: {
  label: string;
  startLabel: string;
  endLabel: string;
  max: number;
  start: number;
  end: number;
  onChange: (start: number, end: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const held = useRef<'start' | 'end' | null>(null);
  const set = (which: 'start' | 'end', raw: number) => {
    const v = Math.round(raw * 20) / 20;
    if (which === 'start') onChange(Math.min(Math.max(0, v), Math.max(0, end - MIN_SECONDS)), end);
    else onChange(start, Math.max(Math.min(max, raw >= max - 0.03 ? max : v), Math.min(max, start + MIN_SECONDS)));
  };
  const pct = (v: number) => `${max > 0 ? (v / max) * 100 : 0}%`;
  const handle = (which: 'start' | 'end', value: number, name: string) => (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${label}: ${name}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(max * 10) / 10}
      aria-valuenow={Math.round(value * 10) / 10}
      aria-valuetext={clock(value)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 1 : 0.1;
        const by = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }[e.key];
        if (by === undefined) return;
        e.preventDefault();
        set(which, value + by);
      }}
      onPointerDown={(e) => {
        held.current = which;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (held.current !== which || !bar.current) return;
        const r = bar.current.getBoundingClientRect();
        set(which, ((e.clientX - r.left) / r.width) * max);
      }}
      onPointerUp={() => (held.current = null)}
      onPointerCancel={() => (held.current = null)}
      style={{ left: pct(value) }}
      className="absolute top-1/2 grid h-10 w-6 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none place-items-center"
    >
      <span className="h-8 w-2.5 rounded-full border border-ink/20 bg-accent" />
    </div>
  );
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs font-semibold">
        <span className="text-muted">{label}</span>
        <span className="tabular-nums">{clock(start)} - {clock(end)}</span>
      </div>
      <div className="mt-2 px-3">
        <div ref={bar} className="relative h-8 rounded-lg bg-surface">
          <div className="absolute inset-y-0 bg-accent/35" style={{ left: pct(start), width: pct(end - start) }} />
          {handle('start', start, startLabel)}
          {handle('end', end, endLabel)}
        </div>
      </div>
    </div>
  );
}
