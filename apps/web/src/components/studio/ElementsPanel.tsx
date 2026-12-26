'use client';

/**
 * ElementsPanel, the "Elements" step: add text / shapes / images, style the
 * selection, align and group it, and manage layers. Canvas manipulation
 * lives in FreeEditLayer; both edit page.elements through the editor's
 * history (edit = one undo step; begin/live/end = one step per drag).
 */
import { useRef, useState } from 'react';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter,
  AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowDown, ArrowUp, Bold, Copy, Eye, EyeOff,
  FlipHorizontal, GripVertical, Group, ImagePlus, Italic, Lock, Trash2, Type, Underline, Ungroup, Unlock,
} from '@/components/icons';
import {
  alignEls,
  displayName,
  distributeEls,
  duplicateEls,
  expandGroups,
  groupEls,
  moveLayerTo,
  newImage,
  newShape,
  newText,
  patchEls,
  removeEls,
  reorderEls,
  shapePath,
  SHAPES,
  TEXT_PRESETS,
  ungroupEls,
  unitsOf,
  type AlignMode,
  type FreeElement,
  type TextPreset,
} from '@/lib/studio/freeLayer';
import { FONT_OPTIONS, PALETTE, type PostPage } from '@/lib/studio/model';
import { Field, Seg, Swatches } from './controls';
import { fontStack } from './FreeLayerView';

/** Read an upload as a persistable data URL, keeping transparency for
 *  PNG / WebP / GIF stickers (JPEG otherwise, to stay small). */
function fileToImage(file: File, maxDim = 1600): Promise<{ uri: string; aspect: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable.');
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        const alpha = /png|webp|gif|svg/i.test(file.type);
        resolve({ uri: c.toDataURL(alpha ? 'image/png' : 'image/jpeg', 0.9), aspect: img.width / Math.max(1, img.height) });
      } catch (e) {
        URL.revokeObjectURL(url);
        reject(e);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that image.'));
    };
    img.src = url;
  });
}

const btn =
  'flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-card text-soft transition hover:bg-paper hover:text-ink disabled:opacity-35';
const btnOn = 'border-ink bg-ink text-white dark:border-white dark:bg-white dark:text-black';

function IconBtn({ label, onClick, on, disabled, children }: { label: string; onClick: () => void; on?: boolean; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick} className={`${btn} ${on ? btnOn : ''}`}>
      {children}
    </button>
  );
}

function Num({ label, value, onChange, step = 1, min, max, suffix }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
  return (
    <label className="flex min-w-0 items-center gap-1.5 rounded-lg border border-line bg-card px-2 py-1.5">
      <span className="text-[11px] font-bold text-faint">{label}</span>
      <input
        type="number"
        value={Math.round(value * 10) / 10}
        step={step}
        min={min}
        max={max}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(min != null || max != null ? Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)) : v);
        }}
        className="w-full min-w-0 bg-transparent text-xs font-bold tabular-nums outline-none"
      />
      {suffix ? <span className="text-[11px] text-faint">{suffix}</span> : null}
    </label>
  );
}

function Range({ value, min, max, step, onStart, onLive, onEnd, format, label }: {
  value: number; min: number; max: number; step: number; label: string;
  onStart: () => void; onLive: (v: number) => void; onEnd: () => void; format?: (v: number) => string;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <input
        type="range" min={min} max={max} step={step} value={value} aria-label={label}
        onPointerDown={onStart} onPointerUp={onEnd} onKeyDown={onStart} onKeyUp={onEnd}
        onChange={(e) => onLive(Number(e.target.value))}
        className="min-w-0 flex-1"
        style={{ '--p': `${max > min ? ((value - min) / (max - min)) * 100 : 0}%` } as React.CSSProperties}
      />
      <span className="w-12 text-right text-[11px] font-bold tabular-nums text-soft">{format ? format(value) : value}</span>
    </div>
  );
}

