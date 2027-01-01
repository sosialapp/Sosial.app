'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import ChannelAvatar from '@/components/ChannelAvatar';
import SafeImg from '@/components/SafeImg';
import PublishMonitor from '@/components/PublishMonitor';
import { channelAvatar } from '@/lib/channelAvatar';
import PostBox, { type MediaItem, type PostAuthor, type Segment } from '@/components/PostBox';
import AiCard from '@/components/AiCard';
import { ChannelTextTabs } from '@/components/ChannelTexts';
import SendIcon from '@/components/SendIcon';
import dynamic from 'next/dynamic';
import MediaSourcesDialog from '@/components/MediaSourcesDialog';
import PinBoardPicker from '@/components/PinBoardPicker';
import { missingPhotoLogin, photoLoginUrl } from '@/lib/ttPhotoLogin';
import { isTikTokProvider, tiktokChoiceProblem, tiktokTargetOptions } from '@/lib/ttChoice';
import TikTokOptions, { EMPTY_TIKTOK_CHOICE, OptRow, type TikTokChoice } from '@/components/TikTokOptions';
import type { VideoEdit } from '@/lib/videoEdit';
import CoverOptions from '@/components/CoverOptions';
import YoutubeOptions from '@/components/YoutubeOptions';
import { EMPTY_YOUTUBE_CHOICE, youtubeTargetOptions, type YoutubeChoice } from '@/lib/youtubePost';
import { coverTargetOptions, PICTURE_PLATFORMS, type WebCovers } from '@/lib/webCovers';
import { GitBranch, PencilLine, Plus, WandSparkles } from '@/components/icons';
import DateTimePicker from '@/components/DateTimePicker';
import SegmentedPills from '@/components/ui/segmented-pills';
import TagPeople from '@/components/TagPeople';

/** The blog article editor (TipTap + ProseMirror + the recharts chart node,
 *  roughly 250 KB gzipped) only renders for blog channels, so it loads on
 *  first use instead of with every composer, /post tab and /composer visit. */
const VideoEditor = dynamic(() => import('@/components/VideoEditor'), { ssr: false });
const ArticleEditor = dynamic(() => import('@/components/ArticleEditor'), {
  loading: () => <div className="h-[260px] animate-pulse rounded-2xl border border-line bg-paper-dim" aria-hidden="true" />,
});
import StudioCanvas from '@/components/studio/StudioCanvas';
import { STUDIO_FONT_CSS_URL } from '@/lib/studio/exportPng';
import { exportCanvasPng } from '@/lib/studio/exportPng';
import { POST_SIZES, type StudioProject } from '@/lib/studio/model';
import { providerMeta, postTypeOptions, formatList, isPublishableProvider } from '@/lib/providers';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { checkCompatibility, CAPABILITIES } from '@/lib/compat';
import { createChain, createPost, deletePost, mediaBlock, signAssetUrls, type ComposeMode, type MediaInput } from '@/lib/posts';
import { captionsFor, hasOwnText, textFor, writeText, type ChannelTexts } from '@/lib/channelTexts';
import { articleIsEmpty, articleOptions, articlePlainText, isArticleProvider } from '@/lib/article';
import { uploadArticleImage, uploadMedia } from '@/lib/mediaUpload';
import type { TipTapDoc } from '@/lib/blogConvert';
import { validateUpload, targetWarnings } from '@/lib/mediaLimits';
import { minQueueTime, queueTooSoon } from '@/lib/queue';
import { createClient } from '@/lib/supabase/client';
import type { ConnectedChannel, MediaAssetRow, WorkspaceInfo } from '@/lib/types';
import { useMessages, useT } from '@/lib/i18n/client';
import { isOneTap } from '@/lib/substack';
import { videoEditorMessages } from '@/lib/i18n/videoEditor';
import { channelTextMessages } from '@/lib/i18n/channelTexts';
import XCreditNote from '@/components/XCreditNote';
import { fill } from '@/lib/i18n/locales';

/** Native reply-chains exist on these four channels only, same as the app. */
const THREAD_PROVIDERS = ['x', 'threads', 'mastodon', 'bluesky'];

function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Branch mark, same glyph family as the mobile app's thread icon. */
function BranchIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return <GitBranch className={className} aria-hidden="true" />;
}

type RailTab = 'template' | 'preview' | 'ai';

function RailDesignTile({
  project,
  pageIndex,
  busyKey,
  onUse,
}: {
  project: StudioProject;
  pageIndex: number;
  busyKey: string | null;
  onUse: (project: StudioProject, pageIndex: number, node: HTMLElement | null) => void;
}) {
  const t = useMessages();
  const nodeRef = useRef<HTMLDivElement>(null);
  const page = project.pages[pageIndex] ?? project.pages[0];
  const busy = busyKey === `${project.id}:${pageIndex}`;
  if (!page) return null;
  const ratio = POST_SIZES.find((s) => s.id === project.sizeId)?.ratio ?? 1.25;
  return (
    <article className="w-[148px] shrink-0 snap-start overflow-hidden rounded-2xl border border-line bg-paper">
      {/* The design names its fonts by family (see CreateHub); React dedupes the sheet. */}
      <link rel="stylesheet" href={STUDIO_FONT_CSS_URL} precedence="default" />
      <button
        type="button"
        onClick={() => onUse(project, pageIndex, nodeRef.current)}
        disabled={busy}
        className="relative block w-full text-left"
        aria-label={fill(t('railUseIn'), { name: project.name })}
      >
        <div ref={nodeRef}>
          <StudioCanvas page={page} ratio={ratio} width={148} frame={false} hug />
        </div>
        {busy ? (
          <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-xs font-bold text-white">
            {t('hubRendering')}
          </span>
        ) : (
          <span className="absolute inset-x-0 bottom-0 flex items-center justify-center bg-gradient-to-t from-black/55 to-transparent px-2 pt-6 pb-2 text-xs font-extrabold text-white opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100">
            {t('railUseDesign')}
          </span>
        )}
      </button>
      <p className="truncate px-2.5 pt-1.5 text-xs font-bold">{project.name}</p>
      <p className="truncate px-2.5 pb-2 text-[11px] text-muted">
        {fill(t('railPages'), { n: project.pages.length })}
      </p>
    </article>
  );
}

import PostPreview from '@/components/studio/PostPreview';
import type { PhotoTagging } from '@/components/studio/TaggablePhoto';
import { MAX_TAGS } from '@/lib/mentions';

/** Both TikTok connections (Login Kit and TikTok Business) take TikTok post settings. */

/**
 * Right-rail switch: Template (text captions or canvas designs into the
 * composer) · Preview (this draft as each picked channel shows it) · AI
 * (the writer, as before).
 */
