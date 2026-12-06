'use client';

import { useEffect, useMemo, useState } from 'react';
import StudioCanvas from '@/components/studio/StudioCanvas';
import { buildDesign, type DesignInput } from '@/lib/studio/designApi';
import { POST_SIZES, type StudioProject } from '@/lib/studio/model';

/** `frame` overrides the canvas shape for headless renders only (the
 *  content bot posts 3:4); Studio sizes and saved designs are untouched. */
type Frame = '3:4';
type RenderInput = (DesignInput | { project: StudioProject }) & { frame?: Frame };

const FRAMES: Record<Frame, { width: number; ratio: number }> = {
  '3:4': { width: 1080, ratio: 4 / 3 },
};

declare global {
  interface Window {
    __SOSIAL_RENDER__?: RenderInput;
  }
}

function readInput(): RenderInput | null {
  if (typeof window === 'undefined') return null;
  if (window.__SOSIAL_RENDER__) return window.__SOSIAL_RENDER__;
  const d = new URLSearchParams(window.location.search).get('d');
  if (!d) return null;
  try {
    const bin = atob(d.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as RenderInput;
  } catch {
    return null;
  }
}

/** Wait for every <img> in the canvas, so the screenshot never has holes. */
async function imagesReady(root: HTMLElement) {
  await Promise.all(
    [...root.querySelectorAll('img')].map((img) =>
      img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }),
    ),
  );
}

export default function DesignRender() {
  const [input, setInput] = useState<RenderInput | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => setInput(readInput()), []);

  const project = useMemo(() => {
    if (!input) return null;
    if ('project' in input) return input.project;
    return buildDesign(input).project;
  }, [input]);

  const pageIndex = typeof window === 'undefined'
    ? 0
    : Math.max(0, Number(new URLSearchParams(window.location.search).get('page') ?? 0) || 0);
  const size = (input?.frame && FRAMES[input.frame]) || POST_SIZES.find((s) => s.id === project?.sizeId) || POST_SIZES[1];
  const page = project?.pages[Math.min(pageIndex, (project?.pages.length ?? 1) - 1)];

  // Full card: the image is the card alone, sized to it, with transparent
  // rounded corners (the screenshot omits the background), same as Studio.
  const full = !!page?.fullCard;
  useEffect(() => {
    if (!full) return;
    const prev = [document.documentElement.style.background, document.body.style.background];
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    return () => {
      document.documentElement.style.background = prev[0];
      document.body.style.background = prev[1];
    };
  }, [full]);

  useEffect(() => {
    if (!page) return;
    let live = true;
    const el = document.getElementById('design');
    void (async () => {
      await document.fonts.ready;
      if (el) await imagesReady(el);
      await new Promise((r) => setTimeout(r, 150)); // layout effects settle
      if (live) setReady(true);
    })();
    return () => { live = false; };
  }, [page]);

  if (!project || !page) {
    return <main id="design" data-state="empty" style={{ padding: 24 }}>No design.</main>;
  }
  return (
    <main
      id="design"
      data-state={ready ? 'ready' : 'loading'}
      data-pages={project.pages.length}
      style={{ width: size.width, height: full ? undefined : size.width * size.ratio, overflow: 'hidden' }}
    >
      <StudioCanvas page={page} ratio={size.ratio} width={size.width} frame={false} hug />
    </main>
  );
}
