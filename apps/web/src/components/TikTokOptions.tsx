'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { invokeStock } from '@/lib/cloudSources';
import { TT_PRIVACY_LABELS } from '@/lib/providers';
import { useMessages, useT } from '@/lib/i18n/client';
import { tiktokShopMessages } from '@/lib/i18n/tiktokShop';
import { linkTitleProblem, shopMediaProblem, type ShopPick } from '@/lib/tiktokShop';
import TikTokShopPicker from './TikTokShopPicker';

/**
 * TikTok's Content Sharing Guidelines require the publish surface to show, at
 * render time, who is posting, which privacy levels TikTok allows, whether the
 * creator's account still allows comments/duets/stitches, and the commercial
 * content disclosure. Nothing here is defaulted: privacy starts empty and the
 * three interaction boxes start unchecked, exactly as the guidelines ask.
 *
 * Creator info is fetched live through the `tiktok-creator-info` edge function
 * (the browser cannot read the Vault token). Failures degrade to the levels
 * stored at connect time and say so, instead of blocking the composer.
 */

export interface TikTokCreator {
  channelId: string;
  nickname: string;
  avatarUrl: string;
  privacyOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxDurationSec: number;
  /** False when TikTok says the creator cannot post right now. */
  canPost: boolean;
  error?: string;
}

export interface TikTokChoice {
  /** '' until the user picks one; TikTok has no default audience for us. */
  privacy: string;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  /** Off by default: "this content promotes a brand". */
  commercial: boolean;
  brandOrganic: boolean;
  brandContent: boolean;
  /** Product behind the post's yellow shop link. */
  shop?: ShopPick | null;
}

export const EMPTY_TIKTOK_CHOICE: TikTokChoice = {
  privacy: '',
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercial: false,
  brandOrganic: false,
  brandContent: false,
};

const MUSIC_URL = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en';
const BC_URL = 'https://www.tiktok.com/legal/page/global/bc-policy/en';

interface ChannelLite {
  id: string;
  metadata?: Record<string, unknown> | null;
}

