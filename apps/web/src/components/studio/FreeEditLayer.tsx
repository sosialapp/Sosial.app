'use client';

/**
 * FreeEditLayer, Canva-style direct manipulation of a page's free elements
 * (lib/studio/freeLayer.ts). It sits above CanvasEditLayer as a sibling
 * overlay (never inside [data-studio-canvas], so exports never capture it).
 * The root ignores the pointer; only the elements' hit boxes and the
 * selection chrome take it, so template blocks underneath stay editable.
 *
 * Click selects (a group selects whole), Shift/Ctrl+click adds, drag moves
 * with snap guides (Alt skips snapping), handles resize (corners keep the
 * ratio for text and images, Shift for shapes, Alt from the centre), the
 * knob rotates (Shift: 15° steps), double-click edits text in place, and a
 * drag on empty background draws a selection box (started by the parent
 * through the ref, since the template layer owns background presses).
 * Keys: Delete, Ctrl+D/C/V/A/G (+Shift ungroup), Ctrl+[ ], arrows nudge.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Group, Lock, RotateCw, Trash2, Ungroup, Unlock } from '@/components/icons';
import {
  applyResize,
  boxOf,
  centerOf,
  duplicateEls,
  elBounds,
  expandGroups,
  groupEls,
  inMarquee,
  isCorner,
  moveEls,
  normRect,
  pasteEls,
  removeEls,
  reorderEls,
  resizeBox,
  rotateElements,
  scaleElements,
  selectionBounds,
  snapAngle,
  snapMove,
  ungroupEls,
  unitsOf,
  type Box,
  type FreeElement,
  type Guide,
  type Handle,
  type Pt,
  type Sizer,
} from '@/lib/studio/freeLayer';
import type { PostPage } from '@/lib/studio/model';
import { freeTextStyle } from './FreeLayerView';

export interface FreeEditApi {
  /** Begin a selection box from a background press (pointer coords in px). */
  startMarquee: (e: React.PointerEvent) => void;
}

/** In-memory clipboard, shared across pages and editor instances. */
let clipboard: FreeElement[] = [];

const ALL_HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CURSOR: Record<Handle, string> = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
};
const SNAP_PX = 6;

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

type Gesture =
  | { mode: 'press'; px: number; py: number; id: string; ids: string[]; els0: FreeElement[]; started: boolean }
  | { mode: 'resize'; px: number; py: number; handle: Handle; els0: FreeElement[]; ids: string[]; box0: Box; single: boolean }
  | { mode: 'rotate'; px: number; py: number; els0: FreeElement[]; ids: string[]; pivot: Pt; a0: number; r0: number; single: boolean }
  | { mode: 'marquee'; start: Pt; add: string[] };

const FreeEditLayer = forwardRef<
  FreeEditApi,
  {
    hostRef: React.RefObject<HTMLDivElement | null>;
    page: PostPage;
    width: number;
    designH: number;
    sel: string[];
    setSel: (ids: string[]) => void;
    edit: (fn: (pg: PostPage) => PostPage) => void;
    begin: () => void;
    live: (fn: (pg: PostPage) => PostPage) => void;
    end: () => void;
  }
