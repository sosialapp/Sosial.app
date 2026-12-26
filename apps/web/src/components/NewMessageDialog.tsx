'use client';

/**
 * "New message" (p251): start a DM by handle on a channel whose network
 * allows it (Bluesky, Mastodon, Telegram, VK, and X with the inbox switch).
 * Queued through request_start_conversation; the worker sends it and fills
 * direct_message_requests, which this dialog polls until sent or failed.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle, Send } from '@/components/icons';
import ChannelAvatar from '@/components/ChannelAvatar';
import { errorBox } from '@/components/community/parts';
import { channelAvatar } from '@/lib/channelAvatar';
import { NO_START_DM, RECIPIENT_HINT, START_DM_PROVIDERS, dmErrorText } from '@/lib/directMessages';
import { providerMeta } from '@/lib/providers';
import { createClient } from '@/lib/supabase/client';
import type { ConnectedChannel } from '@/lib/types';

const POLL_MS = 2500;
const POLL_LIMIT_MS = 90_000;

export default function NewMessageDialog({
  channels,
  onClose,
  onSent,
}: {
  channels: ConnectedChannel[];
  onClose: () => void;
  /** Called once the network accepted it, with the inbox thread when known. */
  onSent: (conversationId: string | null) => void | Promise<void>;
}) {
  const usable = useMemo(
    () => channels.filter((c) => START_DM_PROVIDERS.has(c.provider) && (c.status ?? 'connected') === 'connected'),
    [channels],
  );
  const refused = useMemo(() => {
    const seen = new Set<string>();
    return channels
      .filter((c) => !START_DM_PROVIDERS.has(c.provider) && NO_START_DM[c.provider])
      .filter((c) => (seen.has(c.provider) ? false : (seen.add(c.provider), true)));
  }, [channels]);
  const [channelId, setChannelId] = useState(usable[0]?.id ?? '');
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const channel = usable.find((c) => c.id === channelId) ?? null;

  const send = async () => {
    if (!channel || !to.trim() || !text.trim() || busy) return;
    setBusy(true);
    setErr(null);
    const sb = createClient();
    try {
      const { data, error } = await sb.rpc('request_start_conversation', {
        p_channel: channel.id,
        p_recipient: to.trim(),
        p_text: text.trim(),
      });
      if (error) throw new Error(dmErrorText(error.message));
      const id = String(data ?? '');
      const started = Date.now();
      while (alive.current && Date.now() - started < POLL_LIMIT_MS) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const { data: row } = await sb
          .from('direct_message_requests')
          .select('status,error,conversation_id')
          .eq('id', id)
          .maybeSingle();
        const r = row as { status: string; error: string | null; conversation_id: string | null } | null;
        if (r?.status === 'sent') {
          await onSent(r.conversation_id);
          return;
        }
        if (r?.status === 'failed') throw new Error(r.error ?? 'The network refused the message.');
      }
      if (alive.current) setErr('Still sending. It will show in the inbox once the network accepts it.');
    } catch (e) {
      if (alive.current) setErr(e instanceof Error ? e.message : 'Could not send the message.');
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-message-title"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}
    >
      <div className="w-full max-w-md rounded-2xl border border-line bg-card p-5 shadow-xl">
        <h2 id="new-message-title" className="text-base font-bold text-ink">New message</h2>
        {usable.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            None of your channels can start a new direct message. Bluesky, Mastodon, Telegram and VK can.
          </p>
        ) : (
          <>
            <p className="mt-1 text-xs text-muted">Start a direct message as one of your channels.</p>
            <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="From">
              {usable.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={c.id === channelId}
                  disabled={busy}
                  onClick={() => setChannelId(c.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                    c.id === channelId ? 'border-ink bg-ink text-paper' : 'border-line text-soft hover:border-ink'
                  }`}
                >
                  <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={18} badge={false} />
                  <span className="max-w-[140px] truncate">{c.display_name || c.handle || providerMeta(c.provider).label}</span>
                </button>
              ))}
            </div>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-bold">To</span>
              <input
                className="field w-full"
                value={to}
                disabled={busy}
                maxLength={200}
                autoComplete="off"
                placeholder={channel ? RECIPIENT_HINT[channel.provider] ?? '@handle' : '@handle'}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            {channel?.provider === 'telegram' ? (
              <p className="mt-1 text-[11px] text-muted">Telegram bots can only message people who started the bot. Usernames cannot be looked up.</p>
            ) : null}
            {channel?.provider === 'vk' ? (
              <p className="mt-1 text-[11px] text-muted">It only arrives if they allow messages from your community.</p>
            ) : null}
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-bold">Message</span>
              <textarea
                className="field min-h-[110px] w-full resize-y"
                value={text}
                disabled={busy}
                maxLength={2000}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          </>
        )}
        {refused.length ? (
          <ul className="mt-3 space-y-1 text-[11px] text-muted">
            {refused.map((c) => (
              <li key={c.provider}>{NO_START_DM[c.provider]}</li>
            ))}
          </ul>
        ) : null}
        {err ? <p className={`${errorBox} mt-3`}>{err}</p> : null}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            {usable.length ? 'Cancel' : 'Close'}
          </button>
          {usable.length ? (
            <button
              type="button"
              className="btn btn-bolt"
              disabled={busy || !channel || !to.trim() || !text.trim()}
              onClick={() => void send()}
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              {busy ? 'Sending' : 'Send'}
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}