export default function TikTokOptions({
  workspaceId,
  channels,
  value,
  onChange,
  isPhoto,
  kinds,
  videoUrl,
  onBlock,
  format,
  noShop,
}: {
  workspaceId: string;
  channels: ChannelLite[];
  value: TikTokChoice;
  onChange: (next: TikTokChoice) => void;
  /** Photo carousel: TikTok only offers comment control for photos. */
  isPhoto: boolean;
  /** Every attached file's kind, for the shop link's photo rules. */
  kinds: string[];
  /** The attached video, measured against the account's max duration. */
  videoUrl?: string;
  /** Why TikTok would refuse this post right now (null = nothing blocks). */
  onBlock?: (reason: string | null) => void;
  /** The composer's Video / Photo control, shown in the TikTok header row. */
  format?: ReactNode;
  /** Saved account settings: a product belongs to one post, not to all. */
  noShop?: boolean;
}) {
  const t = useMessages();
  const ts = useT(tiktokShopMessages);
  const [creators, setCreators] = useState<TikTokCreator[]>([]);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** TikTok's own yes or no to shop links on this account's photos. */
  const [shopPhotos, setShopPhotos] = useState<boolean | null>(null);
  const ids = channels.map((c) => c.id).join(',');

  useEffect(() => {
    const list = ids ? ids.split(',') : [];
    if (!list.length) {
      setCreators([]);
      return;
    }
    let alive = true;
    setLoading(true);
    setNote(null);
    void (async () => {
      try {
        const j = await invokeStock('tiktok-creator-info', {
          workspace_id: workspaceId,
          channel_ids: list,
        });
        const rows = Array.isArray(j?.creators) ? (j.creators as any[]) : [];
        const mapped: TikTokCreator[] = rows.map((r) => ({
          channelId: String(r.channel_id ?? ''),
          nickname: String(r.nickname ?? ''),
          avatarUrl: String(r.avatar_url ?? ''),
          privacyOptions: Array.isArray(r.privacy_level_options) ? r.privacy_level_options.map(String) : [],
          commentDisabled: r.comment_disabled === true,
          duetDisabled: r.duet_disabled === true,
          stitchDisabled: r.stitch_disabled === true,
          maxDurationSec: Number(r.max_video_post_duration_sec ?? 0) || 0,
          canPost: r.can_post !== false,
          error: typeof r.error === 'string' ? r.error : undefined,
        }));
        if (!alive) return;
        setCreators(mapped);
        if (mapped.some((c) => c.error)) {
          setNote(mapped.find((c) => c.error)?.error ?? null);
        }
      } catch (e) {
        if (!alive) return;
        setCreators([]);
        setNote(e instanceof Error ? e.message : t('ttInfoErr'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, workspaceId]);

  /** Levels every selected account accepts; falls back to what connect saved. */
  const options = useMemo(() => {
    const live = creators.filter((c) => c.privacyOptions.length > 0).map((c) => c.privacyOptions);
    if (live.length) {
      const shared = live.reduce((a, b) => a.filter((o) => b.includes(o)));
      if (shared.length) return shared;
      return live[0];
    }
    const stored = channels
      .map((c) => (c.metadata as { ttPrivacyOptions?: unknown } | null)?.ttPrivacyOptions)
      .filter((o): o is string[] => Array.isArray(o) && o.length > 0);
    return stored.length ? stored.reduce((a, b) => a.filter((o) => b.includes(o))) : [];
  }, [creators, channels]);

  /** A level the account no longer accepts must not survive a channel change. */
  useEffect(() => {
    if (!value.privacy || !options.length) return;
    if (!options.includes(value.privacy)) onChange({ ...value, privacy: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.join(','), value.privacy]);

  // TikTok Business photo posts go out with auto_add_music (worker), so the
  // "no music" note only fits the original TikTok connection.
  const allBusiness =
    channels.length > 0 &&
    channels.every((c) => (c.metadata as { tiktokBusiness?: unknown } | null)?.tiktokBusiness === true);
  const commentOff = creators.some((c) => c.commentDisabled);
  const duetOff = creators.some((c) => c.duetDisabled);
  const stitchOff = creators.some((c) => c.stitchDisabled);
  const maxMin = useMemo(() => {
    const secs = creators.map((c) => c.maxDurationSec).filter((s) => s > 0);
    return secs.length ? Math.min(...secs) / 60 : 0;
  }, [creators]);

  /** Length of the attached video, read from its metadata (0 = unknown). */
  const [videoSec, setVideoSec] = useState(0);
  useEffect(() => {
    setVideoSec(0);
    if (!videoUrl || isPhoto) return;
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => setVideoSec(Number.isFinite(v.duration) ? v.duration : 0);
    v.src = videoUrl;
    return () => {
      v.onloadedmetadata = null;
      v.removeAttribute('src');
    };
  }, [videoUrl, isPhoto]);

  const shopMedia = value.shop ? shopMediaProblem(kinds, shopPhotos) : null;
  const cannotPost = creators.find((c) => !c.canPost);
  const tooLong = maxMin > 0 && videoSec > maxMin * 60 + 0.5;
  const block = cannotPost
    ? cannotPost.error || t('ttCannotPost')
    : tooLong
      ? t('ttTooLong')
          .replace('{n}', String(Math.ceil(videoSec / 60)))
          .replace('{m}', String(Math.round(maxMin)))
      : value.shop
        ? shopMedia
          ? ts(shopMedia)
          : linkTitleProblem(value.shop.linkTitle)
            ? ts('fixLink')
            : null
        : null;
  useEffect(() => {
    onBlock?.(block);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block]);
  useEffect(() => () => onBlock?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<TikTokChoice>) => onChange({ ...value, ...patch });

  const who = (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
      {loading ? <span className="text-faint">{t('ttInfoLoading')}</span> : null}
      {creators.map((c) => (
        <span key={c.channelId} className="flex min-w-0 items-center gap-1.5">
          {c.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.avatarUrl} alt="" className="h-5 w-5 shrink-0 rounded-full object-cover" referrerPolicy="no-referrer" />
          ) : (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink text-[8px] font-extrabold text-paper">
              TT
            </span>
          )}
          <span className="truncate font-semibold text-ink">{c.nickname || t('ttNoName')}</span>
        </span>
      ))}
      {!loading && !creators.length ? <span className="text-faint">{t('ttNoName')}</span> : null}
    </span>
  );

  return (
    <div className="grid gap-3" data-tour="composer-tiktok">
      {/* 1a - who is posting, beside the format when the composer passes one in */}
      <OptRow label={format ? 'TikTok' : t('ttPostAs')}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {format}
          <span className="flex min-w-0 items-center gap-1.5">
            {format ? <span className="text-xs text-faint">{t('ttPostAs')}</span> : null}
            {who}
          </span>
        </div>
      </OptRow>

      {/* 2b - privacy, no default */}
      <OptRow label={t('ttAudienceRow')} htmlFor="tt-privacy">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {value.shop ? (
            <p className="flex min-h-8 items-center text-xs text-soft">{ts('alwaysPublic')}</p>
          ) : (
            <select
              id="tt-privacy"
              value={value.privacy}
              onChange={(e) => set({ privacy: e.target.value })}
              className="field !h-9 w-full max-w-[17rem] !py-0 !text-sm"
              required
              aria-required="true"
            >
              <option value="">{t('ttPickAudience')}</option>
              {options.map((o) => (
                <option
                  key={o}
                  value={o}
                  disabled={o === 'SELF_ONLY' && value.brandContent}
                  title={o === 'SELF_ONLY' && value.brandContent ? t('ttPrivateNoBrand') : undefined}
                >
                  {TT_PRIVACY_LABELS[o] ?? o}
                </option>
              ))}
            </select>
          )}
          {value.brandContent && !value.shop ? <span className="text-[11px] text-faint">{t('ttPrivateNoBrand')}</span> : null}
        </div>
      </OptRow>

      {/* 2c - interactions, off by default, greyed when the account says no */}
      {value.shop ? null : (
        <OptRow label={t('ttInteractions')} group>
          <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2">
            <OptSwitch
              label={t('ttAllowComment')}
              on={value.allowComment && !commentOff}
              disabled={commentOff}
              onToggle={() => set({ allowComment: !value.allowComment })}
            />
            {isPhoto ? null : (
              <>
                <OptSwitch
                  label={t('ttAllowDuet')}
                  on={value.allowDuet && !duetOff}
                  disabled={duetOff}
                  onToggle={() => set({ allowDuet: !value.allowDuet })}
                />
                <OptSwitch
                  label={t('ttAllowStitch')}
                  on={value.allowStitch && !stitchOff}
                  disabled={stitchOff}
                  onToggle={() => set({ allowStitch: !value.allowStitch })}
                />
              </>
            )}
            {isPhoto ? <span className="text-[11px] text-faint">{t('ttPhotoComment')}</span> : null}
          </div>
        </OptRow>
      )}

      {/* The product link belongs to one creator, so only with one account picked. */}
      {noShop ? null : (
        <TikTokShopPicker
          channelId={channels.length === 1 ? channels[0].id : null}
          value={value.shop ?? null}
          onChange={(shop) => set({ shop })}
          onPhotos={setShopPhotos}
        />
      )}

      {/* 3 - commercial content disclosure, off by default */}
      {value.shop ? null : (
        <OptRow label={t('ttBrandRow')} group>
          <div className="grid min-w-0 gap-2">
            <OptSwitch
              label={t('ttCommercial')}
              on={value.commercial}
              onToggle={() =>
                set({
                  commercial: !value.commercial,
                  ...(value.commercial ? { brandOrganic: false, brandContent: false } : {}),
                })
              }
            />
            {value.commercial ? (
              <div className="grid gap-2 border-l-2 border-line-soft pl-3">
                <p
                  className={
                    value.brandOrganic || value.brandContent
                      ? 'text-[11px] text-faint'
                      : 'text-[11px] font-semibold text-amber-700 dark:text-amber-300'
                  }
                >
                  {t('ttCommercialNote')}
                </p>
                <OptSwitch label={t('ttYourBrand')} on={value.brandOrganic} onToggle={() => set({ brandOrganic: !value.brandOrganic })} />
                {/* Branded content can't be private: while "Only me" is the audience it's off and says why. */}
                <OptSwitch
                  label={t('ttBrandedContent')}
                  on={value.brandContent}
                  disabled={value.privacy === 'SELF_ONLY' && !value.brandContent}
                  title={value.privacy === 'SELF_ONLY' ? t('ttBrandNeedsPublic') : undefined}
                  onToggle={() => set({ brandContent: !value.brandContent })}
                />
                {value.privacy === 'SELF_ONLY' && !value.brandContent ? (
                  <p className="text-[11px] text-faint">{t('ttBrandNeedsPublic')}</p>
                ) : null}
                {value.brandContent || value.brandOrganic ? (
                  <p className="text-[11px] font-semibold text-ink">{value.brandContent ? t('ttLabelPaid') : t('ttLabelPromo')}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        </OptRow>
      )}

      {block ? <p className="text-xs font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]">{block}</p> : null}
      {note && note !== block ? <p className="text-[11px] text-amber-700 dark:text-amber-300">{note}</p> : null}

      {/* 4 + 5 - the fine print, one quiet paragraph: sound, declaration, processing. */}
      <p className="text-[11px] leading-relaxed text-faint">
        <span data-testid="tt-sound-note">
          <span aria-hidden="true">♪ </span>
          {isPhoto && value.shop ? ts('photoSound') : isPhoto ? t(allBusiness ? 'ttSoundPhotoBusiness' : 'ttSoundPhoto') : t('ttSoundVideo')}
        </span>{' '}
        {maxMin > 0 && !isPhoto ? <>{t('ttMaxDuration').replace('{n}', String(Math.round(maxMin)))} </> : null}
        {t('ttDeclare')}{' '}
        {value.brandContent && !value.shop ? (
          <>
            <a href={BC_URL} target="_blank" rel="noreferrer" className="font-semibold text-soft underline underline-offset-2 hover:text-ink">
              {t('ttBCPolicy')}
            </a>{' '}
            {t('ttAnd')}{' '}
          </>
        ) : null}
        <a href={MUSIC_URL} target="_blank" rel="noreferrer" className="font-semibold text-soft underline underline-offset-2 hover:text-ink">
          {t('ttMusicUsage')}
        </a>
        . {t('ttProcessing')}
      </p>
    </div>
  );
}

/** Label column + control, the one row shape every post setting uses. */
export function OptRow({
  label,
  htmlFor,
  group,
  children,
}: {
  label: string;
  htmlFor?: string;
  /** A row of several controls: the label names the group. */
  group?: boolean;
  children: ReactNode;
}) {
  const cls = 'pt-2 text-xs font-medium text-muted sm:pt-[7px]';
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-x-3" role={group ? 'group' : undefined} aria-label={group ? label : undefined}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className={cls}>
          {label}
        </label>
      ) : (
        <span className={cls}>{label}</span>
      )}
      <div className="min-w-0 py-0.5">{children}</div>
    </div>
  );
}

function OptSwitch({
  label,
  on,
  disabled,
  title,
  onToggle,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  title?: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      title={title}
      onClick={onToggle}
      className="group flex min-h-8 items-center gap-2 text-left text-xs font-medium text-soft transition hover:text-ink disabled:cursor-not-allowed disabled:text-faint"
    >
      <span
        aria-hidden="true"
        className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-line'} group-disabled:opacity-50`}
      >
        <span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-all ${on ? 'left-[14px]' : 'left-[2px]'}`} />
      </span>
      <span>{label}</span>
    </button>
  );
}
