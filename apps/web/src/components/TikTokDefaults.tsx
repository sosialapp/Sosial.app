'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import TikTokOptions, { EMPTY_TIKTOK_CHOICE, type TikTokChoice } from '@/components/TikTokOptions';

/**
 * Saved TikTok settings for one connected account, used for posts that are
 * made outside the composer (Telegram bot automation, the API, imports).
 * Those posts carry no audience, and the worker refused them ("TikTok
 * audience not chosen"). The user picks the audience and the rest once here;
 * the worker falls back to it only when a post has no choice of its own, so
 * anything composed in Create keeps exactly what was picked there.
 *
 * Stored on connected_channels.metadata.ttDefaults (owner/admin can write
 * the row under RLS; every other metadata writer merges, never replaces).
 */
export interface TikTokDefaults {
  privacy: string;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  brandOrganic: boolean;
  brandContent: boolean;
  savedAt?: string;
}

function toChoice(d: TikTokDefaults | undefined): TikTokChoice {
  if (!d) return EMPTY_TIKTOK_CHOICE;
  return {
    privacy: d.privacy ?? '',
    allowComment: d.allowComment === true,
    allowDuet: d.allowDuet === true,
    allowStitch: d.allowStitch === true,
    commercial: d.brandOrganic === true || d.brandContent === true,
    brandOrganic: d.brandOrganic === true,
    brandContent: d.brandContent === true,
  };
}

export default function TikTokDefaultsPanel({
  workspaceId,
  channel,
  canManage,
}: {
  workspaceId: string;
  channel: { id: string; display_name?: string | null; metadata?: Record<string, unknown> | null };
  canManage: boolean;
}) {
  const router = useRouter();
  const t = useMessages();
  const stored = (channel.metadata?.ttDefaults ?? undefined) as TikTokDefaults | undefined;
  const [choice, setChoice] = useState<TikTokChoice>(() => toChoice(stored));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async (clear = false) => {
    if (busy || !canManage) return;
    if (!clear && !choice.privacy) {
      setMsg({ ok: false, text: t('tsPickAudience') });
      return;
    }
    if (!clear && choice.commercial && !choice.brandOrganic && !choice.brandContent) {
      setMsg({ ok: false, text: t('tsPickBrand') });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const sb = createClient();
      // Merge into the latest metadata: avatar refresh, privacy-option sync
      // and the worker all write this column too.
      const { data: row, error: readErr } = await sb
        .from('connected_channels')
        .select('metadata')
        .eq('id', channel.id)
        .eq('workspace_id', workspaceId)
        .single();
      if (readErr) throw new Error(readErr.message);
      const md = { ...((row?.metadata ?? {}) as Record<string, unknown>) };
      if (clear) {
        delete md.ttDefaults;
      } else {
        const next: TikTokDefaults = {
          privacy: choice.privacy,
          allowComment: choice.allowComment,
          allowDuet: choice.allowDuet,
          allowStitch: choice.allowStitch,
          brandOrganic: choice.commercial && choice.brandOrganic,
          brandContent: choice.commercial && choice.brandContent,
          savedAt: new Date().toISOString(),
        };
        md.ttDefaults = next;
      }
      const { error } = await sb
        .from('connected_channels')
        .update({ metadata: md })
        .eq('id', channel.id)
        .eq('workspace_id', workspaceId);
      if (error) throw new Error(error.message);
      if (clear) setChoice(EMPTY_TIKTOK_CHOICE);
      setMsg({ ok: true, text: clear ? t('tsRemoved') : t('tsSaved') });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : t('tsFail') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-line bg-paper px-3 py-2.5">
      <div>
        <p className="text-xs font-bold">
          {channel.display_name ? fill(t('tsTitleFor'), { name: channel.display_name }) : t('tsTitle')}
        </p>
        <p className="text-[11px] text-muted">
          {t('tsSub')}
        </p>
      </div>
      <fieldset disabled={!canManage || busy} className="space-y-2">
        <TikTokOptions
          workspaceId={workspaceId}
          channels={[{ id: channel.id, metadata: channel.metadata ?? null }]}
          value={choice}
          onChange={setChoice}
          isPhoto={false}
          kinds={[]}
          noShop
        />
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!canManage || busy}
          className="btn btn-primary !px-3.5 !py-1.5 !text-xs"
        >
          {busy ? t('cSaving') : t('tsSave')}
        </button>
        {stored ? (
          <button
            type="button"
            onClick={() => void save(true)}
            disabled={!canManage || busy}
            className="btn btn-ghost !px-3 !py-1.5 !text-xs"
          >
            {t('tsRemove')}
          </button>
        ) : null}
        {!canManage ? <span className="text-[11px] text-muted">{t('tsManagers')}</span> : null}
      </div>
      {msg ? (
        <p className={`text-[11px] font-bold ${msg.ok ? 'text-muted' : 'text-[#9F2F2D] dark:text-[#f2a8a8]'}`}>{msg.text}</p>
      ) : stored?.privacy ? (
        <p className="text-[11px] font-bold text-muted">{t('tsInUse')}</p>
      ) : (
        <p className="text-[11px] font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">
          {t('tsNone')}
        </p>
      )}
    </div>
  );
}
