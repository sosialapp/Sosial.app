'use client';

/**
 * StudioEditor, web port of mobile EditorScreen: top bar (back / name /
 * undo / redo / Download all / Save / Use in post), live canvas stage with a
 * vertical page pager beside it, numbered step tabs
 * (01 Title · 02 Content · 03 Photo & socials · 04 Elements · 05 Background · 06 Pages).
 * Every page renders offscreen so exports and "Use in post" capture all pages.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Download, Redo2, WandSparkles, Trash2, Undo2 } from '@/components/icons';
import {
  blankPage,
  uid,
  type BackgroundStyle,
  type PfpStyle,
  type PostPage,
  type PostSizeId,
  type PostTitle,
  type StudioProject,
} from '@/lib/studio/model';
import { exportCanvasPng } from '@/lib/studio/exportPng';
import { needsServerExport, serverExportPng, watermarkBlob } from '@/lib/studio/watermarkClient';
import StudioCanvas from './StudioCanvas';
import CanvasEditLayer from './CanvasEditLayer';
import FreeEditLayer, { type FreeEditApi } from './FreeEditLayer';
import ElementsPanel from './ElementsPanel';
import AiStudioPanel from './AiStudioPanel';
import { BackgroundStep, PhotoSocialsStep, TitleStep } from './steps1';
import { ContentStep, PagesStep } from './steps2';

type Step = 'background' | 'title' | 'photo' | 'content' | 'elements' | 'pages';

// Words first, then styling: write the message, then make it look right.
const STEPS: { id: Step; label: string }[] = [
  { id: 'title', label: 'Title' },
  { id: 'content', label: 'Content' },
  { id: 'photo', label: 'Photo & socials' },
  { id: 'elements', label: 'Elements' },
  { id: 'background', label: 'Background' },
  { id: 'pages', label: 'Pages' },
];

/** One grounded hint per step, shown under the sheet so the panel never ends bare. */
const STEP_TIPS: Record<Step, string> = {
  background: 'Pick a preset, then tune the pattern size and opacity to keep text readable.',
  title: 'Keep titles under 6 words, big text and lots of whitespace win the swipe.',
  photo: 'Square photos crop best; Center focus keeps faces in frame.',
  content: 'Click a block on the canvas to select it. Drag to reorder or drop it beside another, Shift+drag (or the move grip) to place it freely, pull the handles to resize, the corner knob rotates.',
  elements: 'Drag on the empty background to box-select, Shift+click to add, Ctrl+G to group. Alt while dragging skips snapping, Alt on a handle resizes from the centre.',
  pages: 'Hook and takeaway cards stay text-only, put the detail in the middle.',
};
const AI_TIP = 'Rough thoughts are enough, a phrase works. Your design stays untouched.';

type Exporting = null | 'use' | 'all' | 'page';

