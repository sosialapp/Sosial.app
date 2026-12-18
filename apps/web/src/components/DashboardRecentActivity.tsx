'use client';

import { useState } from 'react';
import type { RecentActivityItem } from '@/components/RecentActivityCarousel';
import RecentPostsCarousel from '@/components/RecentPostsCarousel';
import PostPreviewDialog, { type PreviewPostData } from '@/components/PostPreviewDialog';

/** Dashboard recent posts: horizontal card carousel + single-click preview popup. */
export default function DashboardRecentActivity({ items }: { items: RecentActivityItem[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = items.find((it) => it.id === openId) ?? null;
  const preview: PreviewPostData | null = open
    ? {
        id: open.id,
        text: open.text,
        status: open.status,
        timeLabel: open.timeLabel,
        timeTitle: open.timeTitle,
        provider: open.provider,
        authorName: open.authorName,
        authorHandle: open.authorHandle,
        avatar: open.avatar,
        media: open.media,
      }
    : null;
  return (
    <>
      <RecentPostsCarousel
        items={items}
        onOpen={(it) => {
          // A direct post lives on the network: open it there.
          if (it.href) window.open(it.href, '_blank', 'noopener,noreferrer');
          else if (!it.directLabel) setOpenId(it.id);
        }}
      />
      <PostPreviewDialog post={preview} onClose={() => setOpenId(null)} />
    </>
  );
}