function ColorPick({ value, onChange, allowNone }: { value?: string; onChange: (c: string | undefined) => void; allowNone?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {allowNone ? (
        <button
          type="button"
          title="None"
          aria-label="No color"
          aria-pressed={!value}
          onClick={() => onChange(undefined)}
          className={`relative h-8 w-8 overflow-hidden rounded-full border bg-white transition ${!value ? 'scale-110 border-accent ring-2 ring-accent' : 'border-black/10'}`}
        >
          <span className="absolute left-1/2 top-[-4px] h-10 w-0.5 -translate-x-1/2 rotate-45 bg-[#EF4444]" />
        </button>
      ) : null}
      <Swatches colors={PALETTE.slice(0, 12)} value={value} onChange={onChange} />
      <label className="relative h-8 w-8 cursor-pointer overflow-hidden rounded-full border border-black/10" title="Custom color" style={{ background: 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }}>
        <input
          type="color"
          value={/^#[0-9a-f]{6}/i.test(value ?? '') ? value!.slice(0, 7) : '#111111'}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 cursor-pointer opacity-0"
          aria-label="Custom color"
        />
      </label>
    </div>
  );
}

export default function ElementsPanel({
  page,
  designH,
  sel,
  setSel,
  edit,
  begin,
  live,
  end,
}: {
  page: PostPage;
  designH: number;
  sel: string[];
  setSel: (ids: string[]) => void;
  edit: (fn: (pg: PostPage) => PostPage) => void;
  begin: () => void;
  live: (fn: (pg: PostPage) => PostPage) => void;
  end: () => void;
}) {
  const els = page.elements ?? [];
  const W = 340;
  const H = designH;
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragLayer, setDragLayer] = useState<string | null>(null);

  const setEls = (fn: (xs: FreeElement[]) => FreeElement[]) => edit((pg) => ({ ...pg, elements: fn(pg.elements ?? []) }));
  const add = (el: FreeElement) => {
    edit((pg) => ({ ...pg, elements: [...(pg.elements ?? []), el] }));
    setSel([el.id]);
  };
  const patchSel = (patch: Partial<FreeElement>) => setEls((xs) => patchEls(xs, sel, patch));
  const liveSel = (patch: Partial<FreeElement>) => live((pg) => ({ ...pg, elements: patchEls(pg.elements ?? [], sel, patch) }));

  const selected = els.filter((x) => sel.includes(x.id));
  const one = selected.length === 1 ? selected[0] : null;
  const units = unitsOf(els, sel);
  const kinds = new Set(selected.map((x) => x.kind));
  const onlyText = selected.length > 0 && kinds.size === 1 && kinds.has('text');
  const onlyShape = selected.length > 0 && kinds.size === 1 && kinds.has('shape');
  const first = selected[0];

  const pickFile = async (f: File | undefined, replace?: boolean) => {
    if (!f) return;
    setErr(null);
    try {
      const { uri, aspect } = await fileToImage(f);
      if (replace && one) {
        const h = one.w / aspect;
        patchSel({ uri, h: Math.round(h) });
      } else add(newImage(uri, aspect, W, H));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not read that image.');
    }
  };

  const align = (m: AlignMode) => setEls((xs) => alignEls(xs, sel, m, W, H));
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  return (
    <div className="space-y-5">
      {/* ---------------------------------- add ---------------------------------- */}
      <div className="space-y-3">
        <Field label="Text">
          <div className="grid gap-1.5">
            {(Object.keys(TEXT_PRESETS) as TextPreset[]).map((k) => {
              const p = TEXT_PRESETS[k];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => add(newText(k, W, H, page.title.font ?? page.font))}
                  className="flex items-center gap-2 rounded-xl border border-line bg-card px-3 py-2 text-left transition hover:bg-paper"
                  style={{ fontFamily: fontStack(page.title.font ?? page.font) }}
                >
                  <Type className="h-3.5 w-3.5 shrink-0 text-faint" />
                  <span style={{ fontSize: Math.max(12, Math.min(19, p.size * 0.62)), fontWeight: p.bold ? 800 : 500 }} className="truncate">
                    {p.label}
                  </span>
                </button>
              );
            })}
          </div>
        </Field>
        <Field label="Shapes">
          <div className="grid grid-cols-6 gap-1.5">
            {SHAPES.map((s) => (
              <button
                key={s.label}
                type="button"
                title={s.label}
                aria-label={`Add ${s.label.toLowerCase()}`}
                onClick={() => add(newShape(s.shape, W, H, s.radius))}
                className="flex aspect-square items-center justify-center rounded-xl border border-line bg-card transition hover:bg-paper"
              >
                <svg width="26" height="26" viewBox="0 0 26 26">
                  <path
                    d={shapePath(s.shape, 26, s.shape === 'line' ? 26 : 26, (s.radius ?? 0) / 4, s.shape === 'line' ? 0 : 0)}
                    fill={s.shape === 'line' ? 'none' : '#8B5CF6'}
                    stroke={s.shape === 'line' ? '#8B5CF6' : 'none'}
                    strokeWidth={s.shape === 'line' ? 3 : 0}
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            ))}
          </div>
        </Field>
        <Field label="Images & stickers" hint="PNGs keep their transparency">
          <button type="button" onClick={() => fileRef.current?.click()} className="btn btn-ghost w-full">
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            Upload image
          </button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} />
          {err ? <p className="text-[11px] font-bold text-[#9F2F2D]">{err}</p> : null}
        </Field>
      </div>

      {/* -------------------------------- selection ------------------------------ */}
      {selected.length ? (
        <div className="space-y-4 rounded-2xl border border-line bg-paper/60 p-3.5 dark:bg-white/[0.03]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-extrabold">
              {one ? displayName(one) : `${selected.length} elements`}
              {units.length === 1 && selected.length > 1 ? <span className="ml-1.5 font-medium text-faint">group</span> : null}
            </p>
            <div className="flex gap-1">
              <IconBtn label="Duplicate" onClick={() => { const r = duplicateEls(els, sel); edit((pg) => ({ ...pg, elements: r.els })); setSel(r.ids); }}><Copy className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Delete" onClick={() => { setEls((xs) => removeEls(xs, sel)); setSel([]); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
            </div>
          </div>

          {/* text */}
          {onlyText && first ? (
            <>
              {one ? (
                <Field label="Text" hint="or double-click it on the canvas">
                  <textarea
                    value={one.text ?? ''}
                    onFocus={begin}
                    onBlur={end}
                    onChange={(e) => liveSel({ text: e.target.value })}
                    rows={Math.min(5, Math.max(2, (one.text ?? '').split('\n').length))}
                    className="w-full resize-y rounded-xl border border-line bg-card px-3 py-2 text-sm outline-none focus:border-[#8B5CF6]"
                  />
                </Field>
              ) : null}
              <Field label="Font">
                <select
                  value={first.font ?? 'jakarta'}
                  onChange={(e) => patchSel({ font: e.target.value })}
                  className="w-full rounded-xl border border-line bg-card px-3 py-2 text-sm font-bold outline-none"
                  style={{ fontFamily: fontStack(first.font) }}
                >
                  {FONT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value} style={{ fontFamily: fontStack(o.value) }}>{o.label}</option>
                  ))}
                </select>
              </Field>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="w-24"><Num label="Size" value={first.size ?? 16} min={4} max={200} onChange={(v) => patchSel({ size: v })} /></div>
                <IconBtn label="Bold" on={!!first.bold} onClick={() => patchSel({ bold: !first.bold })}><Bold className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label="Italic" on={!!first.italic} onClick={() => patchSel({ italic: !first.italic })}><Italic className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label="Underline" on={!!first.underline} onClick={() => patchSel({ underline: !first.underline })}><Underline className="h-3.5 w-3.5" /></IconBtn>
                <Seg
                  options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }]}
                  value={first.align ?? 'center'}
                  onChange={(v) => patchSel({ align: v })}
                />
              </div>
              <Field label="Color"><ColorPick value={first.color} onChange={(c) => patchSel({ color: c ?? '#111111' })} /></Field>
              <Field label="Highlight"><ColorPick allowNone value={first.bg} onChange={(c) => patchSel({ bg: c })} /></Field>
              <Field label="Line height">
                <Range label="Line height" value={first.lineHeight ?? 1.2} min={0.8} max={2.5} step={0.05} onStart={begin} onEnd={end} onLive={(v) => liveSel({ lineHeight: v })} format={(v) => v.toFixed(2)} />
              </Field>
              <Field label="Letter spacing">
                <Range label="Letter spacing" value={first.spacing ?? 0} min={-2} max={12} step={0.25} onStart={begin} onEnd={end} onLive={(v) => liveSel({ spacing: v || undefined })} />
              </Field>
            </>
          ) : null}

          {/* shape */}
          {onlyShape && first ? (
            <>
              {first.shape !== 'line' ? (
                <Field label="Fill"><ColorPick allowNone value={first.fill} onChange={(c) => patchSel({ fill: c })} /></Field>
              ) : null}
              <Field label={first.shape === 'line' ? 'Line color' : 'Border'}>
                <ColorPick allowNone={first.shape !== 'line'} value={first.stroke} onChange={(c) => patchSel({ stroke: c, ...(c && !first.strokeW ? { strokeW: 3 } : {}) })} />
              </Field>
              {first.stroke ? (
                <Field label={first.shape === 'line' ? 'Thickness' : 'Border width'}>
                  <Range label="Stroke width" value={first.strokeW ?? 0} min={0} max={30} step={0.5} onStart={begin} onEnd={end} onLive={(v) => liveSel({ strokeW: v })} />
                </Field>
              ) : null}
              {first.shape === 'rect' ? (
                <Field label="Corner radius">
                  <Range label="Corner radius" value={first.radius ?? 0} min={0} max={120} step={1} onStart={begin} onEnd={end} onLive={(v) => liveSel({ radius: v || undefined })} />
                </Field>
              ) : null}
            </>
          ) : null}

          {/* image */}
          {one?.kind === 'image' ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => replaceRef.current?.click()} className="btn btn-ghost !px-3 !py-1.5 !text-xs">
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" /> Replace
                </button>
                <input ref={replaceRef} type="file" accept="image/*" className="hidden" onChange={(e) => { void pickFile(e.target.files?.[0], true); e.target.value = ''; }} />
                <Seg options={[{ value: 'cover', label: 'Fill' }, { value: 'contain', label: 'Fit' }]} value={one.fit ?? 'cover'} onChange={(v) => patchSel({ fit: v })} />
                <IconBtn label="Flip" on={!!one.flipX} onClick={() => patchSel({ flipX: !one.flipX || undefined })}><FlipHorizontal className="h-3.5 w-3.5" /></IconBtn>
              </div>
              <Field label="Corner radius">
                <Range label="Corner radius" value={one.radius ?? 0} min={0} max={Math.round(Math.min(one.w, one.h) / 2)} step={1} onStart={begin} onEnd={end} onLive={(v) => liveSel({ radius: v || undefined })} />
              </Field>
            </>
          ) : null}

          {/* common */}
          <Field label="Opacity">
            <Range label="Opacity" value={first?.opacity ?? 1} min={0.05} max={1} step={0.05} onStart={begin} onEnd={end} onLive={(v) => liveSel({ opacity: v >= 1 ? undefined : v })} format={pct} />
          </Field>
          {one ? (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <Num label="X" value={one.x} onChange={(v) => patchSel({ x: v })} />
              <Num label="Y" value={one.y} onChange={(v) => patchSel({ y: v })} />
              <Num label="W" value={one.w} min={4} onChange={(v) => patchSel(one.kind === 'image' && one.w ? { w: v, h: (one.h * v) / one.w } : { w: v })} />
              {one.kind !== 'text' ? <Num label="H" value={one.h} min={2} onChange={(v) => patchSel({ h: v })} /> : <Num label="°" value={one.rotate ?? 0} min={-180} max={180} onChange={(v) => patchSel({ rotate: v || undefined })} />}
              {one.kind !== 'text' ? <Num label="°" value={one.rotate ?? 0} min={-180} max={180} onChange={(v) => patchSel({ rotate: v || undefined })} /> : null}
            </div>
          ) : null}

          <Field label={units.length > 1 ? 'Align to each other' : 'Align to page'}>
            <div className="flex flex-wrap gap-1">
              <IconBtn label="Align left" onClick={() => align('left')}><AlignStartVertical className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Align centre" onClick={() => align('hcenter')}><AlignCenterVertical className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Align right" onClick={() => align('right')}><AlignEndVertical className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Align top" onClick={() => align('top')}><AlignStartHorizontal className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Align middle" onClick={() => align('vcenter')}><AlignCenterHorizontal className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Align bottom" onClick={() => align('bottom')}><AlignEndHorizontal className="h-3.5 w-3.5" /></IconBtn>
              <span className="mx-1 w-px self-stretch bg-line" />
              <IconBtn label="Distribute horizontally" disabled={units.length < 3} onClick={() => setEls((xs) => distributeEls(xs, sel, 'x'))}><AlignHorizontalDistributeCenter className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Distribute vertically" disabled={units.length < 3} onClick={() => setEls((xs) => distributeEls(xs, sel, 'y'))}><AlignVerticalDistributeCenter className="h-3.5 w-3.5" /></IconBtn>
            </div>
          </Field>

          <div className="flex flex-wrap gap-1">
            <IconBtn label="Bring forward" onClick={() => setEls((xs) => reorderEls(xs, sel, 'forward'))}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
            <IconBtn label="Send backward" onClick={() => setEls((xs) => reorderEls(xs, sel, 'backward'))}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
            <button type="button" onClick={() => setEls((xs) => reorderEls(xs, sel, 'front'))} className="rounded-full border border-line bg-card px-2.5 text-[11px] font-bold text-soft hover:bg-paper">To front</button>
            <button type="button" onClick={() => setEls((xs) => reorderEls(xs, sel, 'back'))} className="rounded-full border border-line bg-card px-2.5 text-[11px] font-bold text-soft hover:bg-paper">To back</button>
            <span className="flex-1" />
            {units.length > 1 ? (
              <button type="button" onClick={() => setEls((xs) => groupEls(xs, sel))} className="btn btn-ghost !px-2.5 !py-1 !text-[11px]"><Group className="h-3.5 w-3.5" /> Group</button>
            ) : null}
            {selected.some((x) => x.groupId) ? (
              <button type="button" onClick={() => setEls((xs) => ungroupEls(xs, sel))} className="btn btn-ghost !px-2.5 !py-1 !text-[11px]"><Ungroup className="h-3.5 w-3.5" /> Ungroup</button>
            ) : null}
          </div>
        </div>
      ) : els.length ? (
        <p className="rounded-xl bg-paper px-3 py-2.5 text-[11px] leading-relaxed text-muted dark:bg-white/[0.03]">
          Click an element to edit it. Shift+click or drag a box on the background to pick several, Ctrl+G groups them.
        </p>
      ) : null}

      {/* --------------------------------- layers -------------------------------- */}
      {els.length ? (
        <Field label="Layers" hint="top to bottom, drag to reorder">
          <ul className="space-y-1">
            {[...els].reverse().map((el) => {
              const on = sel.includes(el.id);
              const idx = els.findIndex((x) => x.id === el.id);
              const grouped = !!el.groupId;
              return (
                <li
                  key={el.id}
                  draggable={renaming !== el.id}
                  onDragStart={(e) => { setDragLayer(el.id); e.dataTransfer.effectAllowed = 'move'; }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragLayer && dragLayer !== el.id) setEls((xs) => moveLayerTo(xs, dragLayer, xs.findIndex((x) => x.id === el.id)));
                    setDragLayer(null);
                  }}
                  onDragEnd={() => setDragLayer(null)}
                  onClick={(e) => {
                    const unit = expandGroups(els, [el.id]);
                    if (e.shiftKey || e.ctrlKey || e.metaKey) {
                      setSel(unit.every((id) => sel.includes(id)) ? sel.filter((id) => !unit.includes(id)) : [...new Set([...sel, ...unit])]);
                    } else setSel(e.altKey ? [el.id] : unit);
                  }}
                  className={`group flex cursor-pointer items-center gap-1.5 rounded-xl border px-1.5 py-1 transition ${
                    on ? 'border-[#8B5CF6] bg-[#8B5CF6]/10' : 'border-line bg-card hover:bg-paper'
                  } ${dragLayer === el.id ? 'opacity-40' : ''} ${grouped ? 'ml-3' : ''}`}
                >
                  <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-faint" aria-hidden="true" />
                  <LayerThumb el={el} />
                  {renaming === el.id ? (
                    <input
                      autoFocus
                      defaultValue={displayName(el)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={(e) => { const v = e.target.value.trim(); setEls((xs) => patchEls(xs, [el.id], { name: v || undefined })); setRenaming(null); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }}
                      className="min-w-0 flex-1 rounded-md border border-line bg-card px-1.5 py-0.5 text-xs outline-none"
                    />
                  ) : (
                    <span
                      onDoubleClick={(e) => { e.stopPropagation(); setRenaming(el.id); }}
                      title="Double-click to rename"
                      className={`min-w-0 flex-1 truncate text-xs font-bold ${el.hidden ? 'text-faint line-through' : ''}`}
                    >
                      {displayName(el)}
                    </span>
                  )}
                  <span className="flex shrink-0 items-center opacity-70 group-hover:opacity-100">
                    <LayerBtn label="Move layer up" disabled={idx >= els.length - 1} onClick={() => setEls((xs) => moveLayerTo(xs, el.id, idx + 1))}><ArrowUp className="h-3 w-3" /></LayerBtn>
                    <LayerBtn label="Move layer down" disabled={idx <= 0} onClick={() => setEls((xs) => moveLayerTo(xs, el.id, idx - 1))}><ArrowDown className="h-3 w-3" /></LayerBtn>
                    <LayerBtn label={el.locked ? 'Unlock' : 'Lock'} on={!!el.locked} onClick={() => setEls((xs) => patchEls(xs, [el.id], { locked: !el.locked || undefined }))}>
                      {el.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                    </LayerBtn>
                    <LayerBtn label={el.hidden ? 'Show' : 'Hide'} on={!!el.hidden} onClick={() => setEls((xs) => patchEls(xs, [el.id], { hidden: !el.hidden || undefined }))}>
                      {el.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                    </LayerBtn>
                  </span>
                </li>
              );
            })}
          </ul>
        </Field>
      ) : (
        <p className="text-[11px] leading-relaxed text-muted">
          Elements sit on top of the template and go wherever you put them. The template underneath keeps working as before.
        </p>
      )}
    </div>
  );
}