function useStageWidth(max = 420): { ref: React.RefObject<HTMLDivElement | null>; width: number } {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(max);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(Math.min(max, Math.max(240, el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [max]);
  return { ref, width };
}

export default function StudioEditor({
  initial,
  onSave,
  onUsePng,
  onClose,
  onDiscard,
  isNew = false,
}: {
  initial: StudioProject;
  onSave: (p: StudioProject) => void;
  /** Fired by "Use in post" with every page rendered at export size. */
  onUsePng: (blobs: Blob[], title: string, caption: string) => void;
  onClose: () => void;
  /** "Discard changes": put the design back as it was when it was opened (or
   *  remove it when it was brand new) and close the editor. */
  onDiscard: (original: StudioProject, wasNew: boolean) => void;
  /** True when the design did not exist before this editing session. */
  isNew?: boolean;
}) {
  const [project, setProject] = useState<StudioProject>(initial);
  const [pageIndex, setPageIndex] = useState(0);
  const [step, setStep] = useState<Step>('title');
  const [exporting, setExporting] = useState<Exporting>(null);
  // Free: downloads are stamped by the server, so the preview always shows the mark.
  const [wmLocked, setWmLocked] = useState(false);
  useEffect(() => {
    let live = true;
    void needsServerExport().then((v) => { if (live) setWmLocked(v); });
    return () => { live = false; };
  }, []);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  /** The "Save, discard or keep editing?" dialog. */
  const [leaveAsk, setLeaveAsk] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [past, setPast] = useState<StudioProject[]>([]);
  const [future, setFuture] = useState<StudioProject[]>([]);
  const [selBlock, setSelBlock] = useState<string | null>(null);
  // Free elements (Elements step): one selection at a time with the blocks.
  const [freeSel, setFreeSelRaw] = useState<string[]>([]);
  const freeSelRef = useRef(freeSel);
  freeSelRef.current = freeSel;
  const freeRef = useRef<FreeEditApi>(null);
  const setFreeSel = (ids: string[]) => {
    setFreeSelRaw((prev) => (prev.length === ids.length && prev.every((v, i) => v === ids[i]) ? prev : ids));
    if (ids.length) {
      setSelBlock(null);
      setStep('elements');
      setAiOpen(false);
    }
  };
  // Canvas drags update live without history, one undo step on release.
  const gestureBase = useRef<StudioProject | null>(null);
  const gestureMoved = useRef(false);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const exportHostRef = useRef<HTMLDivElement>(null);
  const { ref: stageRef, width: stageW } = useStageWidth(420);

  const page = project.pages[Math.min(pageIndex, project.pages.length - 1)];
  const ratio =
    ({ square: 1, portrait: 1.25, story: 16 / 9, landscape: 9 / 16, a4: 1.414 } as const)[project.sizeId] ?? 1.25;

  /* ------------------------------ auto-save ----------------------------- */
  // Every change saves itself ~0.8 s after the last edit (a drag or a typing
  // burst is one save, since a save also syncs the designs to the server).
  // Whatever is still pending is written when the editor closes or the tab
  // goes away, so nothing is lost between edits.
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const pendingRef = useRef<StudioProject | null>(null);
  const saveTimer = useRef<number | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const flushSave = () => {
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const p = pendingRef.current ?? project;
    pendingRef.current = null;
    onSaveRef.current(p);
    setSaveState('saved');
  };
  // Opening a design is not a change: nothing saves until it differs.
  const openedRef = useRef(initial);
  useEffect(() => {
    if (project === openedRef.current) return;
    pendingRef.current = project;
    setSaveState('saving');
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      const p = pendingRef.current;
      pendingRef.current = null;
      if (p) onSaveRef.current(p);
      setSaveState('saved');
    }, 800);
  }, [project]);
  useEffect(() => {
    const flushIfPending = () => {
      if (!pendingRef.current) return;
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      const p = pendingRef.current;
      pendingRef.current = null;
      onSaveRef.current(p);
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushIfPending();
    };
    window.addEventListener('pagehide', flushIfPending);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flushIfPending);
      document.removeEventListener('visibilitychange', onHide);
      flushIfPending(); // closing the editor or "Use in post"
    };
  }, []);

  /* --------------------------- leaving the editor ------------------------ */
  // Auto-save keeps every edit, so leaving never loses work by accident. What
  // it cannot do is undo: someone who changed their mind needs a way back to
  // how the design was when they opened it. So leaving a changed design (the
  // back arrow, the browser's Back button) asks: keep the changes, discard
  // them, or keep editing. The baseline is the design as opened, or as of the
  // last manual Save.
  const wasNewRef = useRef(isNew);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onDiscardRef = useRef(onDiscard);
  onDiscardRef.current = onDiscard;
  const changed = project !== openedRef.current;
  const changedRef = useRef(false);
  changedRef.current = changed;
  // One extra history entry while the editor is open, so the browser's Back
  // button lands here first instead of leaving the page (copying history.state
  // keeps Next.js's own bookkeeping intact).
  const guardRef = useRef(false);
  const startHref = useRef('');
  const popGuard = () => {
    if (!guardRef.current) return;
    guardRef.current = false;
    window.history.back();
  };
  useEffect(() => {
    startHref.current = window.location.href;
    // Chrome skips history entries a page adds without a user gesture (its
    // back-button anti-abuse rule), so an entry pushed on mount was jumped
    // over and phone Back left with no question. Arm the guard inside the
    // visitor's first tap or key instead, and again after "Keep editing".
    const arm = () => {
      if (guardRef.current || window.location.href !== startHref.current) return;
      window.history.pushState(window.history.state, '', window.location.href);
      guardRef.current = true;
    };
    window.addEventListener('pointerdown', arm, true);
    window.addEventListener('keydown', arm, true);
    const onPop = () => {
      if (!guardRef.current) return; // our own history.back(), see popGuard
      // Back removed our entry; we are still on this page.
      guardRef.current = false;
      if (changedRef.current) {
        // Stay (Back only removed our duplicate entry) and ask. The guard
        // re-arms on the visitor's next tap, e.g. "Keep editing".
        setLeaveAsk(true);
      } else {
        onCloseRef.current();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('pointerdown', arm, true);
      window.removeEventListener('keydown', arm, true);
      window.removeEventListener('popstate', onPop);
      // Closed from inside the page: drop our history entry. After a route
      // change the address already moved on, so leave history alone.
      if (guardRef.current && window.location.href === startHref.current) {
        guardRef.current = false;
        window.history.back();
      }
    };
  }, []);
  // Closing the tab while a save is still pending: the browser's own prompt.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!pendingRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
  useEffect(() => {
    if (!leaveAsk) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLeaveAsk(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [leaveAsk]);
  /** The back arrow: leave at once when nothing changed, otherwise ask. */
  const requestClose = () => {
    if (!changed) {
      popGuard();
      onClose();
      return;
    }
    setLeaveAsk(true);
  };
  const keepAndLeave = () => {
    flushSave();
    popGuard();
    setLeaveAsk(false);
    onClose();
  };
  const discardAndLeave = () => {
    // Nothing pending may be written after this (the unmount flush would
    // bring the discarded edits back).
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pendingRef.current = null;
    popGuard();
    setLeaveAsk(false);
    onDiscardRef.current(openedRef.current, wasNewRef.current);
  };

  /* ------------------------------ history ------------------------------- */

  const commit = (updater: (p: StudioProject) => StudioProject) => {
    setPast((ps) => [...ps.slice(-59), project]);
    setFuture([]);
    setProject(updater(project));
  };

  const undo = () => {
    if (!past.length) return;
    const prev = past[past.length - 1];
    setPast((ps) => ps.slice(0, -1));
    setFuture((f) => [project, ...f]);
    setProject(prev);
  };

  const redo = () => {
    if (!future.length) return;
    const next = future[0];
    setFuture((f) => f.slice(1));
    setPast((ps) => [...ps, project]);
    setProject(next);
  };

  // Ctrl/Cmd+Z undo · Ctrl+Shift+Z / Ctrl+Y redo (never while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [past, future, project]);

  // Arrow keys flip pages (never while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.altKey || freeSelRef.current.length) return;
      if (e.key === 'ArrowLeft') setPageIndex((i) => Math.max(0, i - 1));
      if (e.key === 'ArrowRight') setPageIndex((i) => i + 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [project.pages.length]);

  // Selection belongs to one page.
  useEffect(() => {
    setSelBlock(null);
    setFreeSelRaw([]);
  }, [pageIndex]);

  /* ------------------------------ mutations ----------------------------- */

  const editPage = (fn: (pg: PostPage) => PostPage) =>
    commit((p) => ({ ...p, pages: p.pages.map((pg, i) => (i === pageIndex ? fn(pg) : pg)) }));
  const beginGesture = () => {
    gestureBase.current = project;
    gestureMoved.current = false;
  };
  const liveEditPage = (fn: (pg: PostPage) => PostPage) => {
    gestureMoved.current = true;
    setProject((p) => ({ ...p, pages: p.pages.map((pg, i) => (i === pageIndex ? fn(pg) : pg)) }));
  };
  const endGesture = () => {
    const base = gestureBase.current;
    gestureBase.current = null;
    if (!base || !gestureMoved.current) return;
    setPast((ps) => [...ps.slice(-59), base]);
    setFuture([]);
  };

  const patchPage = (patch: Partial<PostPage>) =>
    commit((p) => ({ ...p, pages: p.pages.map((pg, i) => (i === pageIndex ? { ...pg, ...patch } : pg)) }));
  const patchBackground = (patch: Partial<BackgroundStyle>) =>
    patchPage({ background: { ...page.background, ...patch } });
  const patchTitle = (patch: Partial<PostTitle>) =>
    patchPage({ title: { ...page.title, ...patch } });
  const patchPfp = (patch: Partial<PfpStyle>) =>
    patchPage({ pfp: { ...page.pfp, ...patch } });

  const selectPage = (i: number) => setPageIndex(Math.max(0, Math.min(project.pages.length - 1, i)));
  const addPage = () => {
    commit((p) => ({ ...p, pages: [...p.pages, blankPage()] }));
    setPageIndex(project.pages.length);
  };
  const duplicatePage = () => {
    const copy: PostPage = JSON.parse(JSON.stringify(page));
    copy.id = uid('page');
    commit((p) => {
      const next = [...p.pages];
      next.splice(pageIndex + 1, 0, copy);
      return { ...p, pages: next };
    });
    setPageIndex(pageIndex + 1);
  };
  const deletePage = () => {
    if (project.pages.length <= 1) return;
    const id = page.id;
    commit((p) => ({ ...p, pages: p.pages.filter((pg) => pg.id !== id) }));
    setPageIndex(Math.max(0, pageIndex - 1));
  };
  const movePage = (dir: -1 | 1) => {
    const j = pageIndex + dir;
    if (j < 0 || j >= project.pages.length) return;
    commit((p) => {
      const next = [...p.pages];
      [next[pageIndex], next[j]] = [next[j], next[pageIndex]];
      return { ...p, pages: next };
    });
    setPageIndex(j);
  };

  /** Drop-to-reorder from the filmstrip (hold and drag). */
  const dropPageAt = (targetId: string) => {
    const from = project.pages.findIndex((pg) => pg.id === dragId);
    const to = project.pages.findIndex((pg) => pg.id === targetId);
    setDragId(null);
    if (from < 0 || to < 0 || from === to) return;
    const curId = page.id;
    const next = [...project.pages];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    commit((p) => ({ ...p, pages: next }));
    setPageIndex(next.findIndex((pg) => pg.id === curId));
  };

  /** Swap in AI-written cards, design cloned from the current page. */
  const applyAi = (pages: PostPage[]) => {
    commit((p) => ({ ...p, pages }));
    setPageIndex(0);
    setStep('content');
  };

  /* ------------------------------ exports ------------------------------- */

  /** Every page renders offscreen; pick one node and rasterise at 1080. */
  const exportPagePng = async (i: number): Promise<Blob | null> => {
    // Watermark-required plans: the server draws the card from the design.
    if (await needsServerExport()) return serverExportPng(project, i);
    const host = exportHostRef.current;
    if (!host) return null;
    const node = host.querySelector<HTMLElement>(`[data-export-page="${i}"] [data-studio-canvas]`);
    if (!node) return null;
    return watermarkBlob(await exportCanvasPng(node, 2160));
  };

  const downloadBlob = (blob: Blob, name: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };

  const baseName = () => project.name.trim() || 'design';
  const fileName = (i: number) => `${baseName()}-p${i + 1}.png`;

  const doSave = () => {
    // A manual Save is the new baseline: leaving afterwards asks nothing.
    openedRef.current = pendingRef.current ?? project;
    flushSave();
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1600);
  };

  /** Shared export shell: busy flag, error surface, teardown. */
  const runExport = async (kind: Exclude<Exporting, null>, run: () => Promise<void>) => {
    setExporting(kind);
    setExportErr(null);
    try {
      await run();
    } catch (e) {
      setExportErr(e instanceof Error ? e.message : 'Export failed. Try again.');
    } finally {
      setExporting(null);
    }
  };

  const doDownloadPage = () =>
    runExport('page', async () => {
      // Capture the canvas the user actually sees.
      const node =
        canvasHostRef.current?.querySelector<HTMLElement>('[data-studio-canvas]') ?? null;
      const blob = node && !(await needsServerExport())
        ? await watermarkBlob(await exportCanvasPng(node, 2160))
        : await exportPagePng(pageIndex);
      if (blob) downloadBlob(blob, fileName(pageIndex));
      else setExportErr('Could not render that page. Try again.');
    });

  const doDownloadAll = () =>
    runExport('all', async () => {
      let ok = 0;
      for (let i = 0; i < project.pages.length; i++) {
        const blob = await exportPagePng(i);
        if (blob) {
          downloadBlob(blob, fileName(i));
          ok++;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      if (ok === 0) setExportErr('Could not render the pages. Try again.');
    });

  /** Render EVERY page, then hand all PNGs to the composer. */
  const doUse = () =>
    runExport('use', async () => {
      if (pendingRef.current) flushSave();
      const blobs: Blob[] = [];
      for (let i = 0; i < project.pages.length; i++) {
        const blob = await exportPagePng(i);
        if (blob) blobs.push(blob);
      }
      if (blobs.length) {
        onUsePng(blobs, page.title.text || project.name, page.caption ?? '');
      } else {
        setExportErr('Could not render the pages. Try again.');
      }
    });

  if (!page) return null;

  const filmstrip = (
    <div className="flex max-w-full gap-2 overflow-x-auto px-1 py-1">
      {project.pages.map((pg, i) => (
        <button
          key={pg.id}
          type="button"
          draggable
          onClick={() => selectPage(i)}
          onDragStart={(e) => {
            setDragId(pg.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            dropPageAt(pg.id);
          }}
          onDragEnd={() => setDragId(null)}
          aria-label={`Page ${i + 1}${i === pageIndex ? ', current' : ''}`}
          className={`shrink-0 cursor-grab overflow-hidden rounded-lg transition active:cursor-grabbing ${
            i === pageIndex ? 'ring-2 ring-accent' : 'opacity-60 hover:opacity-100'
          } ${dragId === pg.id ? 'opacity-30' : ''}`}
          style={{ width: 64 }}
        >
          <StudioCanvas page={pg} ratio={ratio} width={64} watermark={false} frame={false} hug />
        </button>
      ))}
    </div>
  );

  const busy = exporting !== null;
  const busyLabel =
    exporting === 'use' ? 'Rendering…' : exporting === 'all' ? 'Exporting…' : 'Saving PNG…';

  return (
    <div className="card overflow-hidden">
      {/* offscreen render host, every page, for exports */}
      <div
        aria-hidden="true"
        style={{ position: 'fixed', left: -99999, top: 0, width: 440, opacity: 0, pointerEvents: 'none' }}
      >
        <div ref={exportHostRef}>
          {project.pages.map((pg, i) => (
            <div key={pg.id} data-export-page={i}>
              <StudioCanvas page={pg} ratio={ratio} width={440} frame={false} hug />
            </div>
          ))}
        </div>
      </div>

      {leaveAsk ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="alertdialog" aria-modal="true" aria-labelledby="leave-title">
          <button type="button" aria-hidden="true" tabIndex={-1} onClick={() => setLeaveAsk(false)} className="absolute inset-0 cursor-default bg-black/40" />
          <div className="card relative w-full max-w-sm p-5">
            <p id="leave-title" className="font-display text-base font-extrabold">Leave this design?</p>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              You changed this design. Your edits are saved as you go. Keep them, or discard everything you
              changed since you opened it?
            </p>
            <div className="mt-4 grid gap-2">
              <button type="button" onClick={keepAndLeave} autoFocus className="btn btn-primary w-full">
                Save and leave
              </button>
              <button type="button" onClick={discardAndLeave} className="btn btn-ghost w-full !text-[#9F2F2D] dark:!text-[#f2a8a8]">
                Discard changes
              </button>
              <button type="button" onClick={() => setLeaveAsk(false)} className="btn btn-ghost w-full">
                Keep editing
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* top bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5 sm:px-4">
        <button
          type="button"
          onClick={requestClose}
          aria-label="Back to templates"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-paper text-soft transition hover:text-ink"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <input
          value={project.name}
          onChange={(e) => commit((p) => ({ ...p, name: e.target.value }))}
          aria-label="Design name"
          className="min-w-0 flex-1 bg-transparent font-display text-sm font-extrabold outline-none"
        />
        <button
          type="button"
          onClick={undo}
          disabled={!past.length}
          aria-label="Undo"
          title="Undo (Ctrl+Z)"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-paper text-soft transition hover:text-ink disabled:opacity-30"
        >
          <Undo2 className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={redo}
          disabled={!future.length}
          aria-label="Redo"
          title="Redo (Ctrl+Shift+Z)"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-paper text-soft transition hover:text-ink disabled:opacity-30"
        >
          <Redo2 className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => setAiOpen((v) => !v)}
          aria-pressed={aiOpen}
          className={`btn shrink-0 !px-3.5 !py-2 !text-xs ${
            aiOpen ? 'btn-primary' : 'btn-ghost'
          }`}
        >
          <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
          AI
        </button>
        <button
          type="button"
          onClick={doDownloadAll}
          disabled={busy}
          className="btn btn-ghost shrink-0 !px-3.5 !py-2 !text-xs"
        >
          {exporting === 'all' ? 'Exporting…' : 'Download all'}
        </button>
        <button
          type="button"
          onClick={doSave}
          className="btn btn-ghost shrink-0 !px-3.5 !py-2 !text-xs"
          title="Changes save automatically"
          aria-live="polite"
        >
          {saveState === 'saving' ? 'Saving…' : savedFlash ? 'Saved ✓' : 'Saved'}
        </button>
        <button type="button" onClick={doUse} disabled={busy} className="btn btn-primary shrink-0 !px-3.5 !py-2 !text-xs">
          {exporting === 'use' ? 'Rendering…' : 'Use in post'}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-0 lg:grid-cols-[minmax(0,460px)_minmax(0,1fr)]">
        {/* stage */}
        <div className="flex flex-col items-center gap-2 border-b border-line bg-bone px-4 py-4 dark:bg-white/[0.02] lg:border-b-0 lg:border-r">
          {/* Page actions, top, icon only */}
          <div className="flex w-full max-w-[420px] flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={duplicatePage}
              aria-label="Duplicate page"
              title="Duplicate page"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-card text-soft transition hover:text-ink"
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
            </button>
            {project.pages.length > 1 ? (
              <button
                type="button"
                onClick={deletePage}
                aria-label="Delete page"
                title="Delete page"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-[#F0D9DA] bg-card text-[#9F2F2D] transition hover:bg-[#FDEBEC] dark:border-[#5b2a2a] dark:text-[#f2a8a8] dark:hover:bg-[#2c1b1b]"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
            <span className="flex-1" />
            <span className="text-[11px] font-bold text-faint">
              Page {pageIndex + 1} / {project.pages.length}
            </span>
          </div>

          {/* Filmstrip, always on top */}
          {project.pages.length > 1 ? filmstrip : null}

          {/* Canvas, pagination lives at the bottom, chevrons on the sides */}
          <div className="w-full max-w-[420px]">
            <div
              ref={stageRef}
              className="relative mx-auto"
              // Deterrent only: no "Save image as", "Copy image" or drag-out of
              // the live canvas, so the PNG download (watermarked by plan) is
              // the way out. Text fields inside keep their normal menu.
              onContextMenu={(e) => {
                const el = e.target as HTMLElement;
                if (!el.closest('input, textarea, [contenteditable="true"]')) e.preventDefault();
              }}
              onDragStart={(e) => e.preventDefault()}
              onCopy={(e) => {
                const el = e.target as HTMLElement;
                if (!el.closest('input, textarea, [contenteditable="true"]')) e.preventDefault();
              }}
            >
              <div ref={canvasHostRef}>
                {/* hug: a full-card page shows at the card's own height, same
                    as the exported PNG (what you see is what you download). */}
                <StudioCanvas page={page} ratio={ratio} width={stageW} watermark={wmLocked ? true : undefined} hug />
              </div>
              <CanvasEditLayer
                hostRef={canvasHostRef}
                page={page}
                designH={340 * ratio}
                selectedId={selBlock}
                onSelect={(id) => {
                  setSelBlock(id);
                  if (id) {
                    setFreeSelRaw([]);
                    setStep('content');
                    setAiOpen(false);
                  }
                }}
                onPart={(part) => {
                  setFreeSelRaw([]);
                  setStep(part === 'title' ? 'title' : part === 'pfp' ? 'photo' : 'content');
                  setAiOpen(false);
                }}
                edit={editPage}
                begin={beginGesture}
                live={liveEditPage}
                end={endGesture}
                quiet={freeSel.length > 0}
                onBackgroundDown={(e) => {
                  freeRef.current?.startMarquee(e);
                  return !!freeRef.current;
                }}
              />
              <FreeEditLayer
                ref={freeRef}
                hostRef={canvasHostRef}
                page={page}
                width={stageW}
                designH={340 * ratio}
                sel={freeSel}
                setSel={setFreeSel}
                edit={editPage}
                begin={beginGesture}
                live={liveEditPage}
                end={endGesture}
              />
            </div>
          </div>

          {/* Bottom pagination, chevron on the left, chevron on the right */}
          {project.pages.length > 1 ? (
            <div className="flex w-full max-w-[420px] items-center justify-between">
              <button
                type="button"
                onClick={() => selectPage(pageIndex - 1)}
                disabled={pageIndex === 0}
                aria-label="Previous page"
                className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition hover:bg-paper-dim hover:text-ink disabled:opacity-30"
              >
                <ChevronLeft className="h-5 w-5" aria-hidden="true" />
              </button>
              <div className="flex items-center gap-2.5">
                <div className="flex gap-1.5">
                  {project.pages.map((pg, i) => (
                    <button
                      key={pg.id}
                      type="button"
                      onClick={() => selectPage(i)}
                      aria-label={`Page ${i + 1}`}
                      className={`h-1.5 rounded-full transition-all ${i === pageIndex ? 'w-5 bg-accent' : 'w-1.5 bg-line'}`}
                    />
                  ))}
                </div>
                <span className="text-xs font-bold text-muted">
                  {pageIndex + 1} / {project.pages.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => selectPage(pageIndex + 1)}
                disabled={pageIndex >= project.pages.length - 1}
                aria-label="Next page"
                className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition hover:bg-paper-dim hover:text-ink disabled:opacity-30"
              >
                <ChevronRight className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {/* Bottom downloads, single page */}
          <div className="flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={doDownloadPage}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-full border border-line bg-card px-3.5 py-1.5 text-xs font-bold transition hover:bg-bone disabled:opacity-50 dark:hover:bg-white/5"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {exporting === 'page' ? busyLabel : 'Download page'}
            </button>
            {exportErr ? <p className="text-[11px] font-bold text-[#9F2F2D]">{exportErr}</p> : null}
          </div>
        </div>

        {/* sheet, on lg the panel has its own height (near the full window,
            never under 640px) instead of following the canvas, so a short
            canvas no longer leaves a cramped panel to scroll. A taller canvas
            (story size) stretches the panel to match it. */}
        <div className="relative min-w-0 lg:flex lg:flex-col">
          <div className="flex max-h-[560px] min-h-0 flex-col lg:h-[max(640px,calc(100dvh-8rem))] lg:max-h-none lg:grow">
          <div className="flex border-b border-line px-2">
            {STEPS.map((t, i) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setStep(t.id);
                  setAiOpen(false);
                }}
                className={`flex min-w-0 flex-1 items-center justify-center gap-1 border-b-2 px-1 py-2.5 text-xs font-bold transition ${
                  !aiOpen && step === t.id ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                <span className={`shrink-0 text-[11px] ${!aiOpen && step === t.id ? 'text-ink' : 'text-faint'}`}>
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span className="truncate">
                  {t.id === 'photo' ? (
                    <>
                      <span className="hidden min-[1500px]:inline">Photo & socials</span>
                      <span className="min-[1500px]:hidden">Photo</span>
                    </>
                  ) : (
                    t.label
                  )}
                </span>
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {aiOpen ? (
              <AiStudioPanel
                template={page}
                onApply={applyAi}
                onClose={() => setAiOpen(false)}
              />
            ) : null}
            {!aiOpen && step === 'background' ? <BackgroundStep page={page} patchBackground={patchBackground} /> : null}
            {!aiOpen && step === 'title' ? <TitleStep page={page} patchTitle={patchTitle} patchPage={patchPage} /> : null}
            {!aiOpen && step === 'photo' ? <PhotoSocialsStep page={page} patchPfp={patchPfp} patchPage={patchPage} /> : null}
            {!aiOpen && step === 'content' ? <ContentStep page={page} patchPage={patchPage} designH={340 * ratio} openId={selBlock} setOpenId={setSelBlock} /> : null}
            {!aiOpen && step === 'elements' ? (
              <ElementsPanel
                page={page}
                designH={340 * ratio}
                sel={freeSel}
                setSel={setFreeSel}
                edit={editPage}
                begin={beginGesture}
                live={liveEditPage}
                end={endGesture}
              />
            ) : null}
            {!aiOpen && step === 'pages' ? (
              <PagesStep
                project={project}
                pageIndex={pageIndex}
                onSelect={selectPage}
                onAdd={addPage}
                onDuplicate={duplicatePage}
                onDelete={deletePage}
                onMove={movePage}
                onSize={(s) => commit((p) => ({ ...p, sizeId: s }))}
              />
            ) : null}
          </div>
          <p className="border-t border-line px-4 py-2.5 text-[11px] leading-relaxed text-muted">
            {aiOpen ? AI_TIP : STEP_TIPS[step]}
          </p>
          </div>
        </div>
      </div>
    </div>
  );
}
