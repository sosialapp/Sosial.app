'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/**
 * Keeps every channel list on screen (composer pickers, Connect pill,
 * calendars) in step with the workspace's live channels.
 *
 * Channels are server-rendered, so a connect that finishes in an OAuth popup
 * or another tab, a disconnect on another page, or a teammate's change never
 * reached the page already open. This compares the live set with what the
 * page was rendered with and refreshes the server data (client state such as
 * a half-written post is kept) when it differs: on tab focus, every 20 s while
 * visible, and at once when another Sosial tab says it changed something.
 */
const CHANNEL = 'sosial-channels';

export function announceChannelsChanged() {
  try {
    const bc = new BroadcastChannel(CHANNEL);
    bc.postMessage('changed');
    bc.close();
  } catch {
    /* old browser: the focus check still catches it */
  }
}

export default function ChannelWatch({ workspaceId, signature }: { workspaceId: string; signature: string }) {
  const router = useRouter();
  const rendered = useRef(signature);
  rendered.current = signature;

  useEffect(() => {
    let alive = true;
    let busy = false;
    let lastCheck = 0;
    const check = async (force = false) => {
      if (busy || document.visibilityState !== 'visible') return;
      if (!force && Date.now() - lastCheck < 5_000) return;
      busy = true;
      lastCheck = Date.now();
      try {
        const { data, error } = await createClient()
          .from('connected_channels')
          .select('id')
          .eq('workspace_id', workspaceId)
          .eq('status', 'connected');
        if (!alive || error || !data) return;
        const live = data.map((r) => String(r.id)).sort().join(',');
        if (live !== rendered.current) {
          rendered.current = live; // one refresh per change
          router.refresh();
        }
      } catch {
        /* offline: try again on the next tick */
      } finally {
        busy = false;
      }
    };

    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    const timer = window.setInterval(() => void check(), 20_000);
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel(CHANNEL);
      bc.onmessage = () => void check(true);
    } catch {
      bc = null;
    }
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.clearInterval(timer);
      bc?.close();
    };
  }, [workspaceId, router]);

  return null;
}
