'use client';

/**
 * Community inbox — tab host for the unified Comments feed and the unified
 * Messages inbox (both p92). Data comes from the workspace tables; actions
 * queue through the scan-now / reply-comment / inbox-send edge functions.
 *
 * One refresh pipeline: either tab's refresh button runs a single unified
 * sweep and reloads both lists. Badge counts come from community_unseen()
 * and clear when a section is opened.
 */

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search, X } from '@/components/icons';
import CommentsFeed from '@/components/CommentsFeed';
import MessagesInbox, { type CrmStart } from '@/components/MessagesInbox';
import CommunitySections from '@/components/CommunitySections';
import { createClient } from '@/lib/supabase/client';
import { usePostgresChanges } from '@/lib/realtime';
import { requestScan } from '@/lib/scan';
import { SEARCH_MAX, searchTerm } from '@/lib/communitySearch';
import { isPublishableProvider } from '@/lib/providers';
import type { ConnectedChannel } from '@/lib/types';

type InboxTab = 'comments' | 'messages';

export default function CommunityInbox({
  channels,
  mine,
  workspaceId,
  plan,
  initialTab = 'comments',
  crm,
}: {
  channels: ConnectedChannel[];
  /** The channels this person has in Team: their comments and chats. */
  mine: ConnectedChannel[];
  workspaceId: string;
  plan: string;
  /** ?tab=messages lands straight on the DM inbox (section pills link here). */
  initialTab?: InboxTab;
  /** The CRM's Chats page: messages only, no way to the other sections. */
  crm?: CrmStart;
}) {
  const [tab, setTab] = useState<InboxTab>(initialTab);
  const [unseen, setUnseen] = useState<{ comments: number; messages: number }>({ comments: 0, messages: 0 });
  const [reloadKey, setReloadKey] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** The search box as typed, and the cleaned term the lists search for (a beat after typing stops). */
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const next = searchTerm(typed);
    if (!next) {
      setQuery('');
      return;
    }
    const t = window.setTimeout(() => setQuery(next), 300);
    return () => window.clearTimeout(t);
  }, [typed]);

  const fetchUnseen = useCallback(async () => {
    const sb = createClient();
    const { data, error } = await sb.rpc('community_unseen', { p_workspace: workspaceId });
    if (error) return;
    const j = (data ?? {}) as { comments?: number; messages?: number };
    setUnseen({ comments: Number(j.comments ?? 0), messages: Number(j.messages ?? 0) });
  }, [workspaceId]);

  const markSeen = useCallback(
    async (section: InboxTab) => {
      setUnseen((u) => ({ ...u, [section]: 0 }));
      const sb = createClient();
      await sb.rpc('community_mark_seen', { p_workspace: workspaceId, p_section: section });
      window.dispatchEvent(new CustomEvent('sosial:community-seen'));
    },
    [workspaceId],
  );

  useEffect(() => {
    void fetchUnseen();
    // Realtime moves the badges; this is the safety net, and a hidden tab skips it.
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void fetchUnseen();
    }, 45_000);
    const onFocus = () => void fetchUnseen();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchUnseen]);

  // Coming back to the tab, or opening it, asks the server for a sweep now
  // instead of waiting for the 5-minute cron; the rows it stores then arrive
  // over Realtime. The function's key is per-workspace-per-minute, so a burst
  // of focus events costs nothing.
  useEffect(() => {
    void requestScan(workspaceId);
    const onFocus = () => void requestScan(workspaceId);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [workspaceId]);

  // Badges move the moment a comment or a DM lands, rather than on the timer
  // below (which stays as the safety net).
  usePostgresChanges({
    table: 'comments',
    filter: `workspace_id=eq.${workspaceId}`,
    onChange: () => void fetchUnseen(),
  });

  usePostgresChanges({
    table: 'messages',
    onChange: () => void fetchUnseen(),
  });

  // Opening a section clears its badge.
  useEffect(() => {
    void markSeen(tab);
  }, [tab, markSeen]);

  /** Both tabs share this: one sweep, then both lists re-read. */
  const refreshAll = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb.functions.invoke('scan-now', {
        body: { workspace_id: workspaceId },
      });
      if (error) throw new Error(error.message);
      // Jobs claim within seconds; one beat, then read whatever landed.
      await new Promise((r) => setTimeout(r, 8000));
      setReloadKey((k) => k + 1);
      await fetchUnseen();
      // Slower platforms (several posts to read) land after that beat; Realtime
      // usually brings them, and one quiet re-read covers a socket that missed it.
      window.setTimeout(() => {
        setReloadKey((k) => k + 1);
        void fetchUnseen();
      }, 17_000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not start the refresh.');
    } finally {
      setScanning(false);
    }
  }, [scanning, workspaceId, fetchUnseen]);

  const search = (
    <label className={`flex h-10 items-center gap-2 rounded-full px-3.5 focus-within:ring-2 ${crm ? 'min-w-0 flex-1 bg-surface focus-within:ring-[var(--wa-green)]/40' : 'border border-line bg-card focus-within:ring-accent/40'}`} htmlFor="community-search" data-tour="community-search">
      <Search className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
      <input
        id="community-search"
        type="search"
        value={typed}
        maxLength={SEARCH_MAX}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setTyped('');
        }}
        placeholder={tab === 'comments' ? 'Search comments and names' : 'Search messages and names'}
        aria-label={tab === 'comments' ? 'Search comments' : 'Search messages'}
        className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {typed ? (
        <button type="button" onClick={() => setTyped('')} className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink" aria-label="Clear search">
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </label>
  );

  const refresh = (
        <button
          type="button"
          onClick={() => void refreshAll()}
          disabled={scanning}
          title="Refreshes comments and messages in one sweep"
          aria-label="Refresh comments and messages"
          className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full text-xs font-bold text-soft transition hover:bg-surface disabled:opacity-60 ${crm ? 'w-10 justify-center' : 'border border-line bg-card px-3 sm:px-4'}`}
        >
          <RefreshCw className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
          {crm ? null : <span className="hidden sm:inline">{scanning ? 'Refreshing…' : 'Refresh'}</span>}
        </button>
  );

  return (
    <div className="space-y-3">
      {crm ? null : (
        <>
          <div className="flex items-center gap-2">
            <CommunitySections value={tab} unseen={unseen} onPick={setTab} />
            {refresh}
          </div>
          {search}
        </>
      )}

      {err ? (
        <p className="rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          {err}
        </p>
      ) : null}

      {tab === 'comments' ? (
        <CommentsFeed channels={mine.filter((c) => isPublishableProvider(c.provider))} limited={mine.length < channels.length} workspaceId={workspaceId} reloadKey={reloadKey} query={query} />
      ) : (
        <MessagesInbox
          workspaceId={workspaceId}
          channels={mine}
          limited={mine.length < channels.length}
          paid={plan !== 'free'}
          reloadKey={reloadKey}
          query={query}
          crm={crm}
          tools={crm ? <>{search}{refresh}</> : undefined}
        />
      )}
    </div>
  );
}
