'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { announceChannelsChanged } from '@/components/ChannelWatch';
import { createClient } from '@/lib/supabase/client';
import { useMessages } from '@/lib/i18n/client';
import { CheckCircle2 } from '@/components/icons';

/**
 * Per-account switch for the channel-switch beta: park a connected account
 * (status inactive, tokens kept) or bring an inactive one back (active cap 3).
 * The RPC enforces the active slot count and membership; the UI just refreshes.
 */
export default function ChannelSwitch({
  channelId,
  active,
  label,
  disabled = false,
  disabledReason,
}: {
  channelId: string;
  /** Currently connected/active; clicking sends the opposite state. */
  active: boolean;
  label: string;
  /** Inactive accounts are disabled once every active slot is used. */
  disabled?: boolean;
  disabledReason?: string;
}) {
  const t = useMessages();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb.rpc('set_channel_active', {
        p_channel_id: channelId,
        p_active: !active,
      });
      if (error) {
        throw new Error(
          error.message.replace(/^CHANNEL_[A-Z_]+:\s*/, '') || t('wcSwitchFailed'),
        );
      }
      announceChannelsChanged();
      router.refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : t('wcSwitchFailed'));
    } finally {
      setBusy(false);
    }
  };

  const labelText = active ? t('wcSwitchOff') : t('wcSwitchOn');
  const stateLabel = active ? t('wcActive') : t('wcInactive');
  const aria = `${stateLabel} - ${label}`;
  return (
    <span className="flex shrink-0 items-center gap-2">
      {err ? (
        <span
          className="max-w-44 truncate text-[11px] text-[#9F2F2D] dark:text-[#f2a8a8]"
          title={err}
        >
          {err}
        </span>
      ) : null}
      <button
        type="button"
        role="checkbox"
        aria-checked={active}
        aria-label={`${labelText}: ${label}`}
        title={disabled ? disabledReason ?? t('wcCapReached') : aria}
        onClick={() => void toggle()}
        disabled={busy || disabled}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-1.5 py-1 transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-40`}
      >
        {busy ? (
          <span className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-current border-t-transparent text-muted" />
        ) : active ? (
          <CheckCircle2 className="h-[19px] w-[19px] text-[#C28B00] dark:text-accent" aria-hidden="true" />
        ) : (
          <span className="h-[19px] w-[19px] rounded-full border-2 border-muted/40" aria-hidden="true" />
        )}
        <span className="text-[11px] font-bold text-muted">{stateLabel}</span>
      </button>
    </span>
  );
}
