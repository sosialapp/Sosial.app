'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Layers, Play } from '@/components/icons';
import { ChannelAvatarStack } from '@/components/ChannelAvatar';
import SafeImg from '@/components/SafeImg';
import { imageThumb, THUMB_WIDTHS } from '@/lib/media';
import { POST_STATUS_META, providerMeta } from '@/lib/providers';
import type { RecentActivityItem } from '@/components/RecentActivityCarousel';
import type { PostStatus } from '@/lib/types';

const isPostStatus = (s: string): s is PostStatus => s in POST_STATUS_META;

/** The cover tile: first image (or video poster) cropped to one fixed shape,
 *  so every card in the row is the same size whatever was uploaded. Text-only
 *  posts get the caption set large on a tinted tile instead. */
function Cover({ item }: { item: RecentActivityItem }) {
  const first = item.media[0];
  const count = item.media.length;
  const meta = isPostStatus(item.status) ? POST_STATUS_META[item.status] : null;

  let visual: React.ReactNode = null;
  if (first) {
    const img =
      first.kind === 'video'
        ? first.thumb_url
        : first.signed_url
          ? imageThumb(first.signed_url, THUMB_WIDTHS.md)
          : first.thumb_url;
    visual = img ? (
      <SafeImg src={img} alt="" loading="lazy" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
    ) : first.kind === 'video' && first.signed_url ? (
      <video
        src={`${first.signed_url}#t=0.1`}
        muted
        playsInline
        preload="metadata"
        className="absolute inset-0 h-full w-full object-cover"
      />
    ) : null;
  }

  return (
    <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-surface">
      {visual ?? (
        <p className="absolute inset-0 line-clamp-5 px-4 pt-11 pb-0 font-display text-[15px] font-bold leading-snug tracking-tight text-ink [overflow-wrap:anywhere]">
          {item.text || 'No text, media only.'}
        </p>
      )}
      {meta ? <span className={`pill absolute left-2 top-2 shadow-sm ${meta.className}`}>{meta.label}</span> : null}
      {item.directLabel ? (
        <span className="pill absolute left-2 top-2 max-w-[calc(100%-1rem)] truncate bg-card text-soft shadow-sm">{item.directLabel}</span>
      ) : null}
      {count > 1 ? (
        <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-bold text-white">
          <Layers className="h-3 w-3" aria-hidden="true" />
          {count}
        </span>
      ) : null}
      {visual && first?.kind === 'video' ? (
        <span className="absolute inset-0 grid place-items-center">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-black/55 text-white">
            <Play className="h-4 w-4 translate-x-px fill-current" aria-hidden="true" />
          </span>
        </span>
      ) : null}
    </div>
  );
}

/**
 * Recent posts as a horizontal carousel of same-size cards (one and a bit on
 * a phone, two to three on desktop), snap-scrolling, with prev / next arrows.
 * Each card shows every channel the post went to. A click opens the preview.
 */
export default function RecentPostsCarousel({
  items,
  onOpen,
}: {
  items: RecentActivityItem[];
  onOpen?: (item: RecentActivityItem) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setEdges({
      start: el.scrollLeft <= 4,
      end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4,
    });
  }, []);

  useEffect(() => {
    measure();
    const el = trackRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, items.length]);

  const step = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    const card = el.querySelector<HTMLElement>('[data-slide]');
    const w = card ? card.offsetWidth + 12 : el.clientWidth * 0.8;
    el.scrollBy({ left: dir * w, behavior: 'smooth' });
  };

  if (items.length === 0) return null;

  const arrow = (dir: 1 | -1, disabled: boolean) => (
    <button
      type="button"
      onClick={() => step(dir)}
      disabled={disabled}
      aria-label={dir < 0 ? 'Previous posts' : 'Next posts'}
      className="grid h-8 w-8 place-items-center rounded-full border border-line bg-card text-soft transition hover:bg-surface disabled:pointer-events-none disabled:opacity-30"
    >
      {dir < 0 ? <ChevronLeft className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
    </button>
  );

  return (
    <div className="relative">
      {items.length > 1 && (
        <div className="absolute -top-[2.6rem] right-0 hidden items-center gap-1.5 sm:flex">
          {arrow(-1, edges.start)}
          {arrow(1, edges.end)}
        </div>
      )}
      <div
        ref={trackRef}
        onScroll={measure}
        className="no-scrollbar -mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-px-5 px-5 pb-1"
        aria-label="Recent posts"
      >
        {items.map((item) => {
          const channels =
            item.channels && item.channels.length > 0
              ? item.channels
              : [{ provider: item.provider, avatar: item.avatar, name: item.authorName, status: item.status }];
          const who =
            channels.length === 1
              ? channels[0]!.name
              : `${channels.length} channels`;
          const whoTitle = channels
            .map((c) => `${c.name} (${providerMeta(c.provider).label}) · ${c.status}`)
            .join('\n');
          const hasMedia = item.media.length > 0;
          return (
            <article
              key={item.id}
              data-slide
              onClick={() => onOpen?.(item)}
              title={onOpen ? 'Open preview' : undefined}
              className={`flex w-[78%] shrink-0 snap-start flex-col rounded-xl border border-line bg-card p-2 transition sm:w-[calc((100%-0.75rem)/2)] xl:w-[calc((100%-1.5rem)/3)] ${
                onOpen ? 'cursor-pointer hover:border-faint hover:shadow-sm' : ''
              }`}
            >
              <Cover item={item} />
              <div className="flex min-w-0 items-center gap-2 px-1 pt-2.5" title={whoTitle}>
                <ChannelAvatarStack accounts={channels} size={22} max={4} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-ink">{who}</span>
                <span className="shrink-0 text-[11px] font-bold text-faint" title={item.timeTitle}>
                  {item.timeLabel}
                </span>
              </div>
              {/* Always two lines tall, so cards line up with or without a caption. */}
              <p className="line-clamp-2 min-h-[2.5rem] px-1 pt-1 pb-0.5 text-[13px] leading-5 text-soft [overflow-wrap:anywhere]">
                {hasMedia ? item.text || <span className="text-faint">No caption</span> : <span className="text-faint">Text post</span>}
              </p>
            </article>
          );
        })}
      </div>
    </div>
  );
}
