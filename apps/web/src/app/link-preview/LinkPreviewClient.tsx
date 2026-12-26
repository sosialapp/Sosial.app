'use client';

import { useEffect, useState } from 'react';
import LinkPageView from '@/components/LinkPageView';
import { cleanProfile, isBigHeader } from '@/lib/linkProfile';
import { resolveLook, type LinkBlock, type LinkPage } from '@/lib/linkPage';
import { fieldMediaIds } from '@/lib/linkForms';
import { bannerSlides } from '@/lib/linkBlocks';
import type { Sticker } from '@/lib/linkStickers';

type PreviewPage = Pick<LinkPage, 'handle' | 'title' | 'bio' | 'avatar_media_id' | 'theme' | 'appearance' | 'show_branding' | 'show_latest_posts' | 'layout' | 'profile'>;

/** What the app sends: the draft page, its blocks and the media it signed. */
interface Draft {
  page: PreviewPage;
  blocks: LinkBlock[];
  /** By media id: thumbnails, video files and full-size pictures. */
  media: { images: Record<string, string>; clips: Record<string, string>; full?: Record<string, string> };
}

interface NativeBridge {
  postMessage: (msg: string) => void;
}

declare global {
  interface Window {
    ReactNativeWebView?: NativeBridge;
    __sosialPreview?: (draft: Draft) => void;
  }
}

/** Block links point here, so a tap tells the app which block it was. */
const BLOCK_HREF = '#lp-block-';

const post = (msg: Record<string, unknown>) => window.ReactNativeWebView?.postMessage(JSON.stringify(msg));

/**
 * The app signs media by id; the live page (lib/linkPageServer
 * loadPublicPage) looks some of it up under role keys and full size. Build
 * the same map, so backgrounds, covers and photos match the live page.
 */
function liveImages({ page, blocks, media }: Draft): Record<string, string> {
  const { images, clips } = media;
  const full = media.full ?? {};
  const big = (id: string) => full[id] ?? images[id];
  const out: Record<string, string> = { ...images };
  const set = (key: string, url: string | undefined) => {
    if (url) out[key] = url;
  };
  const look = resolveLook(page.theme, page.appearance);
  if (look.bgVideoId) {
    set(`bg:${look.bgVideoId}`, clips[look.bgVideoId]);
    set(`poster:${look.bgVideoId}`, images[look.bgVideoId]);
  } else if (look.bgImageId) set(`bg:${look.bgImageId}`, big(look.bgImageId));
  const desk = look.bgDesktop?.kind === 'image' ? look.bgDesktop.media_id : null;
  if (desk) set(`bgd:${desk}`, big(desk));
  const prof = cleanProfile(page.profile);
  if (isBigHeader(prof.header)) {
    if (page.avatar_media_id) set(`avatar:${page.avatar_media_id}`, big(page.avatar_media_id));
  } else if (prof.cover) {
    const id = prof.cover.media_id;
    set(`cover:${id}`, prof.cover.kind === 'video' ? clips[id] : big(id));
    set(`poster:${id}`, images[id]);
  }
  for (const b of blocks) {
    if (b.kind === 'flip' || b.kind === 'banner' || b.kind === 'image' || b.kind === 'form') {
      if (b.media_id) set(b.media_id, big(b.media_id));
      if (b.media2_id) set(b.media2_id, big(b.media2_id));
    }
    for (const sl of bannerSlides(b)) set(sl.media_id, big(sl.media_id));
    if (b.kind === 'video' && b.media_id) {
      set(`clip:${b.media_id}`, clips[b.media_id]);
      set(`poster:${b.media_id}`, images[b.media_id]);
    }
    // A form question's picture (full size) or clip and its still frame.
    if (b.kind === 'form') {
      const q = fieldMediaIds(b.data?.fields);
      for (const id of q.images) set(id, big(id));
      for (const id of q.videos) {
        set(`clip:${id}`, clips[id]);
        set(`poster:${id}`, images[id]);
      }
    }
  }
  return out;
}

export default function LinkPreviewClient() {
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The sticker showing its resize / rotate handle (dragged like on web). */
  const [sticker, setSticker] = useState<number | null>(null);

  useEffect(() => {
    // Only the app's web view can feed this page (it injects the bridge);
    // a plain browser just gets an empty page. In development ?bridge
    // stands in for the app, logging what it would receive.
    if (process.env.NODE_ENV !== 'production' && !window.ReactNativeWebView && new URLSearchParams(location.search).has('bridge')) {
      window.ReactNativeWebView = { postMessage: (m) => console.info('[preview → app]', m) };
    }
    if (!window.ReactNativeWebView) return;
    // Lighter motion where the web view can't keep up (linkPage.css).
    document.documentElement.dataset.lpApp = '';
    window.__sosialPreview = (d) => setDraft(d);
    // A block tapped in the preview: the app opens that block's editor (any
    // block, as clicking one does in the web editor). A tap on the header
    // opens the profile settings; any other link opens outside the app.
    // Nothing navigates in here.
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest('.lp-sticker')) setSticker(null);
      else return;
      const a = el?.closest('a');
      const block = el?.closest<HTMLElement>('[data-lp-block]');
      if (block?.dataset.lpBlock) {
        if (a) {
          e.preventDefault();
          e.stopPropagation();
        }
        post({ type: 'block', id: block.dataset.lpBlock });
        return;
      }
      if (!a) {
        if (el?.closest('.lp-head')) post({ type: 'part', part: 'header' });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const href = a.getAttribute('href') ?? '';
      if (href.startsWith(BLOCK_HREF)) post({ type: 'block', id: href.slice(BLOCK_HREF.length) });
      else if (href && href !== '#') post({ type: 'open', url: a.href });
    };
    // Forms look exactly like the live page but never send from here.
    const onSubmit = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('submit', onSubmit, true);
    post({ type: 'ready' });
    return () => {
      delete window.__sosialPreview;
      delete document.documentElement.dataset.lpApp;
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('submit', onSubmit, true);
    };
  }, []);

  if (!draft) return <main data-state="empty" />;
  return (
    <LinkPageView
      page={draft.page}
      blocks={draft.blocks}
      images={liveImages(draft)}
      hrefFor={(b) => `${BLOCK_HREF}${b.id}`}
      wrapBlock={(b, node) => <div data-lp-block={b.id}>{node}</div>}
      // Stickers drag, resize and turn under a finger, as with the cursor on web.
      onStickerMove={(i: number, s: Sticker) => post({ type: 'sticker', i, s })}
      selectedSticker={sticker}
      onStickerSelect={setSticker}
    />
  );
}