function LayerBtn({ label, onClick, on, disabled, children }: { label: string; onClick: () => void; on?: boolean; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`flex h-6 w-6 items-center justify-center rounded-full transition disabled:opacity-25 ${on ? 'text-ink' : 'text-faint hover:text-ink'}`}
    >
      {children}
    </button>
  );
}

function LayerThumb({ el }: { el: FreeElement }) {
  const box = 'flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-white';
  if (el.kind === 'image') {
    // eslint-disable-next-line @next/next/no-img-element
    return <span className={box}>{el.uri ? <img src={el.uri} alt="" className="h-full w-full object-cover" /> : null}</span>;
  }
  if (el.kind === 'text') {
    return <span className={`${box} text-[11px] font-extrabold`} style={{ color: el.color ?? '#111', fontFamily: fontStack(el.font) }}>T</span>;
  }
  const ar = el.w / Math.max(1, el.h);
  const w = ar >= 1 ? 20 : 20 * ar;
  const h = ar >= 1 ? 20 / ar : 20;
  const line = el.shape === 'line';
  return (
    <span className={box}>
      <svg width={line ? 20 : w} height={line ? 20 : h} viewBox={`0 0 ${line ? 20 : w} ${line ? 20 : h}`}>
        <path
          d={shapePath(el.shape ?? 'rect', line ? 20 : w, line ? 20 : h, (el.radius ?? 0) * (w / Math.max(1, el.w)), 0)}
          fill={line ? 'none' : el.fill ?? 'none'}
          stroke={line ? el.stroke ?? '#111' : el.stroke && el.strokeW ? el.stroke : 'none'}
          strokeWidth={line ? 2.5 : 1}
        />
      </svg>
    </span>
  );
}