function RailPanel({
  tab,
  onTab,
  tplKind,
  onTplKind,
  captions,
  designs,
  onUseCaption,
  onUseDesign,
  designBusy,
  channels,
  picked,
  segs,
  textOf,
  tagging,
  covers,
  ai,
}: {
  tab: RailTab;
  onTab: (t: RailTab) => void;
  tplKind: 'text' | 'design';
  onTplKind: (k: 'text' | 'design') => void;
  captions: { id: string; name: string; title: string; body: string }[];
  designs: StudioProject[];
  onUseCaption: (t: { title: string; body: string }) => void;
  onUseDesign: (project: StudioProject, pageIndex: number, node: HTMLElement | null) => void;
  designBusy: string | null;
  channels: ConnectedChannel[];
  picked: string[];
  segs: Segment[];
  /** What a channel posts: its own text or the shared one. */
  textOf: (channelId: string) => string;
  /** Instagram tap-to-tag on the preview photo. */
  tagging?: PhotoTagging;
  /** The covers that go out with the post, for the TikTok preview. */
  covers: WebCovers;
  ai: React.ReactNode;
}) {
  const t = useMessages();
  const media = segs[0]?.media ?? [];
  const shown = channels.filter((c) => picked.includes(c.id));
  return (
    <div className="card space-y-3 p-4 sm:p-5">
      <SegmentedPills
        tour="composer-ai"
        ariaLabel={t('railPanel')}
        value={tab}
        onChange={onTab}
        buttonClassName="flex-1"
        options={(['template', 'preview', 'ai'] as const).map((tb) => ({
          value: tb,
          label:
            tb === 'ai' ? (
              <span className="inline-flex items-center gap-1.5">
                <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
                AI
              </span>
            ) : tb === 'template' ? t('railTemplate') : t('railPreview'),
        }))}
      />

      {tab === 'ai' ? ai : null}

      {tab === 'template' ? (
        <div className="space-y-3">
          <SegmentedPills
            ariaLabel={t('railTemplate')}
            value={tplKind}
            onChange={onTplKind}
            buttonClassName="flex-1"
            options={(['text', 'design'] as const).map((k) => ({
              value: k,
              label: k === 'text' ? t('railTplText') : t('railTplDesign'),
            }))}
          />
          {tplKind === 'text' ? (
            captions.length === 0 ? (
              <p className="text-sm text-muted">{t('railNoCaptions')}</p>
            ) : (
              <div className="max-h-[480px] space-y-2 overflow-y-auto">
                {captions.map((cpt) => (
                  <div key={cpt.id} className="rounded-2xl border border-line bg-paper p-3">
                    <p className="truncate text-sm font-bold">{cpt.name}</p>
                    {cpt.body ? <p className="mt-0.5 line-clamp-2 text-xs text-soft">{cpt.body}</p> : null}
                    <button
                      type="button"
                      onClick={() => onUseCaption(cpt)}
                      className="btn btn-ghost mt-2 w-full !py-1.5 !text-xs"
                    >
                      {t('cWriteCaption')}
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : designs.length === 0 ? (
            <p className="text-sm text-muted">{t('railNoDesigns')}</p>
          ) : (
            <div className="max-h-[480px] space-y-5 overflow-y-auto pb-1">
              <div>
                <p className="eyebrow mb-2">{t('hubYourTemplates')}</p>
                <div className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2">
                  {designs.map((d) => (
                    <RailDesignTile key={d.id} project={d} pageIndex={0} busyKey={designBusy} onUse={onUseDesign} />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {tab === 'preview' ? (
        <div className="space-y-3">
          {shown.length === 0 ? (
            <p className="text-sm text-muted">{t('railPickChannel')}</p>
          ) : media.length === 0 && shown.every((c) => !textOf(c.id).trim()) ? (
            <p className="text-sm text-muted">{t('railWriteSomething')}</p>
          ) : (
            <div className="max-h-[520px] space-y-4 overflow-y-auto pb-1">
              {shown.map((c) => {
                const photos = media.filter((m) => m.kind === 'image');
                const img = (isTikTokProvider(c.provider) ? photos[covers.tiktokIndex ?? 0] : undefined) ?? photos[0];
                const vid = !img ? media.find((m) => m.kind === 'video') : undefined;
                const handle = c.handle
                  ? `@${String(c.handle).replace(/^@/, '')}`
                  : `@${(c.display_name ?? providerMeta(c.provider).label).replace(/^@/, '')}`;
                return (
                  <div key={c.id}>
                    <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-muted">
                      <BrandIcon provider={c.provider as BrandProvider} className="h-4 w-4 shrink-0" />
                      {handle}
                    </p>
                    <PostPreview
                      provider={c.provider}
                      handle={
                        c.handle
                          ? `@${String(c.handle).replace(/^@/, '')}`
                          : `@${(c.display_name ?? providerMeta(c.provider).label).replace(/^@/, '')}`
                      }
                      avatarUrl={channelAvatar(c.metadata) ?? undefined}
                      body={textOf(c.id).trim()}
                      imageUrl={img?.url}
                      videoUrl={vid?.url}
                      verified={(c.metadata as { verified?: boolean } | null)?.verified}
                      tagging={c.provider === 'instagram' && img ? tagging : undefined}
                      cover={isTikTokProvider(c.provider) ? { atMs: covers.tiktokAtMs, imageUrl: c.provider === 'tiktok_business' ? covers.tiktok?.url : undefined } : undefined}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function toMediaItems(files: File[]): MediaItem[] {
  return files.map((file) => ({
    file,
    kind: (file.type.startsWith('video') ? 'video' : 'image') as 'image' | 'video',
    url: URL.createObjectURL(file),
  }));
}

/** Save payload: fresh files upload, stored assets keep their media row. */
function toMediaInputs(items: MediaItem[]): MediaInput[] {
  const out: MediaInput[] = [];
  for (const m of items) {
    if (m.file) out.push({ file: m.file, kind: m.kind });
    else if (m.assetId) out.push({ mediaId: m.assetId, kind: m.kind });
  }
  return out;
}

/**
 * Create hub post tab: composer card (channel pills, inbox media with drag
 * reorder, thread link, dashboard-style mode row) + AI studio card bound to
 * the same channels and thread state.
 */
export default function CreatePost({
  channels,
  workspaceId,
  userId,
  role,
  initialTitle = '',
  initialBody = '',
  initialFiles = [],
  initialThread = false,
  initialParts,
  initialChannelIds,
  initialWhenIso = null,
  initialScheduled = false,
  initialThreadsTopic = '',
  initialTags,
  initialTagSpots,
  initialMediaParts,
  initialFormats,
  initialTexts,
  initialCovers,
  initialYoutube,
  editingIds,
  onEdited,
  libraryCaptions = [],
  libraryDesigns = [],
}: {
  channels: ConnectedChannel[];
  workspaceId: string;
  userId: string;
  role: WorkspaceInfo['role'];
  initialTitle?: string;
  initialBody?: string;
  initialFiles?: File[];
  /** Idea prefill: open straight in thread mode. */
  initialThread?: boolean;
  /** Idea prefill: one body per thread part (part 1 may carry initialFiles). */
  initialParts?: string[];
  /** Draft edit: pre-select these channels (filtered to connected ones). */
  initialChannelIds?: string[];
  /** Draft edit: pre-fill the schedule time. */
  initialWhenIso?: string | null;
  /** Calendar slot: open in Schedule mode at initialWhenIso. */
  initialScheduled?: boolean;
  /** Draft edit: pre-fill the Threads community topic. */
  initialThreadsTopic?: string;
  /** Draft edit: the people tagged last time (handles). */
  initialTags?: string[];
  /** Saved Instagram photo-tag positions, by handle (draft edit). */
  initialTagSpots?: Record<string, { x: number; y: number }>;
  /** Draft edit: stored assets per part (id saves, url previews). */
  initialMediaParts?: { mediaId: string; url?: string; kind: 'image' | 'video' }[][];
  /** Draft edit: the per-provider format picked last time (post+story etc.). */
  initialFormats?: Record<string, string>;
  /** Draft edit: channels saved with their own text, by channel id. */
  initialTexts?: ChannelTexts;
  /** Draft edit: the covers saved on the post (stored pictures get their preview link here). */
  initialCovers?: WebCovers;
  /** Draft edit: the YouTube title and who can see the video, as saved. */
  initialYoutube?: YoutubeChoice;
  /** Draft edit: previous post rows, deleted after the replacement saves. */
  editingIds?: string[];
  /** Draft edit: called after the replacement saves. */
  onEdited?: () => void;
  /** Library for the rail Template tab (passed from the hub, no duplication). */
  libraryCaptions?: { id: string; name: string; title: string; body: string }[];
  libraryDesigns?: StudioProject[];
}) {
  const router = useRouter();
  const t = useMessages();
  const tv = useT(videoEditorMessages);
  const tc = useT(channelTextMessages);
  const ready = useMemo(
    () => channels.filter((c) => c.status === 'connected' && isPublishableProvider(c.provider)),
    [channels],
  );

  const initParts = initialParts && initialParts.length > 1 ? initialParts : null;

  /* ------------------------------ composer ------------------------------ */
  const [segs, setSegs] = useState<Segment[]>(() => {
    // Stored assets render from their preview URL straight away; the media
    // row id rides along so saving never has to download/re-upload bytes.
    const stored = (i: number): MediaItem[] =>
      (initialMediaParts?.[i] ?? []).map((m) => ({
        assetId: m.mediaId,
        kind: m.kind,
        url: m.url ?? '',
      }));
    if (initParts) {
      return initParts.map((b, i) => ({
        body: b || (i === 0 ? initialTitle : ''),
        media: [...(i === 0 ? toMediaItems(initialFiles) : []), ...stored(i)],
      }));
    }
    return [
      {
        body: initialBody || initialTitle,
        media: [...toMediaItems(initialFiles), ...stored(0)],
      },
    ];
  });
  /** A different text per channel (lib/channelTexts.ts); closed, everyone gets the shared one. */
  const [ownTexts, setOwnTexts] = useState<ChannelTexts>(initialTexts ?? {});
  const [textsOpen, setTextsOpen] = useState(Object.keys(initialTexts ?? {}).length > 0);
  const [textTab, setTextTab] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>(() => {
    if (initialChannelIds?.length) {
      const live = initialChannelIds.filter((id) => ready.some((c) => c.id === id));
      if (live.length) {
        // Editing a thread: drop channels that cannot carry a reply-chain.
        if (initialThread || (initialParts && initialParts.length > 1)) {
          const chainable = live.filter((id) => {
            const c = ready.find((x) => x.id === id);
            return c ? THREAD_PROVIDERS.includes(c.provider) : false;
          });
          if (chainable.length) return chainable;
        }
        return live;
      }
    }
    // Fresh composer: nothing pre-picked, the user chooses destinations.
    return [];
  });
  const [thread, setThread] = useState(Boolean(initialThread) || Boolean(initParts));
  /** Per-channel post format (post/reel/story/ghost…), mobile parity. */
  const [types, setTypes] = useState<Record<string, string>>(initialFormats ?? {});
  /** True once the user taps a TikTok format pill; the auto-classifier then
   *  never overrides their explicit choice. */
  const userPickedType = useRef(false);
  /** Threads community topic, mobile parity (topic_tag on the target). */
  const [threadsTopic, setThreadsTopic] = useState(initialThreadsTopic || '');
  /** Community input collapsed by default (mobile parity), opens with a
   *  saved topic so a draft edit never hides it. */
  const [topicOpen, setTopicOpen] = useState(Boolean(initialThreadsTopic));
  /** LinkedIn article link: posts as a link card (title, image) instead of plain text. */
  const [liLink, setLiLink] = useState('');
  /** Tagged people, one list for every channel (lib/mentions.ts formats them). */
  const [tags, setTags] = useState<string[]>(initialTags ?? []);
  /** Instagram photo-tag positions (0..1), by handle, set by tapping the preview photo. */
  const [tagSpots, setTagSpots] = useState<Record<string, { x: number; y: number }>>(initialTagSpots ?? {});
  /** Tags as saved: a placed one carries its x/y, the rest stay plain handles. */
  const savedTags = tags.map((h) => (tagSpots[h] ? { handle: h, ...tagSpots[h] } : h));
  const photoTagging: PhotoTagging = {
    handles: tags,
    spots: tags.filter((h) => tagSpots[h]).map((h) => ({ handle: h, ...tagSpots[h] })),
    onPlace: (handle, x, y) => {
      const known = tags.find((h) => h.toLowerCase() === handle.toLowerCase());
      if (!known) {
        if (tags.length >= MAX_TAGS) return;
        setTags([...tags, handle]);
      }
      setTagSpots((cur) => ({ ...cur, [known ?? handle]: { x, y } }));
    },
    onUnplace: (handle) =>
      setTagSpots((cur) => {
        const next = { ...cur };
        delete next[handle];
        return next;
      }),
  };
  /** Social composer vs. rich article editor (website channels only). */
  const [surface, setSurface] = useState<'social' | 'article'>('social');
  const [articleDoc, setArticleDoc] = useState<TipTapDoc | null>(null);
  const [articleTitle, setArticleTitle] = useState('');
  const [parts, setParts] = useState(() => Math.max(3, initParts?.length ?? 3));
  const [mode, setMode] = useState<'now' | 'schedule'>(() =>
    initialScheduled && initialWhenIso ? 'schedule' : 'now',
  );
  const [whenIso, setWhenIso] = useState<string | null>(() =>
    initialScheduled && initialWhenIso && queueTooSoon(initialWhenIso)
      ? new Date(minQueueTime()).toISOString()
      : (initialWhenIso ?? new Date(minQueueTime()).toISOString()),
  );
  const [tz, setTz] = useState(deviceZone);
  const [busy, setBusy] = useState(false);
  /** Live publish monitor (post-now): watches these post ids settle. */
  const [monitorIds, setMonitorIds] = useState<string[]>([]);
  /** Shown the instant Post-now is pressed, ids land once saving finishes. */
  const [monitorOpen, setMonitorOpen] = useState(false);
  /** Which flavour of the monitor is open: publishing now vs. queuing. */
  const [monitorMode, setMonitorMode] = useState<'now' | 'schedule'>('now');
  const [err, setErr] = useState<string | null>(null);
  /** Errors ride above the textbox: X to dismiss, auto-gone in 3s. */
  useEffect(() => {
    if (!err) return;
    const t = setTimeout(() => setErr(null), 3000);
    return () => clearTimeout(t);
  }, [err]);
  /** Right-rail switch + template sub-switch + per-design export busy key. */
  const [rail, setRail] = useState<'template' | 'preview' | 'ai'>('preview');
  const [tplKind, setTplKind] = useState<'text' | 'design'>('text');
  const [designBusy, setDesignBusy] = useState<string | null>(null);
  /** Article cover picker (reuses the composer's media pipeline). */
  const [coverOpen, setCoverOpen] = useState(false);
  const coverBtnRef = useRef<HTMLButtonElement>(null);
  const coverFileRef = useRef<HTMLInputElement>(null);

  /** Rail Template/text: drop a caption into part 1, keeping its media. */
  function useRailCaption(t: { title: string; body: string }) {
    const text = [t.title.trim(), t.body.trim()].filter(Boolean).join('\n\n');
    if (tabChannel) return setBoxText(text);
    setSegs((prev) => [{ body: text, media: prev[0]?.media ?? [] }]);
  }

  /** Rail Template/design: render the page to PNG and attach it to part 1. */
  async function useRailDesign(project: StudioProject, pageIndex: number, node: HTMLElement | null) {
    if (!node) return;
    const key = `${project.id}:${pageIndex}`;
    setDesignBusy(key);
    try {
      const blob = await exportCanvasPng(node, 2160);
      const file = new File([blob], `${project.name || 'design'}-p${pageIndex + 1}.png`, { type: 'image/png' });
      addFilesTo(0, [file]);
      setRail('preview');
    } finally {
      setDesignBusy(null);
    }
  }
  /** Post-now confirmation: validations pass first, then the channel list. */
  const [confirmNow, setConfirmNow] = useState(false);
  const nowConfirmed = useRef(false);

  /** TikTok post settings (audience, interactions, disclosures). TikTok's
   *  Content Sharing Guidelines forbid defaults, so this starts blank and the
   *  submit gate refuses a TikTok post without an audience. */
  const [ttChoice, setTtChoice] = useState<TikTokChoice>(EMPTY_TIKTOK_CHOICE);
  /** What TikTok itself refuses right now (cannot post, video too long). */
  const [ttBlock, setTtBlock] = useState<string | null>(null);

  const chosenProviders = useMemo(
    () => Array.from(new Set(ready.filter((c) => picked.includes(c.id)).map((c) => c.provider))),
    [ready, picked],
  );
  /** Channels currently picked, drives the format pills. */
  const chosenNow = useMemo(() => ready.filter((c) => picked.includes(c.id)), [ready, picked]);
  /** TikTok accounts among the picks (their live creator info drives the panel). */
  // Both TikTok connections take the same post settings (privacy, comments,
  // duet/stitch, content labels), so one panel serves them.
  const chosenTikTok = useMemo(() => chosenNow.filter((c) => isTikTokProvider(c.provider)), [chosenNow]);
  /** YouTube's title and who can see the video; asked whenever a YouTube channel is picked. */
  const [ytChoice, setYtChoice] = useState<YoutubeChoice>(initialYoutube ?? EMPTY_YOUTUBE_CHOICE);
  const chosenYouTube = chosenNow.find((c) => c.provider === 'youtube');
  // Video covers (CoverOptions): a tile per network that takes one, only while
  // the post can use it (that channel is picked, the media fits, not a thread).
  const [covers, setCovers] = useState<WebCovers>(initialCovers ?? {});
  // Stored pictures come without a link: sign them once so they show.
  useEffect(() => {
    const waiting = PICTURE_PLATFORMS.filter((p) => initialCovers?.[p]?.path && !initialCovers[p].url);
    if (!waiting.length) return;
    let live = true;
    const rows = waiting.map((p) => ({ storage_path: initialCovers![p]!.path!, storage_backend: 'r2' }) as MediaAssetRow);
    void signAssetUrls(createClient(), rows).then(() => {
      if (!live) return;
      setCovers((prev) => {
        const next = { ...prev };
        waiting.forEach((p, i) => {
          const url = rows[i].signed_url;
          if (url && next[p]?.path === rows[i].storage_path) next[p] = { ...next[p]!, url };
        });
        return next;
      });
    }).catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the starting covers never change (keyed remount)
  }, []);
  const coverVideo = segs[0]?.media.find((m) => m.kind === 'video' && m.url)?.url;
  // A picked moment belongs to the video it was picked from.
  const lastCoverVideo = useRef(coverVideo);
  useEffect(() => {
    if (lastCoverVideo.current && lastCoverVideo.current !== coverVideo) setCovers((c) => (c.tiktokAtMs == null ? c : { ...c, tiktokAtMs: undefined }));
    lastCoverVideo.current = coverVideo;
  }, [coverVideo]);
  const coverPhotos = useMemo(() => (segs[0]?.media ?? []).filter((m) => m.kind === 'image' && m.url).map((m) => m.url), [segs]);
  const coverFor = {
    youtube: !thread && !!coverVideo && chosenNow.some((c) => c.provider === 'youtube'),
    instagram:
      !thread &&
      !!coverVideo &&
      chosenNow.some((c) => c.provider === 'instagram') &&
      formatList(types.instagram ?? 'post', 'instagram').some((f) => f !== 'story'),
    // Photos with a shop link: TikTok always opens on the first one.
    tiktok: !thread && chosenTikTok.length > 0 && (!ttChoice.shop || !!coverVideo),
  };
  /** TikTok takes an own picture on Business connections only, and never next to a shop link. */
  const ttOwnCover = !ttChoice.shop && chosenTikTok.some((c) => c.provider === 'tiktok_business');
  /** Only the covers that still apply go out with the post. */
  const liveCovers = (): WebCovers => ({
    ...(coverFor.youtube && covers.youtube ? { youtube: covers.youtube } : {}),
    ...(coverFor.instagram && covers.instagram ? { instagram: covers.instagram } : {}),
    ...(coverFor.tiktok && coverVideo && covers.tiktokAtMs != null ? { tiktokAtMs: covers.tiktokAtMs } : {}),
    ...(coverFor.tiktok && coverVideo && ttOwnCover && covers.tiktok ? { tiktok: covers.tiktok } : {}),
    ...(coverFor.tiktok && !coverVideo && covers.tiktokIndex != null && covers.tiktokIndex < coverPhotos.length ? { tiktokIndex: covers.tiktokIndex } : {}),
  });
  /** Why Post/Schedule is disabled for TikTok, shown on hover and under the
   *  button (the guidelines want the publish button itself to refuse). */
  /** TikTok Business photo posts go out through the account's original
   *  TikTok login (TikTok's Business API refuses photos); these lack one. */
  // A shop link goes out through the TikTok Shop login instead.
  const ttNoPhotoLogin = missingPhotoLogin(
    chosenTikTok,
    channels,
    !ttChoice.shop && (segs[0]?.media.some((m) => m.kind === 'image') ?? false),
  );
  const ttPhotoMsg = ttNoPhotoLogin.length
    ? fill(t('ttPhotoLogin'), {
        names: ttNoPhotoLogin.map((c) => '@' + String(c.handle || c.display_name || '').replace(/^@+/, '')).join(', '),
      })
    : null;
  const ttHold =
    chosenTikTok.length === 0
      ? null
      : ttPhotoMsg ?? ttBlock ??
        (ttChoice.shop
          ? null
          : ttChoice.commercial && !ttChoice.brandOrganic && !ttChoice.brandContent
          ? t('ttCommercialNote')
          : ttChoice.brandContent && ttChoice.privacy === 'SELF_ONLY'
            ? t('ttPrivateNoBrand')
            : null);
  /** Website channels (WordPress/Ghost/Dev.to/Hashnode) among the picks. */
  const articlePicked = useMemo(
    () => chosenNow.some((c) => isArticleProvider(c.provider)),
    [chosenNow],
  );
  /** Default to the rich editor when an article channel is in the mix; fall
   *  back to social when none are. Only re-runs when that fact flips, so a
   *  manual toggle is never overridden. */
  useEffect(() => {
    setSurface(articlePicked ? 'article' : 'social');
  }, [articlePicked]);
  /* A different text per channel: single social posts only (a thread already
     has a text per part, an article its own editor). */
  const shared = segs[0]?.body ?? '';
  const canSplitText = !thread && surface === 'social';
  const texts = useMemo(() => (textsOpen && canSplitText ? ownTexts : {}), [textsOpen, canSplitText, ownTexts]);
  const textOf = (id: string) => textFor(texts, id, shared);
  const showTextTabs =
    textsOpen && canSplitText && (chosenNow.length > 1 || chosenNow.some((c) => hasOwnText(texts, c.id, shared)));
  /** The channel whose text the box edits; null = the shared text. */
  const tabChannel = showTextTabs ? (chosenNow.find((c) => c.id === textTab) ?? null) : null;
  function setBoxText(body: string) {
    if (tabChannel) setOwnTexts((prev) => writeText(prev, tabChannel.id, body, shared));
    else setSegs((prev) => prev.map((s, j) => (j === 0 ? { ...s, body } : s)));
  }
  const limit = useMemo(() => {
    const ls = tabChannel
      ? [providerMeta(tabChannel.provider).limit]
      : chosenNow.filter((c) => !hasOwnText(texts, c.id, shared)).map((c) => providerMeta(c.provider).limit);
    return ls.length ? Math.min(...ls) : 2200;
  }, [chosenNow, tabChannel, texts, shared]);

  /** Live per-channel verdicts, powers the grey pills + tap messages. */
  const compat = useMemo(() => {
    const chs = ready.filter((c) => picked.includes(c.id));
    return {
      providers: Array.from(new Set(chs.map((c) => c.provider))),
      issues: checkCompatibility(
        chs.map((c) => ({
          provider: c.provider,
          metadata: c.metadata,
          body: hasOwnText(texts, c.id, segs[0]?.body ?? '') ? texts[c.id] : undefined,
        })),
        {
          thread,
          parts: segs.map((s) => ({ body: s.body, kinds: s.media.map((m) => m.kind) })),
        },
      ),
    };
  }, [ready, picked, segs, thread, texts]);

  /** Non-blocking per-platform size warnings from lib/mediaLimits. */
  const sizeWarnings = useMemo(() => {
    const files = segs
      .flatMap((s) => s.media)
      .filter((m): m is MediaItem & { file: File } => Boolean(m.file))
      .map((m) => ({ name: m.file.name, size: m.file.size, kind: m.kind }));
    if (!files.length) return [] as string[];
    return targetWarnings(files, chosenProviders);
  }, [segs, chosenProviders]);

  /**
   * Inline gating: a channel the draft can't satisfy renders grey with its
   * reason on tap (instead of a separate panel below). "Unselected" chips
   * judge the CURRENT draft, picking them mid-compose is allowed so the
   * user sees exactly what's missing and fixes it in place.
   */
  /** Every picked account, stacked in the composer header ("Posting to …"). */
  const composeAs = useMemo<PostAuthor[]>(
    () =>
      ready
        .filter((x) => picked.includes(x.id))
        .map((c) => ({
          id: c.id,
          provider: c.provider,
          avatar: channelAvatar(c.metadata),
          // The network, not the account: several accounts often share one name.
          name: providerMeta(c.provider).label,
        })),
    [ready, picked],
  );

  /** Who gets the text in the box. No line at all when every channel has its own. */
  const boxAuthors = tabChannel
    ? composeAs.filter((a) => a.id === tabChannel.id)
    : composeAs.length && composeAs.every((a) => hasOwnText(texts, a.id, shared))
      ? undefined
      : composeAs.filter((a) => !hasOwnText(texts, a.id, shared));

  const allReady = useMemo(() => {
    const totalMedia = segs.reduce((n, s) => n + s.media.length, 0);
    const hasVideo = segs.some((s) => s.media.some((m) => m.kind === 'video'));
    const hasImage = segs.some((s) => s.media.some((m) => m.kind === 'image'));
    const chainOk = (p: string) => !thread || THREAD_PROVIDERS.includes(p);
    return ready.map((c) => {
      const cap = CAPABILITIES[c.provider as keyof typeof CAPABILITIES];
      const base = { id: c.id, chainOk: chainOk(c.provider), reason: '' as string };
      if (!base.chainOk) return { ...base, blocked: true, reason: t('cpThreadGate') };
      if (!cap) return { ...base, blocked: false, reason: '' };
      if (cap.requiresVideo && !hasVideo) {
        return { ...base, blocked: true, reason: fill(t('capNeedsVideo'), { label: cap.label }) };
      }
      if (cap.requiresMedia && totalMedia === 0) {
        return { ...base, blocked: true, reason: fill(t('capNeedsMedia'), { label: cap.label }) };
      }
      if (hasVideo && cap.supports.video === false) {
        return { ...base, blocked: true, reason: fill(t('capNoVideo'), { label: cap.label }) };
      }
      if (hasImage && cap.supports.image === false) {
        return { ...base, blocked: true, reason: fill(t('capNoImage'), { label: cap.label }) };
      }
      return { ...base, blocked: false, reason: '' };
    });
  }, [ready, segs, thread, t]);

  /** Reasons for chips the user STILL tried to pick (grey + blocked). */
  const [chipNote, setChipNote] = useState<string | null>(null);
  /** Blocked-chip notes ride the same top banner: X to dismiss, gone in 3s. */
  useEffect(() => {
    if (!chipNote) return;
    const t = setTimeout(() => setChipNote(null), 3000);
    return () => clearTimeout(t);
  }, [chipNote]);
  const chipMeta = useMemo(() => new Map(allReady.map((x) => [x.id, x])), [allReady]);

  function toggle(id: string) {
    const info = chipMeta.get(id);
    if (info?.blocked) {
      setChipNote(info.reason || t('cChipDefault'));
      return;
    }
    setChipNote(null);
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function setThreadMode(v: boolean) {
    setThread(v);
    if (v) {
      // Drop channels that cannot carry a reply-chain, and seed part 2.
      setPicked((prev) => prev.filter((id) => {
        const c = ready.find((x) => x.id === id);
        return c ? THREAD_PROVIDERS.includes(c.provider) : false;
      }));
      setSegs((prev) => {
        const need = Math.max(3, parts);
        const next = [...prev];
        while (next.length < need) next.push({ body: '', media: [] });
        return next.slice(0, need);
      });
    }
  }

  function setPartsCount(n: number) {
    const clamped = Math.max(3, Math.min(12, n));
    setParts(clamped);
    setSegs((prev) => {
      const next = [...prev];
      while (next.length < clamped) next.push({ body: '', media: [] });
      return next.slice(0, clamped);
    });
  }

  /* ------------------------- per-segment helpers ------------------------ */

  function addFilesTo(i: number, list: FileList | File[] | null) {
    if (!list) return;
    const accepted: File[] = [];
    for (const file of Array.from(list)) {
      const problem = validateUpload({
        name: file.name,
        size: file.size,
        kind: file.type.startsWith('video') ? 'video' : 'image',
      });
      if (problem) {
        setErr(problem);
        continue;
      }
      accepted.push(file);
    }
    if (!accepted.length) return;
    const next = toMediaItems(accepted);
    setSegs((prev) =>
      prev.map((s, j) => (j === i ? { ...s, media: [...s.media, ...next].slice(0, 10) } : s)),
    );
    // TikTok auto-classifies: video → Video mode, photos → Photo mode, so the
    // user never flips the pills by hand. Only when part 1 changes (media
    // rides on part 1) and nothing was picked explicitly this session — an
    // explicit user choice always wins over the heuristic.
    if (i === 0 && !userPickedType.current) {
      const onlyVideo = next.length > 0 && next.every((m) => m.kind === 'video');
      const onlyImage = next.length > 0 && next.every((m) => m.kind === 'image');
      if (onlyVideo || onlyImage) {
        setTypes((prev) =>
          prev.tiktok ? prev : { ...prev, tiktok: onlyVideo ? 'video' : 'photo', tiktok_business: onlyVideo ? 'video' : 'photo' },
        );
      }
    }
  }

  function removeMediaFrom(i: number, mi: number) {
    setSegs((prev) =>
      prev.map((s, j) => {
        if (j !== i) return s;
        const media = [...s.media];
        const [gone] = media.splice(mi, 1);
        if (gone?.file) URL.revokeObjectURL(gone.url);
        return { ...s, media };
      }),
    );
  }

  /* The video editor: opened from a video tile, its result takes that tile's
     place. Edits are kept per finished file, so reopening one continues it. */
  const [editing, setEditing] = useState<{ part: number; url: string; file: File; edit?: VideoEdit } | null>(null);
  const editsOf = useRef(new WeakMap<File, VideoEdit>());
  async function openVideoEditor(part: number, mi: number) {
    const m = segs[part]?.media[mi];
    if (!m) return;
    let file = m.file;
    if (!file) {
      try {
        const res = await fetch(m.url);
        if (!res.ok) throw new Error(String(res.status));
        file = new File([await res.blob()], 'video.mp4', { type: res.headers.get('content-type') ?? 'video/mp4' });
      } catch {
        setErr(tv('errLoad'));
        return;
      }
    }
    setEditing({ part, url: m.url, file, edit: editsOf.current.get(file) });
  }
  function saveVideoEdit(file: File, edit: VideoEdit) {
    if (!editing) return;
    editsOf.current.set(file, edit);
    const [made] = toMediaItems([file]);
    setSegs((prev) =>
      prev.map((s, j) => (j === editing.part ? { ...s, media: s.media.map((m) => (m.url === editing.url ? made : m)) } : s)),
    );
    if (editing.url.startsWith('blob:')) URL.revokeObjectURL(editing.url);
    // The old cover moment belongs to the old cut.
    if (editing.part === 0) setCovers((c) => ({ ...c, tiktokAtMs: undefined }));
    setEditing(null);
  }

  function reorderMediaIn(i: number, from: number, to: number) {
    setSegs((prev) =>
      prev.map((s, j) => {
        if (j !== i) return s;
        const media = [...s.media];
        const [moved] = media.splice(from, 1);
        if (moved) media.splice(to, 0, moved);
        return { ...s, media };
      }),
    );
  }

  /* ------------------------------- submit ------------------------------- */

  async function submit(e: FormEvent | null, submitMode: ComposeMode) {
    e?.preventDefault();
    setErr(null);
    const chosen = ready.filter((c) => picked.includes(c.id));
    const hasTikTok = chosen.some((c) => isTikTokProvider(c.provider));
    if (!chosen.length) {
      setErr(t('cErrPick'));
      return;
    }
    if (submitMode === 'schedule' && !whenIso) {
      setErr(t('cErrDate'));
      return;
    }
    if (submitMode === 'schedule' && whenIso && queueTooSoon(whenIso)) {
      setErr(t('leadTime'));
      return;
    }
    const articleHasContent = surface === 'article' && !articleIsEmpty(articleDoc);
    const live = segs.filter((s) => s.body.trim() || s.media.length > 0);
    // No shared text is fine once every channel has its own.
    const allOwn = chosen.every((c) => hasOwnText(texts, c.id, shared));
    if (live.length === 0 && !articleHasContent && !allOwn) {
      setTextTab(null);
      setErr(t('cErrContent'));
      return;
    }
    // Media channels refuse text-only posts; stored assets count as media too.
    const blocked = mediaBlock(
      chosen.map((c) => c.provider),
      segs[0]?.media ?? [],
    );
    if (blocked) {
      setErr(blocked.message);
      return;
    }
    if (liLink.trim() && chosen.some((c) => c.provider === 'linkedin') && !/^https?:\/\/\S+$/i.test(liLink.trim())) {
      setErr(t('cpLiLinkErr'));
      return;
    }
    // Capability gate: per-channel blockers (limits, media, threads,
    // destinations). Drafts save freely, the panel still shows the issues.
    if (submitMode !== 'draft') {
      const blockers = compat.issues.filter((i) => i.level === 'error');
      if (blockers.length) {
        setErr(blockers.map((i) => i.message).join('\n'));
        return;
      }
      if (hasTikTok && ttHold) {
        setErr(ttHold);
        return;
      }
      const ttWrong = hasTikTok ? tiktokChoiceProblem(ttChoice) : null;
      if (ttWrong) {
        setErr(t(ttWrong));
        return;
      }
      // A story is media by definition; never send one empty and fail the
      // whole target after the feed copy already went out.
      const storyChannel = chosen.find(
        (c) =>
          (c.provider === 'facebook' || c.provider === 'instagram') &&
          formatList(types[c.provider], c.provider).includes('story'),
      );
      if (storyChannel && !(segs[0]?.media?.length)) {
        setErr(t('cpStoryNeedsMedia'));
        return;
      }
    }
    // Post-now always confirms with the destination list after validating.
    if (submitMode === 'now' && !nowConfirmed.current) {
      setConfirmNow(true);
      return;
    }
    nowConfirmed.current = false;
    // Post-now and Schedule both show the monitor instantly (mobile parity),
    // it starts in "saving" mode and flips to progress / confirmation once
    // the ids land.
    if (submitMode === 'now' || submitMode === 'schedule') {
      setMonitorMode(submitMode);
      setMonitorIds([]);
      setMonitorOpen(true);
    }
    setBusy(true);
    let newIds: string[] = [];
    try {
      const sb = createClient();
      if (!thread) {
        const s0 = segs[0];
        const articleMode = surface === 'article';
        const articleBody = articleMode ? articlePlainText(articleDoc) : '';
        const bodyText = articleMode ? articleBody || s0.body.trim() : s0.body.trim();
        const titleText = articleMode
          ? articleTitle.trim() || bodyText.split('\n')[0].slice(0, 60)
          : (bodyText || textOf(chosen[0].id).trim()).split('\n')[0].slice(0, 60);
        const targetOptions: Record<string, Record<string, unknown>> = {};
        if (articleMode && articleDoc && !articleIsEmpty(articleDoc)) {
          for (const c of chosen) {
            if (isArticleProvider(c.provider)) targetOptions[c.provider] = articleOptions(articleDoc);
          }
        }
        Object.assign(
          targetOptions,
          tiktokTargetOptions(ttChoice, chosen.map((c) => c.provider)),
          youtubeTargetOptions(ytChoice, chosen.map((c) => c.provider)),
        );
        if (threadsTopic.trim() && chosen.some((c) => c.provider === 'threads')) {
          targetOptions['threads'] = { ...(targetOptions['threads'] ?? {}), threadsTopic: threadsTopic.trim() };
        }
        if (liLink.trim() && chosen.some((c) => c.provider === 'linkedin')) {
          targetOptions['linkedin'] = { linkUrl: liLink.trim(), linkTitle: titleText };
        }
        const coverOpts = await coverTargetOptions(liveCovers(), new Set(chosen.map((c) => c.provider)), async (file) => (await uploadMedia(sb, workspaceId, file, 'image')).storagePath);
        for (const [provider, opts] of Object.entries(coverOpts)) {
          targetOptions[provider] = { ...(targetOptions[provider] ?? {}), ...opts };
        }
        if (tags.length) {
          for (const c of chosen) targetOptions[c.provider] = { ...(targetOptions[c.provider] ?? {}), tags: savedTags };
        }
        newIds = [
          await createPost(sb, {
          workspaceId,
          userId,
          role,
          title: titleText,
          body: bodyText,
          mode: submitMode,
          scheduleIso: submitMode === 'schedule' ? whenIso : null,
          channels: chosen,
          formats: types,
          targetOptions,
          perChannel: captionsFor(texts, chosen.map((c) => c.id), bodyText),
          media: toMediaInputs(s0.media),
          timezone: tz,
        })];
      } else {
        const chainTargetOptions: Record<string, Record<string, unknown>> =
          threadsTopic.trim() && chosen.some((c) => c.provider === 'threads')
            ? { threads: { threadsTopic: threadsTopic.trim() } }
            : {};
        // A chain can only be saved as a draft with YouTube on it: keep the choice.
        Object.assign(chainTargetOptions, youtubeTargetOptions(ytChoice, chosen.map((c) => c.provider)));
        // Tags ride on the head part (the thread's first post).
        if (tags.length) {
          for (const c of chosen) chainTargetOptions[c.provider] = { ...(chainTargetOptions[c.provider] ?? {}), tags: savedTags };
        }
        newIds = await createChain(sb, {
          workspaceId,
          userId,
          role,
          segments: live.map((s) => ({
            body: s.body.trim(),
            media: toMediaInputs(s.media),
          })),
          mode: submitMode,
          startIso: submitMode === 'schedule' ? whenIso : null,
          gapMinutes: 0,
          channels: chosen,
          formats: types,
          targetOptions: chainTargetOptions,
        });
      }
      // Draft edit: the replacement saved, retire the original rows, then
      // hand back to a fresh composer.
      if (editingIds?.length) {
        await Promise.allSettled(editingIds.map((id) => deletePost(sb, id)));
        onEdited?.();
      }
      if (submitMode === 'now' || submitMode === 'schedule') {
        // Monitor is already open, hand it the ids so it flips to progress
        // (post-now) or the "Scheduled for …" confirmation (schedule).
        setBusy(false);
        setMonitorIds(newIds);
        return;
      }
      router.push('/queue');
      router.refresh();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : t('cErrSavePost'));
      setMonitorOpen(false);
      setMonitorIds([]);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => submit(e, mode)}>
      {monitorOpen ? (
        <PublishMonitor
          postIds={monitorIds}
          mode={monitorMode}
          approval={role === 'member'}
          scheduleIso={monitorMode === 'schedule' ? whenIso : null}
          channels={ready
            .filter((x) => picked.includes(x.id))
            .map((c) => ({
              id: c.id,
              provider: c.provider,
              avatar: channelAvatar(c.metadata),
              name: c.display_name || providerMeta(c.provider).label,
            }))}
          onDone={() => {
            setMonitorOpen(false);
            setMonitorIds([]);
            router.push('/queue');
            router.refresh();
          }}
        />
      ) : null}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        {/* Left: composer */}
        <div className="min-w-0 xl:col-span-3">
          <section className="card p-5" aria-label={t('cpTitle')}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-display text-base font-extrabold tracking-tight">{t('cpTitle')}</p>
              {editingIds?.length ? (
                <span className="rounded-full bg-accent-soft px-2.5 py-1 text-[11px] font-bold text-accent-ink">
                  {t('cpEditingDraft')}
                </span>
              ) : null}
              <span className="flex-1" />
              {/* Mode pill, top, dashboard style */}
              <SegmentedPills
                tour="composer-when"
                ariaLabel={t('cpModeAria')}
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'now', label: t('cpPostNow') },
                  {
                    value: 'schedule',
                    label: t('cSchedule'),
                    onSelect: () => {
                      if (!whenIso || queueTooSoon(whenIso)) {
                        setWhenIso(new Date(minQueueTime()).toISOString());
                      }
                      setMode('schedule');
                    },
                  },
                ]}
              />
            </div>

            {/* Schedule row, top, next to the title */}
            {mode === 'schedule' ? (
              <div className="mt-3">
                <DateTimePicker
                  value={whenIso}
                  timezone={tz}
                  onChange={setWhenIso}
                  onTimezoneChange={setTz}
                />
              </div>
            ) : null}

            {/* Channel pills, dashboard style; thread narrows the cast */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={t('cChannels')} data-tour="composer-channels">
              {ready.length === 0 ? (
                <p className="text-xs text-muted">
                  {t('cpNothingConnected')}{' '}
                  <Link href="/channels" className="font-bold text-ink hover:underline">
                    {t('cpConnectChannel')}
                  </Link>
                </p>
              ) : (
                ready.map((c) => {
                  const info = chipMeta.get(c.id);
                  const blocked = !!info?.blocked;
                  const on = picked.includes(c.id) && !blocked;
                  const label = providerMeta(c.provider).label;
                  const rawHandle =
                    typeof c.handle === 'string' && c.handle.trim()
                      ? c.handle.trim().replace(/^@/, '')
                      : null;
                  const sub =
                    rawHandle ??
                    (c.display_name && c.display_name !== label ? c.display_name : null);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggle(c.id)}
                      aria-pressed={on}
                      title={blocked ? info?.reason : (c.display_name ?? label)}
                      className={`flex items-center gap-2 rounded-full border py-1 pl-1 pr-2.5 text-xs font-bold transition ${
                        blocked
                          ? 'cursor-not-allowed border-line bg-bone text-faint opacity-50'
                          : on
                            ? 'border-ink bg-paper text-ink'
                            : 'border-line bg-paper text-faint opacity-60 hover:opacity-100 lg:text-muted lg:opacity-100'
                      }`}
                    >
                      <ChannelAvatar provider={c.provider} avatar={channelAvatar(c.metadata)} size={30} />
                      <span className="min-w-0 leading-tight">
                        <span className="block">{label}</span>
                        {sub ? (
                          <span className="block truncate text-[10px] font-semibold text-muted">
                            {rawHandle ? `@${rawHandle}` : sub}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {thread ? (
              <p className="mt-2 flex items-center gap-1.5 text-[11px] text-faint">
                <BranchIcon className="h-3 w-3" />
                {t('cpThreadNote')}
              </p>
            ) : null}

            {/* Post settings: one box. Each network's format is one segmented
                control, LinkedIn's link sits in the same row shape, and TikTok's
                required settings (Content Sharing Guidelines: audience,
                interactions, disclosure, declaration; nothing preselected)
                close it as their own block. */}
            {(() => {
              const seen = new Set<string>();
              const fmtChannels = chosenNow.filter((ch) => {
                if (isTikTokProvider(ch.provider) || ch.provider === 'youtube' || postTypeOptions(ch.provider).length < 2 || seen.has(ch.provider)) return false;
                seen.add(ch.provider);
                return true;
              });
              const hasLi = chosenNow.some((ch) => ch.provider === 'linkedin');
              const formatPills = (provider: string) => {
                const options = postTypeOptions(provider);
                return (
                  <SegmentedPills
                    ariaLabel={`${providerMeta(provider).label} format`}
                    size="sm"
                    trackClassName="!h-8"
                    value={types[provider] ?? options[0].id}
                    onChange={(id) => {
                      if (provider === 'tiktok') userPickedType.current = true;
                      // One TikTok format pill drives both TikTok connections.
                      setTypes((prev) =>
                        provider === 'tiktok'
                          ? { ...prev, tiktok: id, tiktok_business: id }
                          : { ...prev, [provider]: id },
                      );
                    }}
                    options={options.map((o) => ({
                      value: o.id,
                      label: o.label === 'Video' ? t('fmtVideo') : o.label === 'Photo' ? t('fmtPhoto') : o.label,
                    }))}
                  />
                );
              };
              if (!fmtChannels.length && !hasLi && !chosenYouTube && !chosenTikTok.length) return null;
              return (
                <div className="mt-3 divide-y divide-line-soft rounded-2xl border border-line">
                  {fmtChannels.length || hasLi ? (
                    <div className="grid gap-2 px-3 py-3 sm:px-4">
                      {fmtChannels.map((ch) => (
                        <OptRow key={ch.provider} label={providerMeta(ch.provider).label}>
                          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                            {formatPills(ch.provider)}
                            {ch.provider === 'threads' ? (
                              <button
                                type="button"
                                onClick={() => setTopicOpen((v) => !v)}
                                aria-expanded={topicOpen}
                                aria-label={t('cpTopicAria')}
                                title={threadsTopic || t('cpCommunityOrTopic')}
                                className="flex h-8 max-w-44 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-muted transition hover:bg-surface hover:text-ink"
                              >
                                <span className="truncate">{threadsTopic || t('cpCommunity')}</span>
                                <span aria-hidden="true" className={`text-sm leading-none transition ${topicOpen ? 'rotate-90' : ''}`}>›</span>
                              </button>
                            ) : null}
                          </div>
                          {ch.provider === 'threads' && topicOpen ? (
                            <div className="mt-2 flex items-center gap-2">
                              <input
                                value={threadsTopic}
                                onChange={(e) => setThreadsTopic(e.target.value.slice(0, 50))}
                                placeholder={t('cpTopicPh')}
                                aria-label={t('cpTopicTagAria')}
                                maxLength={50}
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                className="field !h-9 max-w-56 !py-0 !text-sm"
                              />
                              {threadsTopic ? (
                                <button
                                  type="button"
                                  onClick={() => setThreadsTopic('')}
                                  className="shrink-0 text-xs font-medium text-muted transition hover:text-ink"
                                >
                                  {t('cpClear')}
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </OptRow>
                      ))}
                      {/* LinkedIn article link: the post goes out as a link card. */}
                      {hasLi ? (
                        <OptRow label="LinkedIn">
                          <div className="flex items-center gap-2">
                            <input
                              value={liLink}
                              onChange={(e) => setLiLink(e.target.value.slice(0, 1000))}
                              type="url"
                              inputMode="url"
                              placeholder={t('cpLiLinkPh')}
                              aria-label={t('cpLiLinkAria')}
                              title={t('cpLiLinkNote')}
                              autoComplete="off"
                              spellCheck={false}
                              className="field !h-9 w-full max-w-md !py-0 !text-sm"
                            />
                            {liLink ? (
                              <button
                                type="button"
                                onClick={() => setLiLink('')}
                                className="shrink-0 text-xs font-medium text-muted transition hover:text-ink"
                              >
                                {t('cpClear')}
                              </button>
                            ) : null}
                          </div>
                        </OptRow>
                      ) : null}
                    </div>
                  ) : null}
                  {chosenYouTube ? (
                    <div className="px-3 py-3 sm:px-4">
                      <YoutubeOptions value={ytChoice} onChange={setYtChoice} text={textOf(chosenYouTube.id)} format={formatPills('youtube')} />
                    </div>
                  ) : null}
                  {chosenTikTok.length > 0 ? (
                    <div className="px-3 py-3 sm:px-4">
                      <TikTokOptions
                        workspaceId={workspaceId}
                        channels={chosenTikTok}
                        value={ttChoice}
                        onChange={setTtChoice}
                        isPhoto={segs[0]?.media.some((m) => m.kind === 'image') ?? false}
                        kinds={segs[0]?.media.map((m) => m.kind) ?? []}
                        videoUrl={segs[0]?.media.find((m) => m.kind === 'video')?.url}
                        onBlock={setTtBlock}
                        format={postTypeOptions('tiktok').length > 1 ? formatPills('tiktok') : null}
                      />
                      {ttPhotoMsg ? (
                        <p className="mt-2 text-xs font-bold text-amber-700 dark:text-amber-300">
                          {ttPhotoMsg}{' '}
                          {ttNoPhotoLogin.map((c) => (
                            <a key={c.id} href={photoLoginUrl(c)} className="mr-2 text-ink underline">
                              {t('ttConnect')}{ttNoPhotoLogin.length > 1 ? ` (@${String(c.handle || c.display_name || '').replace(/^@+/, '')})` : ''}
                            </a>
                          ))}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })()}

            {chosenNow.length ? <TagPeople value={tags} onChange={setTags} channels={chosenNow} /> : null}

            <CoverOptions
              value={covers}
              onChange={setCovers}
              youtube={coverFor.youtube}
              instagram={coverFor.instagram}
              tiktok={coverFor.tiktok ? { own: ttOwnCover, old: chosenTikTok.some((c) => c.provider === 'tiktok'), shop: !!ttChoice.shop } : null}
              videoUrl={coverVideo}
              photos={coverPhotos}
            />

            {/* Pinterest only publishes to a board, and the worker refuses
                without one. The picker lives here, next to the channel, so
                the fix is inline instead of a trip to the Connect page. */}
            {chosenNow
              .filter((c) => c.provider === 'pinterest')
              .map((c) => {
                const md = (c.metadata ?? {}) as Record<string, unknown>;
                return (
                  <div key={`pin-${c.id}`} className="mt-3">
                    <PinBoardPicker
                      workspaceId={workspaceId}
                      channelId={c.id}
                      currentBoardId={typeof md.pinBoardId === 'string' ? md.pinBoardId : undefined}
                      currentBoardName={typeof md.pinBoardName === 'string' ? md.pinBoardName : undefined}
                      canManage={role === 'owner' || role === 'admin'}
                    />
                  </div>
                );
              })}

            {/* Social composer vs. rich article editor, only when a website
                channel is picked; the toggle defaults to Article in that case. */}
            {articlePicked ? (
              <div className="mt-3">
                <SegmentedPills
                  ariaLabel={t('cpComposerAria')}
                  value={surface}
                  onChange={setSurface}
                  options={[
                    { value: 'social', label: t('cpSocialPost') },
                    { value: 'article', label: t('cpArticle') },
                  ]}
                />
              </div>
            ) : null}

            {/* Part 1, same box as every other part */}
            <div className="mt-3">
              {err ? (
                <div className="mb-2 flex items-start gap-2 rounded-xl bg-[#FDEBEC] px-3 py-2 dark:bg-[#2c1b1b]" role="alert">
                  <p className="min-w-0 flex-1 whitespace-pre-line text-xs font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">
                    {err}
                  </p>
                  <button
                    type="button"
                    onClick={() => setErr(null)}
                    aria-label={t('cpClear')}
                    className="shrink-0 rounded-full p-0.5 text-[#9F2F2D] transition hover:opacity-70 dark:text-[#f2a8a8]"
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  </button>
                </div>
              ) : null}
              {!err && chosenProviders.some(isOneTap) ? (
                <p className="mb-2 px-1 text-xs text-muted">
                  {fill(t('otHint'), { n: chosenProviders.filter(isOneTap).map((p) => providerMeta(p).label).join(', ') })}
                </p>
              ) : null}
              {sizeWarnings.length > 0 && !err ? (
                <div className="mb-2 flex items-start gap-2 rounded-xl bg-[#FDF6E7] px-3 py-2 dark:bg-[#2b2417]" role="status">
                  <p className="min-w-0 flex-1 whitespace-pre-line text-xs font-bold text-amber-700 dark:text-amber-300">
                    {sizeWarnings.join('\n')}
                  </p>
                </div>
              ) : null}
              {chipNote ? (
                <div className="mb-2 flex items-start gap-2 rounded-xl bg-[#FDF6E7] px-3 py-2 dark:bg-[#2b2417]" role="status">
                  <p className="min-w-0 flex-1 whitespace-pre-line text-xs font-bold text-amber-700 dark:text-amber-300">                    {chipNote}
                  </p>
                  <button
                    type="button"
                    onClick={() => setChipNote(null)}
                    aria-label={t('cpClear')}
                    className="shrink-0 rounded-full p-0.5 text-amber-700 transition hover:opacity-70 dark:text-amber-300"
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  </button>
                </div>
              ) : null}
              {surface === 'article' ? (
                <div className="space-y-2">
                  <input
                    value={articleTitle}
                    onChange={(e) => setArticleTitle(e.target.value)}
                    placeholder={t('cpArticleTitle')}
                    aria-label={t('cpArticleTitle')}
                    className="w-full rounded-xl border border-line bg-paper px-3 py-2.5 text-base font-bold text-ink placeholder:text-faint focus:border-ink/40 focus:outline-none"
                  />
                  <ArticleEditor
                    initial={articleDoc}
                    onChange={(doc) => setArticleDoc(doc)}
                    onUploadImages={async (files) => {
                      const sb = createClient();
                      return Promise.all(files.map((f) => uploadArticleImage(sb, workspaceId, f)));
                    }}
                  />
                  <div className="rounded-2xl border border-line bg-paper p-3">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wide text-muted">
                        {t('cpCover')}
                      </span>
                      <span className="flex-1" />
                      <button
                        type="button"
                        ref={coverBtnRef}
                        onClick={() => setCoverOpen(true)}
                        className="flex items-center gap-1 rounded-full px-2 py-1 text-xs font-bold text-accent-ink transition hover:opacity-80"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        {t('cpAddCover')}
                      </button>
                    </div>
                    {(segs[0]?.media.length ?? 0) > 0 ? (
                      <div className="mt-2 flex gap-2 overflow-x-auto">
                        {(segs[0]?.media ?? []).map((m, i) => (
                          <span
                            key={`${m.url}-${i}`}
                            className="relative block h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-paper-dim"
                          >
                            {m.kind === 'image' ? (
                              <SafeImg src={m.url} alt="" className="h-full w-full object-cover" />
                            ) : (
                              <video src={m.url} muted playsInline className="h-full w-full object-cover" />
                            )}
                            <button
                              type="button"
                              onClick={() => removeMediaFrom(0, i)}
                              aria-label={t('cpRemoveCover')}
                              className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-[11px] leading-none text-white"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-1 text-xs text-faint">
                        {t('cpCoverNote')}
                      </p>
                    )}
                    <input
                      ref={coverFileRef}
                      type="file"
                      accept="image/*,video/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        addFilesTo(0, e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <MediaSourcesDialog
                      open={coverOpen}
                      getAnchor={() => {
                        const r = coverBtnRef.current?.getBoundingClientRect();
                        return r ? { left: r.left, topEdge: r.top, bottom: r.bottom } : null;
                      }}
                      onClose={() => setCoverOpen(false)}
                      onPickLocal={() => coverFileRef.current?.click()}
                      onAttach={(files) => addFilesTo(0, files)}
                    />
                  </div>
                </div>
              ) : (
                <>
                {showTextTabs ? (
                  <ChannelTextTabs
                    channels={chosenNow}
                    texts={texts}
                    shared={shared}
                    active={tabChannel?.id ?? null}
                    onPick={setTextTab}
                    onReset={(id) => setOwnTexts((prev) => writeText(prev, id, shared, shared))}
                  />
                ) : null}
                <div data-tour="composer-text">
                <PostBox
                  key={tabChannel?.id ?? 'shared'}
                  seg={{ body: tabChannel ? (texts[tabChannel.id] ?? shared) : shared, media: segs[0]?.media ?? [] }}
                  onChange={setBoxText}
                  onAddFiles={(list) => addFilesTo(0, list)}
                  onRemoveMedia={(mi) => removeMediaFrom(0, mi)}
                  onReorderMedia={(from, to) => reorderMediaIn(0, from, to)}
                  onEditVideo={(mi) => void openVideoEditor(0, mi)}
                  placeholder={(tabChannel && shared.trim()) || t('cpMindPh')}
                  limit={limit}
                  label={t('cpPostText')}
                  authors={boxAuthors}
                  partLabel={thread ? `1/${segs.length}` : undefined}
                />
                </div>
                </>
              )}
            </div>

            {/* Thread parts */}
            {thread ? (
              <div className="mt-2 space-y-2">
                {segs.slice(1).map((s, i) => {
                  const idx = i + 1;
                  return (
                    <div key={idx}>
                      <div className="mb-1 flex items-center gap-2">
                        <span className="flex items-center gap-1 text-[11px] font-bold text-faint">
                          <BranchIcon className="h-3 w-3" />
                          {fill(t('cPart'), { n: idx + 1 })}
                        </span>
                        <span className="flex-1" />
                        {segs.length > 2 ? (
                          <button
                            type="button"
                            onClick={() => setSegs((prev) => prev.filter((_, j) => j !== idx))}
                            aria-label={fill(t('hubRemovePartN'), { n: idx + 1 })}
                            className="text-[11px] font-bold text-muted transition hover:text-ink"
                          >
                            {t('hubRemove')}
                          </button>
                        ) : null}
                      </div>
                      <PostBox
                        seg={s}
                        onChange={(body) => setSegs((prev) => prev.map((x, j) => (j === idx ? { ...x, body } : x)))}
                        onAddFiles={(list) => addFilesTo(idx, list)}
                        onRemoveMedia={(mi) => removeMediaFrom(idx, mi)}
                        onReorderMedia={(from, to) => reorderMediaIn(idx, from, to)}
                        onEditVideo={(mi) => void openVideoEditor(idx, mi)}
                        placeholder={fill(t('hubPartPh'), { n: idx + 1 })}
                        rows={3}
                        limit={limit}
                        label={fill(t('hubIdeaThreadLbl'), { n: idx + 1 })}
                        authors={composeAs}
                        partLabel={`${idx + 1}/${segs.length}`}
                      />
                    </div>
                  );
                })}
                {segs.length < 8 ? (
                  <button
                    type="button"
                    onClick={() => setSegs((prev) => [...prev, { body: '', media: [] }])}
                    className="text-xs font-bold text-ink hover:underline"
                  >
                    {t('hubAddPart')}
                  </button>
                ) : null}
              </div>
            ) : null}

            {confirmNow ? (
              <div
                className="fixed inset-0 z-[100] overflow-y-auto"
                role="dialog"
                aria-modal="true"
                aria-label={t('cpConfirmAria')}
              >
                <div
                  className="absolute inset-0 bg-ink/50"
                  onClick={() => {
                    nowConfirmed.current = false;
                    setConfirmNow(false);
                  }}
                  aria-hidden="true"
                />
                <div className="relative flex min-h-full items-center justify-center p-4">
                  <div className="relative my-auto w-full max-w-md rounded-3xl border border-line bg-card p-6 shadow-[0_32px_80px_-24px_rgba(28,25,23,0.5)]">
                    <h2 className="font-display text-lg font-extrabold tracking-tight">
                      {fill(t('cpConfirmTitle'), { n: ready.filter((c) => picked.includes(c.id)).length })}
                    </h2>
                    <ul className="mt-3 space-y-2">
                      {ready
                        .filter((c) => picked.includes(c.id))
                        .map((c) => {
                          const label = providerMeta(c.provider).label;
                          const rawHandle =
                            typeof c.handle === 'string' && c.handle.trim()
                              ? c.handle.trim().replace(/^@/, '')
                              : null;
                          const sub =
                            rawHandle ??
                            (c.display_name && c.display_name !== label ? c.display_name : null);
                          return (
                            <li key={c.id} className="flex items-center gap-2.5">
                              <ChannelAvatar
                                provider={c.provider}
                                avatar={channelAvatar(c.metadata)}
                                size={30}
                              />
                              <span className="min-w-0 flex-1 leading-tight">
                                <span className="block truncate text-sm font-bold">{label}</span>
                                {sub ? (
                                  <span className="block truncate text-xs text-muted">
                                    {rawHandle ? `@${rawHandle}` : sub}
                                  </span>
                                ) : null}
                                {hasOwnText(texts, c.id, shared) ? (
                                  <span className="mt-1 line-clamp-2 block text-xs leading-snug text-soft">{textOf(c.id).trim()}</span>
                                ) : null}
                              </span>
                            </li>
                          );
                        })}
                    </ul>
                    {(() => {
                      const snippet =
                        segs.find((s) => s.body.trim())?.body.trim().replace(/\s+/g, ' ') ?? '';
                      const parts = segs.filter((s) => s.body.trim() || s.media.length > 0).length;
                      const media = segs.flatMap((s) => s.media);
                      if (!snippet && media.length === 0) return null;
                      return (
                        <div className="mt-3">
                          {media.length > 0 ? (
                            <div className="mb-2 flex gap-1.5 overflow-x-auto rounded-xl bg-paper-dim p-2">
                              {media.slice(0, 10).map((m, i) => (
                                <div key={`${m.url}-${i}`} className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-line">
                                  {m.kind === 'video' ? (
                                    <>
                                      <video src={m.url} className="h-full w-full object-cover" muted playsInline />
                                      <span className="absolute bottom-0.5 right-0.5 rounded bg-ink/70 px-1 text-[9px] font-bold text-paper">▶</span>
                                    </>
                                  ) : (
                                    <SafeImg src={m.url} alt="" className="h-full w-full object-cover" />
                                  )}
                                </div>
                              ))}
                              {media.length > 10 ? (
                                <div className="flex h-16 w-8 shrink-0 items-center justify-center rounded-lg bg-surface text-xs font-bold text-muted">
                                  +{media.length - 10}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                          {snippet ? (
                            <p className="rounded-xl bg-paper-dim px-3 py-2 text-xs whitespace-pre-line text-soft">
                              {snippet.slice(0, 140)}
                              {snippet.length > 140 ? '…' : ''}
                              {thread && parts > 1 ? fill(t('cpMoreParts'), { n: parts - 1 }) : ''}
                            </p>
                          ) : null}
                        </div>
                      );
                    })()}
                    <div className="mt-4 flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          nowConfirmed.current = false;
                          setConfirmNow(false);
                        }}
                        className="btn btn-ghost flex-1"
                      >
                        {t('cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          nowConfirmed.current = true;
                          setConfirmNow(false);
                          void submit(null, 'now');
                        }}
                        className="btn btn-primary flex-1"
                      >
                        {t('cpPostNow')}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            <XCreditNote
              className="mt-3"
              posts={chosenNow.filter((c) => c.provider === 'x').map((c) => (thread ? segs.map((s) => s.body) : [textOf(c.id)]))}
            />

            {/* One row: thread link · save draft · post, aligned */}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {surface === 'article' ? (
                <span className="text-xs text-faint">{t('cpPublishingArticle')}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => setThreadMode(!thread)}
                  aria-pressed={thread}
                  className="flex items-center gap-1.5 text-xs font-bold text-accent-ink transition hover:opacity-80"
                >
                  <BranchIcon />
                  {thread ? t('threadOn') : t('threadOff')}
                </button>
              )}
              {canSplitText && (chosenNow.length > 1 || showTextTabs) ? (
                <button
                  type="button"
                  onClick={() => {
                    setTextsOpen(!textsOpen);
                    setTextTab(null);
                  }}
                  aria-expanded={textsOpen}
                  className="flex items-center gap-1.5 text-xs font-bold text-accent-ink transition hover:opacity-80"
                >
                  <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
                  {textsOpen ? tc('close') : tc('open')}
                </button>
              ) : null}
              <span className="flex-1" />
              <button
                type="button"
                onClick={(e) => submit(e, 'draft')}
                disabled={busy}
                className="text-xs font-bold text-muted transition hover:text-ink disabled:opacity-50"
              >
                {t('cSaveDraft')}
              </button>
              {/* Disabled buttons swallow hover, so the reason sits on a wrapper. */}
              <span title={ttHold ?? undefined} className="inline-flex">
                <button
                  type="submit"
                  disabled={busy || !!ttHold}
                  className="btn btn-primary !py-1.5 !text-xs disabled:pointer-events-none"
                >
                  {busy ? (
                    t('cpSending')
                  ) : (
                    <>
                      <SendIcon className="h-3.5 w-3.5" />
                      {mode === 'now' ? t('cpPostNow') : t('cpSchedulePost')}
                    </>
                  )}
                </button>
              </span>
            </div>
            {ttHold ? (
              <p className="mt-1.5 text-right text-[11px] font-bold text-amber-700 dark:text-amber-300">{ttHold}</p>
            ) : null}
          </section>
        </div>

        {/* Right rail: Template / Preview / AI switch */}
        <div className="min-w-0 xl:col-span-2">
          <RailPanel
            tab={rail}
            onTab={setRail}
            tplKind={tplKind}
            onTplKind={setTplKind}
            captions={libraryCaptions}
            designs={libraryDesigns}
            onUseCaption={useRailCaption}
            onUseDesign={useRailDesign}
            designBusy={designBusy}
            channels={ready}
            picked={picked}
            segs={segs}
            textOf={textOf}
            tagging={photoTagging}
            covers={liveCovers()}
            ai={
              <AiCard
                providers={chosenProviders}
                thread={thread}
                onThreadChange={setThreadMode}
                parts={parts}
                onPartsChange={setPartsCount}
                onResult={(bodies) => {
                  // One network's tab is open: the draft is for that network.
                  if (tabChannel && bodies.length === 1) return setBoxText(bodies[0]);
                  setSegs((prev) => {
                    const next = bodies.map((b) => ({ body: b, media: [] as MediaItem[] }));
                    if (next[0]) next[0].media = prev[0]?.media ?? [];
                    return next;
                  });
                }}
                onSchedule={() => {
                  if (!whenIso || queueTooSoon(whenIso)) {
                    setWhenIso(new Date(minQueueTime()).toISOString());
                  }
                  setMode('schedule');
                }}
                appliedNote={t('cpAppliedNote')}
              />
            }
          />
        </div>
      </div>
      {editing ? (
        <VideoEditor source={editing.file} initial={editing.edit} onClose={() => setEditing(null)} onSave={saveVideoEdit} />
      ) : null}
    </form>
  );
}