>(function FreeEditLayer({ hostRef, page, width, designH, sel, setSel, edit, begin, live, end }, ref) {
  const layerRef = useRef<HTMLDivElement>(null);
  const k = width / 340;
  const W = 340;
  const H = designH;
  const els = page.elements ?? [];
  const elsRef = useRef(els);
  elsRef.current = els;
  const selRef = useRef(sel);
  selRef.current = sel;
  const g = useRef<Gesture | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [badge, setBadge] = useState<{ x: number; y: number; text: string } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const heightsRef = useRef(heights);
  heightsRef.current = heights;
  const [templateBoxes, setTemplateBoxes] = useState<Box[]>([]);

  const hOf: Sizer = useCallback((el) => (el.kind === 'text' ? heightsRef.current[el.id] ?? el.h : el.h), []);

  /* ------------------------------ measuring ------------------------------- */

  // Text boxes grow with their content: read the drawn height back (offset
  // sizes ignore the rotation transform). Template parts become snap targets.
  useLayoutEffect(() => {
    const canvas = hostRef.current?.querySelector<HTMLElement>('[data-studio-canvas]');
    if (!canvas) return;
    const next: Record<string, number> = {};
    canvas.querySelectorAll<HTMLElement>('[data-free-id]').forEach((n) => {
      const id = n.dataset.freeId!;
      next[id] = n.offsetHeight / k;
    });
    setHeights((prev) => {
      const same = Object.keys(next).length === Object.keys(prev).length && Object.keys(next).every((id) => Math.abs((prev[id] ?? -1) - next[id]) < 0.05);
      return same ? prev : next;
    });
    const o = canvas.getBoundingClientRect();
    const boxes: Box[] = [];
    canvas.querySelectorAll('[data-studio-card], [data-studio-part]').forEach((n) => {
      const b = n.getBoundingClientRect();
      if (b.width && b.height) boxes.push({ x: (b.left - o.left) / k, y: (b.top - o.top) / k, w: b.width / k, h: b.height / k });
    });
    setTemplateBoxes((prev) => (JSON.stringify(prev) === JSON.stringify(boxes) ? prev : boxes));
  });

  // Drop selection ids that no longer exist (undo, page flip, delete).
  useEffect(() => {
    const live = sel.filter((id) => els.some((e) => e.id === id));
    if (live.length !== sel.length) setSel(live);
    if (editing && !els.some((e) => e.id === editing)) setEditing(null);
  }, [els, sel, setSel, editing]);
  useEffect(() => setEditing(null), [page.id]);

  /* ------------------------------ helpers --------------------------------- */

  const local = (clientX: number, clientY: number): Pt => {
    const b = layerRef.current!.getBoundingClientRect();
    return { x: (clientX - b.left) / k, y: (clientY - b.top) / k };
  };
  const setEls = (fn: (els: FreeElement[]) => FreeElement[]) => edit((pg) => ({ ...pg, elements: fn(pg.elements ?? []) }));
  const liveEls = (next: FreeElement[]) => live((pg) => ({ ...pg, elements: next }));

  const snapTargets = (ids: string[]) => [
    ...elsRef.current.filter((e) => !ids.includes(e.id) && !e.hidden).map((e) => elBounds(e, hOf)),
    ...templateBoxes,
  ];

  /* ------------------------------ gestures -------------------------------- */

  const onWindowMove = useRef<(e: PointerEvent) => void>(() => {});
  const onWindowUp = useRef<(e: PointerEvent) => void>(() => {});

  onWindowMove.current = (e: PointerEvent) => {
    const s = g.current;
    if (!s) return;
    if (s.mode === 'marquee') {
      const p = local(e.clientX, e.clientY);
      const m = normRect(s.start, p);
      setMarquee(m);
      const hit = expandGroups(elsRef.current, inMarquee(elsRef.current, m, hOf));
      setSel([...new Set([...s.add, ...hit])]);
      return;
    }
    const dxPx = e.clientX - s.px;
    const dyPx = e.clientY - s.py;
    const dx = dxPx / k;
    const dy = dyPx / k;
    if (s.mode === 'press') {
      if (!s.started) {
        if (Math.hypot(dxPx, dyPx) < 3) return;
        s.started = true;
        begin();
      }
      const movable = s.ids.filter((id) => !s.els0.find((x) => x.id === id)?.locked);
      if (!movable.length) return;
      const b0 = selectionBounds(s.els0, movable, hOf)!;
      const moved = { ...b0, x: b0.x + dx, y: b0.y + dy };
      const snap = e.altKey ? { dx: 0, dy: 0, guides: [] } : snapMove(moved, snapTargets(s.ids), W, H, SNAP_PX / k);
      liveEls(moveEls(s.els0, movable, dx + snap.dx, dy + snap.dy));
      setGuides(snap.guides);
      const p = local(e.clientX, e.clientY);
      setBadge({ x: p.x * k, y: p.y * k - 30, text: `${Math.round(moved.x + snap.dx)}, ${Math.round(moved.y + snap.dy)}` });
      return;
    }
    if (s.mode === 'resize') {
      const p = local(e.clientX, e.clientY);
      if (s.single) {
        const el0 = s.els0.find((x) => x.id === s.ids[0])!;
        const corner = isCorner(s.handle);
        const keepAspect = corner && (el0.kind === 'text' || el0.kind === 'image' ? !e.shiftKey : e.shiftKey);
        const b = resizeBox(s.box0, el0.rotate ?? 0, s.handle, dx, dy, { keepAspect, fromCenter: e.altKey, min: 6 });
        const next = applyResize(el0, b, s.handle);
        liveEls(s.els0.map((x) => (x.id === el0.id ? next : x)));
        setBadge({
          x: p.x * k, y: p.y * k - 30,
          text: el0.kind === 'text' && corner ? `${Math.round(next.size ?? 0)} pt` : `${Math.round(b.w)} × ${Math.round(el0.kind === 'text' ? hOf(el0) : b.h)}`,
        });
      } else {
        const b = resizeBox(s.box0, 0, s.handle, dx, dy, { keepAspect: true, fromCenter: e.altKey, min: 8 });
        const sel0 = s.els0.filter((x) => s.ids.includes(x.id));
        // Selection bounds use measured text heights; scale the model boxes.
        const scaled = scaleElements(sel0, s.box0, b);
        liveEls(s.els0.map((x) => scaled.find((y) => y.id === x.id) ?? x));
        setBadge({ x: p.x * k, y: p.y * k - 30, text: `${Math.round((b.w / s.box0.w) * 100)}%` });
      }
      return;
    }
    if (s.mode === 'rotate') {
      const p = local(e.clientX, e.clientY);
      const a = (Math.atan2(p.y - s.pivot.y, p.x - s.pivot.x) * 180) / Math.PI;
      const step = e.shiftKey ? 15 : 0;
      if (s.single) {
        const v = snapAngle(s.r0 + a - s.a0, step);
        liveEls(s.els0.map((x) => (x.id === s.ids[0] ? { ...x, rotate: v || undefined } : x)));
        setBadge({ x: p.x * k, y: p.y * k - 30, text: `${v}°` });
      } else {
        const d = snapAngle(a - s.a0, step);
        const sel0 = s.els0.filter((x) => s.ids.includes(x.id));
        const rotated = rotateElements(sel0, s.pivot, d);
        liveEls(s.els0.map((x) => rotated.find((y) => y.id === x.id) ?? x));
        setBadge({ x: p.x * k, y: p.y * k - 30, text: `${d}°` });
      }
    }
  };

  onWindowUp.current = () => {
    const s = g.current;
    g.current = null;
    setGuides([]);
    setBadge(null);
    setMarquee(null);
    window.removeEventListener('pointermove', moveL);
    window.removeEventListener('pointerup', upL);
    window.removeEventListener('pointercancel', upL);
    if (!s) return;
    if (s.mode === 'marquee') return;
    if (s.mode === 'press') {
      if (s.started) end();
      return;
    }
    end();
  };

  const moveL = useCallback((e: PointerEvent) => onWindowMove.current(e), []);
  const upL = useCallback((e: PointerEvent) => onWindowUp.current(e), []);
  const listen = () => {
    window.addEventListener('pointermove', moveL);
    window.addEventListener('pointerup', upL);
    window.addEventListener('pointercancel', upL);
  };
  useEffect(() => () => {
    window.removeEventListener('pointermove', moveL);
    window.removeEventListener('pointerup', upL);
    window.removeEventListener('pointercancel', upL);
  }, [moveL, upL]);

  useImperativeHandle(ref, () => ({
    startMarquee: (e: React.PointerEvent) => {
      setEditing(null);
      const add = e.shiftKey || e.ctrlKey || e.metaKey ? selRef.current : [];
      if (!add.length) setSel([]);
      g.current = { mode: 'marquee', start: local(e.clientX, e.clientY), add };
      listen();
    },
  }));

  const pressElement = (el: FreeElement) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (editing === el.id) return;
    setEditing(null);
    const unit = expandGroups(els, [el.id]);
    let ids: string[];
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      const on = unit.every((id) => sel.includes(id));
      ids = on ? sel.filter((id) => !unit.includes(id)) : [...new Set([...sel, ...unit])];
      setSel(ids);
      if (on) return;
    } else {
      ids = sel.includes(el.id) ? sel : unit;
      if (!sel.includes(el.id)) setSel(ids);
    }
    g.current = { mode: 'press', px: e.clientX, py: e.clientY, id: el.id, ids, els0: els, started: false };
    listen();
  };

  const startResize = (handle: Handle) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const single = sel.length === 1;
    const box0 = single ? boxOf(els.find((x) => x.id === sel[0])!, hOf) : selectionBounds(els, sel, hOf)!;
    g.current = { mode: 'resize', px: e.clientX, py: e.clientY, handle, els0: els, ids: sel, box0, single };
    begin();
    listen();
  };

  const startRotate = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const single = sel.length === 1;
    const b = single ? boxOf(els.find((x) => x.id === sel[0])!, hOf) : selectionBounds(els, sel, hOf)!;
    const pivot = centerOf(b);
    const p = local(e.clientX, e.clientY);
    const a0 = (Math.atan2(p.y - pivot.y, p.x - pivot.x) * 180) / Math.PI;
    const r0 = single ? els.find((x) => x.id === sel[0])!.rotate ?? 0 : 0;
    g.current = { mode: 'rotate', px: e.clientX, py: e.clientY, els0: els, ids: sel, pivot, a0, r0, single };
    begin();
    listen();
  };

  /* ------------------------------ keyboard -------------------------------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || editing) return;
      const cur = selRef.current;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'v' && clipboard.length) {
        e.preventDefault();
        const res = pasteEls(elsRef.current, clipboard);
        edit((pg) => ({ ...pg, elements: res.els }));
        setSel(res.ids);
        return;
      }
      if (mod && key === 'a' && elsRef.current.length && (cur.length || !document.activeElement || document.activeElement === document.body)) {
        e.preventDefault();
        setSel(elsRef.current.filter((x) => !x.hidden && !x.locked).map((x) => x.id));
        return;
      }
      if (!cur.length) return;
      if (e.key === 'Escape') {
        setSel([]);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        setEls((xs) => removeEls(xs, cur));
        setSel([]);
      } else if (mod && key === 'd') {
        e.preventDefault();
        const res = duplicateEls(elsRef.current, cur);
        edit((pg) => ({ ...pg, elements: res.els }));
        setSel(res.ids);
      } else if (mod && key === 'c') {
        clipboard = elsRef.current.filter((x) => cur.includes(x.id)).map((x) => ({ ...x }));
      } else if (mod && key === 'x') {
        clipboard = elsRef.current.filter((x) => cur.includes(x.id)).map((x) => ({ ...x }));
        setEls((xs) => removeEls(xs, cur));
        setSel([]);
      } else if (mod && key === 'g') {
        e.preventDefault();
        setEls((xs) => (e.shiftKey ? ungroupEls(xs, cur) : groupEls(xs, cur)));
      } else if (mod && (e.key === ']' || e.key === '[')) {
        e.preventDefault();
        setEls((xs) => reorderEls(xs, cur, e.key === ']' ? (e.shiftKey ? 'front' : 'forward') : e.shiftKey ? 'back' : 'backward'));
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
        const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
        setEls((xs) => moveEls(xs, cur, dx, dy));
      } else if (e.key === 'Enter' && cur.length === 1) {
        const el = elsRef.current.find((x) => x.id === cur[0]);
        if (el?.kind === 'text' && !el.locked) {
          e.preventDefault();
          startEditing(el.id);
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, edit, setSel]);

  /* ---------------------------- text editing ------------------------------ */

  const editBase = useRef<FreeElement[] | null>(null);
  const startEditing = (id: string) => {
    editBase.current = elsRef.current;
    begin();
    setSel([id]);
    setEditing(id);
  };
  const finishEditing = () => {
    const id = editing;
    setEditing(null);
    if (!id) return;
    const el = elsRef.current.find((x) => x.id === id);
    if (el && !(el.text ?? '').trim()) {
      liveEls(removeEls(elsRef.current, [id]));
      setSel([]);
    }
    end();
    editBase.current = null;
  };

  /* -------------------------------- render -------------------------------- */

  const selected = els.filter((x) => sel.includes(x.id));
  const single = selected.length === 1 ? selected[0] : null;
  const units = unitsOf(els, sel);
  const allLocked = selected.length > 0 && selected.every((x) => x.locked);
  const anyGrouped = selected.some((x) => x.groupId);
  const multi = selected.length > 1;
  const px = (v: number) => v * k;

  // Frame: a single element gets its rotated box; several get their bounds.
  const frameBox = single ? boxOf(single, hOf) : selectionBounds(els, sel, hOf);
  const frameRot = single ? single.rotate ?? 0 : 0;
  const handlesFor: Handle[] = !frameBox || allLocked
    ? []
    : single
      ? single.kind === 'text'
        ? ['nw', 'ne', 'e', 'se', 'sw', 'w']
        : single.shape === 'line'
          ? ['e', 'w']
          : ALL_HANDLES
      : ['nw', 'ne', 'se', 'sw'];

  const handlePos = (h: Handle): Pt => {
    const b = frameBox!;
    const c = centerOf(b);
    const sx = h.includes('w') ? -1 : h.includes('e') ? 1 : 0;
    const sy = h.includes('n') ? -1 : h.includes('s') ? 1 : 0;
    const r = (frameRot * Math.PI) / 180;
    const lx = (sx * b.w) / 2, ly = (sy * b.h) / 2;
    return { x: c.x + lx * Math.cos(r) - ly * Math.sin(r), y: c.y + lx * Math.sin(r) + ly * Math.cos(r) };
  };
  const knobPos = (): Pt => {
    const b = frameBox!;
    const c = centerOf(b);
    const r = (frameRot * Math.PI) / 180;
    const d = b.h / 2 + 22 / k;
    // local (0, d) below the box, rotated with it
    return { x: c.x - d * Math.sin(r), y: c.y + d * Math.cos(r) };
  };
  const bounds = frameBox ? (single ? elBounds(single, hOf) : frameBox) : null;
  const toolbarTop = bounds ? (bounds.y * k > 46 ? bounds.y * k - 42 : (bounds.y + bounds.h) * k + 34) : 0;
  const toolbarLeft = bounds ? Math.max(-6, Math.min(width - 236, bounds.x * k)) : 0;

  const editingEl = editing ? els.find((x) => x.id === editing) : null;

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 select-none" style={{ zIndex: 30 }}>
      {/* hit boxes, in stacking order so the topmost wins */}
      {els.map((el) => {
        if (el.hidden || el.id === editing) return null;
        const b = boxOf(el, hOf);
        const minH = el.shape === 'line' ? Math.max(b.h, 14 / k) : b.h;
        return (
          <div
            key={el.id}
            onPointerDown={pressElement(el)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (el.kind === 'text' && !el.locked) startEditing(el.id);
            }}
            onPointerEnter={() => setHover(el.id)}
            onPointerLeave={() => setHover((h) => (h === el.id ? null : h))}
            className="pointer-events-auto absolute"
            style={{
              left: px(b.x),
              top: px(b.y + (b.h - minH) / 2),
              width: px(b.w),
              height: px(minH),
              transform: el.rotate ? `rotate(${el.rotate}deg)` : undefined,
              cursor: el.locked ? 'default' : sel.includes(el.id) ? 'move' : 'pointer',
              outline: hover === el.id && !sel.includes(el.id) ? '1.5px solid #8B5CF6' : undefined,
              outlineOffset: 1,
              touchAction: 'none',
            }}
          />
        );
      })}

      {/* group members: thin outlines so a group reads as one */}
      {multi
        ? selected.map((el) => {
            const b = boxOf(el, hOf);
            return (
              <span
                key={`o-${el.id}`}
                className="pointer-events-none absolute border border-[#8B5CF6]/60"
                style={{ left: px(b.x), top: px(b.y), width: px(b.w), height: px(b.h), transform: el.rotate ? `rotate(${el.rotate}deg)` : undefined }}
              />
            );
          })
        : null}

      {/* selection frame + handles */}
      {frameBox && !editing ? (
        <>
          <span
            className="pointer-events-none absolute border-2 border-[#8B5CF6]"
            style={{
              left: px(frameBox.x) - 1, top: px(frameBox.y) - 1, width: px(frameBox.w) + 2, height: px(frameBox.h) + 2,
              transform: frameRot ? `rotate(${frameRot}deg)` : undefined,
              borderStyle: allLocked ? 'dashed' : 'solid',
            }}
          />
          {handlesFor.map((h) => {
            const p = handlePos(h);
            const side = !isCorner(h);
            const horiz = h === 'n' || h === 's';
            const sw = side ? (horiz ? 18 : 6) : 11;
            const sh = side ? (horiz ? 6 : 18) : 11;
            return (
              <span
                key={h}
                onPointerDown={startResize(h)}
                className="pointer-events-auto absolute rounded-full border border-[#8B5CF6] bg-white shadow"
                style={{
                  left: px(p.x) - sw / 2, top: px(p.y) - sh / 2, width: sw, height: sh,
                  transform: frameRot ? `rotate(${frameRot}deg)` : undefined,
                  cursor: CURSOR[h], touchAction: 'none', zIndex: 2,
                }}
              />
            );
          })}
          {!allLocked ? (() => {
            const p = knobPos();
            return (
              <span
                onPointerDown={startRotate}
                title="Drag to rotate (Shift: 15° steps)"
                className="pointer-events-auto absolute flex h-6 w-6 cursor-grab items-center justify-center rounded-full border border-line bg-card text-soft shadow transition hover:text-[#8B5CF6]"
                style={{ left: px(p.x) - 12, top: px(p.y) - 12, touchAction: 'none', zIndex: 2 }}
              >
                <RotateCw className="h-3 w-3" />
              </span>
            );
          })() : null}

          {/* context toolbar */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute flex items-center gap-0.5 rounded-xl border border-line bg-card p-1 shadow-lg"
            style={{ left: toolbarLeft, top: toolbarTop, zIndex: 3 }}
          >
            <Tool label="Duplicate (Ctrl+D)" onClick={() => {
              const res = duplicateEls(els, sel);
              edit((pg) => ({ ...pg, elements: res.els }));
              setSel(res.ids);
            }}><Copy className="h-3.5 w-3.5" /></Tool>
            <Tool label="Bring forward (Ctrl+])" onClick={() => setEls((xs) => reorderEls(xs, sel, 'forward'))}><ArrowUp className="h-3.5 w-3.5" /></Tool>
            <Tool label="Send backward (Ctrl+[)" onClick={() => setEls((xs) => reorderEls(xs, sel, 'backward'))}><ArrowDown className="h-3.5 w-3.5" /></Tool>
            {units.length > 1 ? (
              <Tool label="Group (Ctrl+G)" onClick={() => setEls((xs) => groupEls(xs, sel))}><Group className="h-3.5 w-3.5" /></Tool>
            ) : null}
            {anyGrouped ? (
              <Tool label="Ungroup (Ctrl+Shift+G)" onClick={() => setEls((xs) => ungroupEls(xs, sel))}><Ungroup className="h-3.5 w-3.5" /></Tool>
            ) : null}
            <Tool label={allLocked ? 'Unlock' : 'Lock'} active={allLocked} onClick={() => setEls((xs) => xs.map((x) => (sel.includes(x.id) ? { ...x, locked: !allLocked || undefined } : x)))}>
              {allLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
            </Tool>
            <Tool label="Delete (Del)" danger onClick={() => {
              setEls((xs) => removeEls(xs, sel));
              setSel([]);
            }}><Trash2 className="h-3.5 w-3.5" /></Tool>
          </div>
        </>
      ) : null}

      {/* inline text editor: transparent text over the live render, so what
          you type is exactly what draws (and exports) */}
      {editingEl ? (
        <textarea
          autoFocus
          value={editingEl.text ?? ''}
          onChange={(e) => {
            const v = e.target.value;
            live((pg) => ({ ...pg, elements: (pg.elements ?? []).map((x) => (x.id === editingEl.id ? { ...x, text: v } : x)) }));
          }}
          onBlur={finishEditing}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              (e.target as HTMLTextAreaElement).blur();
            }
            e.stopPropagation();
          }}
          onFocus={(e) => e.currentTarget.select()}
          onPointerDown={(e) => e.stopPropagation()}
          spellCheck={false}
          className="pointer-events-auto absolute resize-none overflow-hidden border-0 bg-transparent p-0 outline-none ring-2 ring-[#8B5CF6]"
          style={{
            ...freeTextStyle(editingEl, k),
            ...(editingEl.bg ? { padding: `${3 * k}px ${6 * k}px`, boxSizing: 'border-box' } : null),
            left: px(editingEl.x),
            top: px(editingEl.y),
            width: px(editingEl.w),
            height: px(hOf(editingEl)) + 2,
            transform: editingEl.rotate ? `rotate(${editingEl.rotate}deg)` : undefined,
            color: 'transparent',
            caretColor: editingEl.color ?? '#111111',
            zIndex: 4,
          }}
        />
      ) : null}

      {/* snap guides */}
      {guides.map((gd, i) =>
        gd.axis === 'x' ? (
          <span key={i} className="pointer-events-none absolute w-px bg-[#EC4899]" style={{ left: px(gd.at), top: px(gd.from), height: px(gd.to - gd.from) }} />
        ) : (
          <span key={i} className="pointer-events-none absolute h-px bg-[#EC4899]" style={{ top: px(gd.at), left: px(gd.from), width: px(gd.to - gd.from) }} />
        ),
      )}

      {marquee ? (
        <span
          className="pointer-events-none absolute border border-[#8B5CF6] bg-[#8B5CF6]/10"
          style={{ left: px(marquee.x), top: px(marquee.y), width: px(marquee.w), height: px(marquee.h) }}
        />
      ) : null}

      {badge ? (
        <span
          className="pointer-events-none absolute rounded-md bg-ink px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-white dark:bg-white dark:text-black"
          style={{ left: badge.x, top: Math.max(0, badge.y), zIndex: 5 }}
        >
          {badge.text}
        </span>
      ) : null}

      <span className="sr-only" aria-live="polite">{selected.length ? `${selected.length} element${selected.length > 1 ? 's' : ''} selected` : ''}</span>
    </div>
  );
});

export default FreeEditLayer;

function Tool({
  label,
  onClick,
  children,
  active,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  active?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
        danger ? 'text-[#9F2F2D] hover:bg-[#FDEBEC]' : active ? 'bg-paper text-ink' : 'text-soft hover:bg-paper hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}
