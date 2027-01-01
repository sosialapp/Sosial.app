'use client';

import { Switch } from '@/components/ui/switch';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import {
  Box, ChartColumn, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, ExternalLink, Eye, EyeOff, Film, GripVertical, History, Image, ImagePlus, Layers, LayoutGrid, Link2, ListChecks, Loader2, MonitorSmartphone, PaintBucket, Palette, Pencil, Plus, Redo2, Settings2,
  Smartphone, Smile, Sparkles, Trash2, Type, Undo2, UserRound, Users, X, ShoppingBag, QrCode,
} from '@/components/icons';
import { Shuffle, Zap } from 'lucide-react';
import { AddPanel, GroupLabel, Kebab, NavRow, PanelHead, SettingRow, Toast } from '@/components/linkEditor/parts';
import { Checkbox, Slider } from '@/components/linkEditor/controls';
import { BRANDS } from '@/components/linkBlocks/views';
import { looksLikeUrl, type CatalogCategory, type CatalogItem } from '@/lib/linkCatalog';
import { placeSticker, STICKER_MAX, STICKER_PACKS, STICKER_RANGE, type Sticker } from '@/lib/linkStickers';
import { BrandIcon, BRAND_NAMES, type BrandProvider } from '@/components/BrandIcon';
import LinkPageView from '@/components/LinkPageView';
import { uploadMedia } from '@/lib/mediaUpload';
import { shrinkImage } from '@/lib/contentBankMedia';
import { recentMedia, signPaths, type LibraryMedia } from '@/lib/contentBank';
import {
  BG_KINDS, BG_ALIVE, BG_VIDEO_MAX_BYTES, bgCss, LINK_PAGE_COOKIE, bgUsesMedia, BUTTON_SHAPES, canMove, BUTTON_STYLES, cleanAppearance, ctr, detectLink, embedFor, isShortSoundcloud, FONT_GROUPS, fontHref, FONTS, handleProblem, socialOf, LINK_BLOCK_LIMIT, linkWriteError, moveTo, normalizeHandle, resolveLook, THEMES,
  type ButtonShape, type ButtonStyle, type LinkAppearance, type FlipSide, type LinkBlock, type LinkBlockData, type LinkBlockKind, type LinkLatestPost, type LinkPage,
} from '@/lib/linkPage';
import {
  addBlock, cleanBlock, createPage, deleteBlock, listBlocks, listPages, listReleases, liveRelease, pageStats, releaseAction, restoreBlock, saveOrder, setBlockVisible, updateBlock, updatePage,
  type BlockDraft, type PageStats, type ReleaseInfo,
} from '@/lib/linkPageClient';
import { EditHistory } from '@/lib/editHistory';
import type { PlanKey } from '@/lib/billing/plans';
import { currentStyle, STYLES } from '@/lib/linkStyles';
import { BLUR, cleanBgFx, DESKTOP_BG_KINDS, OVERLAY, type BgDesktop } from '@/lib/linkBackground';
import { isParallaxBg } from '@/lib/linkParallax';
import { cleanPageMotion, EASES, ENTRANCES, INTENSITY, type PageMotion } from '@/lib/linkMotion';
import { BRAND_ICONS, cleanBlockStyle, isStylable, LUCIDE_ICONS, type BlockIcon, type BlockStyle, type Corners, type IconSide, type IconSize } from '@/lib/linkBlockStyle';
import { LUCIDE } from '@/components/linkBlocks/icons';
import { draftKey } from '@/lib/linkPageDoc';
import { cleanProfile, isBigHeader, isFormPage, pagePath, PROFILE_MAX, SHARE_MAX, SHARE_SIZE, type PageProfile } from '@/lib/linkProfile';
import { cleanFormButton, fieldMediaIds, formButtonLook, FORM_BUTTON_SHAPES, type FormButtonShape } from '@/lib/linkForms';
import { QR_KINDS, QR_MAX, QR_PAGE, QR_TEXT_MAX, qrOrder, qrUrlOf, type QrLook } from '@/lib/linkQr';
import { socialOf as socialOfUrl } from '@/lib/linkUrls';
import { badgeText, PROVIDER_NAMES, verifiedAccounts, type Identity } from '@/lib/linkVerify';
import { formatPrice, premiumMessage, readPremiumInfo, type PremiumInfo } from '@/lib/premiumHandles';
import { applyTemplate, templateFrom, TEMPLATE_MAX, type LinkTemplate } from '@/lib/linkTemplates';
import { deleteTemplate, galleryTemplates, oneTemplate, shareTemplate, workspaceTemplates } from '@/lib/linkTemplatesClient';
import { analyticsCsv, countryName, EMPTY_ANALYTICS, fillDays, readAnalytics, type Breakdown, type PageAnalytics } from '@/lib/linkAnalytics';
import LinkTemplatePreview from '@/components/LinkTemplatePreview';
import { BLOCK_EDITORS, BLOCK_ICONS } from '@/components/linkBlocks/editors';
import LinkGetPaid from '@/components/LinkGetPaid';
import LinkFormResponses, { PageFormResponses } from '@/components/LinkFormResponses';
import { BANNER_SLIDES_MAX, bannerSlides, BLOCK_KINDS, BLOCKS, blockSpot, blockSummary, blockTab as blockTabOf, clickTarget } from '@/lib/linkBlocks';
import { cellSize, cleanBlockLayout, cleanPageLayout, GRID_COLS, PHONE_COLS, resolveLayout, resolveShopLayout, ROW, type BlockHeight, type BlockWidth, type LayoutMode, type PageTab, type PhoneCols, type TabLayout } from '@/lib/linkLayout';
import { cleanTune, MATERIALS, PILL, TUNE, type DesignTokens, type Material, type TextAlign, type Tune } from '@/lib/linkDesign';
import { dropIndex, rowShift } from '@/lib/linkDrag';
import HoverPicker from '@/components/linkEditor/HoverPicker';

/** The rail's views; Design opens its pages one at a time (designSub). */
type View = 'content' | 'add' | 'shop' | 'socials' | 'header' | 'qr' | 'design' | 'motion' | 'insights' | 'settings';
/** The sections the rail opens in Profile link mode (components/Dock). */
const RAIL_VIEWS: View[] = ['content', 'shop', 'design', 'insights', 'settings'];
const railView = (v: string | null): View => (RAIL_VIEWS.includes(v as View) ? (v as View) : 'content');
/** The rail section a view sits under: Header, Socials and Add are the Page; Motion is Design. */
const railOf = (v: View): View => (RAIL_VIEWS.includes(v) ? v : v === 'motion' ? 'design' : 'content');
type DesignSub = 'theme' | 'wallpaper' | 'buttons' | 'text' | 'layout' | 'stickers' | 'footer';
type BlockTab = 'details' | 'style' | 'insights' | 'responses';
/** Inside the editor's panel, cards drop their own white box (the panel is the box). */
const FlatCards = createContext(false);
/** What the media picker is choosing for. */
type PickTarget = 'avatar' | 'block' | 'block2' | 'icon' | 'bg' | 'bgvideo' | 'bgdesktop' | 'cover' | 'item' | 'slide' | 'share' | 'question';
const VIDEO_CAP_MB = Math.round(BG_VIDEO_MAX_BYTES / 1024 / 1024);
const tooBig = () => new Error(`Videos must be under ${VIDEO_CAP_MB} MB. A short clip (10–30 seconds) works best; put longer ones on YouTube and add them as a player.`);

const KIND_LABEL = (kind: LinkBlockKind) => BLOCKS[kind].label;
/** A kind's label inside a sentence ("New flip card", but "New FAQ"). */
const kindInText = (kind: LinkBlockKind) => {
  const l = BLOCKS[kind].label;
  return l === l.toUpperCase() ? l : l.charAt(0).toLowerCase() + l.slice(1);
};
/** Page fields that are the page's content and look (undoable, published); the rest apply at once. */
const DESIGN_KEYS = new Set(['title', 'bio', 'avatar_media_id', 'theme', 'appearance', 'show_latest_posts', 'layout', 'profile']);
/** A block being added: not in the database until its form is valid. */
const isPending = (id: string | null | undefined) => !!id && id.startsWith('new:');

/** A titled card, the building block of every tab. */
function Card({ title, children, aside }: { title?: string; children: ReactNode; aside?: ReactNode }) {
  const flat = useContext(FlatCards);
  return (
    <section className={flat ? 'lp-flat-card' : 'rounded-3xl bg-card p-5'}>
      {title ? (
        <div className="mb-4 flex items-center gap-2">
          <h2 className="flex-1 font-display text-base font-extrabold tracking-tight">{title}</h2>
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Colour swatch + hex field. */
function ColorField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold text-soft">{label}</p>
      <div className="flex items-center gap-2">
        <label className="relative h-11 w-11 shrink-0 cursor-pointer overflow-hidden rounded-xl" style={{ background: value }} htmlFor={`${id}-pick`}>
          <input id={`${id}-pick`} type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label={label} />
        </label>
        <input
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => (/^#[0-9a-f]{6}$/i.test(text) ? onChange(text) : setText(value))}
          className="h-11 w-36 rounded-xl bg-surface px-3 font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
          aria-label={`${label} (hex)`}
        />
      </div>
    </div>
  );
}

/**
 * Link page editor: Links (paste, drag to reorder, edit in place),
 * Appearance (profile, themes, background, buttons, font), Analytics and
 * Settings, with a live phone preview on the right.
 */
export default function LinkPageEditor({
  workspaceId,
  initialPages,
  initialPageId,
  initialBlocks,
  plan,
  pageLimit,
  statsDays,
  canHideBranding,
  fullAnalytics = false,
  canShop = true,
  siteUrl,
}: {
  workspaceId: string;
  initialPages: LinkPage[];
  /** The page to open (the route picks it); missing = the first. */
  initialPageId?: string | null;
  initialBlocks: LinkBlock[];
  /** Gates the reserved three-character names (Ultimate) in this editor. */
  plan: PlanKey;
  pageLimit: number | null;
  statsDays: number;
  canHideBranding: boolean;
  /** The full analytics dashboard: visitors, sources, countries, devices, ranges, CSV (Ultimate only for now). */
  fullAnalytics?: boolean;
  /** Selling (products, priced collections, the Shop page) is on paid plans and trials. */
  canShop?: boolean;
  siteUrl: string;
}) {
  const [pages, setPages] = useState<LinkPage[]>(() => initialPages.map((p) => ({ ...p, appearance: p.appearance ?? {} })));
  const [pageId, setPageId] = useState<string | null>(initialPageId ?? initialPages[0]?.id ?? null);
  const [blocks, setBlocks] = useState<LinkBlock[]>(() => initialBlocks.slice().sort((a, b) => a.position - b.position));
  /** The page's two zones: the icon row (one merged block in the list) and the body. */
  const socials = blocks.filter((b) => BLOCKS[b.kind].zone === 'icons');
  const bodyBlocks = blocks.filter((b) => BLOCKS[b.kind].zone !== 'icons');
  // The rail's Profile link mode opens a section by address (?view=insights);
  // switching sections here writes it back, so the rail lights the right one.
  const search = useSearchParams();
  const urlView = railView(search.get('view'));
  const [view, setView] = useState<View>(urlView);
  useEffect(() => {
    // A rail click: open that section, unless the view already sits under it.
    if (railOf(view) !== urlView) setView(urlView);
    // Only when the address changes (a rail click), not on every view change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlView]);
  useEffect(() => {
    const rail = railOf(view);
    // Other parameters (?template=, ?handle=) are read and cleared by their own effects.
    const q = new URLSearchParams(window.location.search);
    if (pageId) q.set('page', pageId);
    else q.delete('page');
    if (rail !== 'content') q.set('view', rail);
    else q.delete('view');
    const next = `/link-page/edit${q.size ? `?${q}` : ''}`;
    if (window.location.pathname + window.location.search !== next) window.history.replaceState(null, '', next);
    // The rail's links carry no page: remember this one for them.
    if (pageId) document.cookie = `${LINK_PAGE_COOKIE}=${pageId}; path=/; max-age=31536000; samesite=lax`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, pageId]);
  const [designSub, setDesignSub] = useState<DesignSub | null>(null);
  const [blockTab, setBlockTab] = useState<BlockTab>('details');
  /** Phones show the panel or the preview. */
  const [mobilePreview, setMobilePreview] = useState(false);
  /** The social icon being dragged in the merged Social panel. */
  const [socialDrag, setSocialDrag] = useState<{
    id: string; from: number; over: number; w: number;
    offX: number; offY: number; x: number; y: number;
    step: number; tops: number[]; heights: number[];
  } | null>(null);
  const [addCat, setAddCat] = useState<CatalogCategory | 'all'>('suggested');
  const closeAdd = useCallback(() => setView('content'), []);
  /** The sticker showing its resize/rotate handle, if one is picked. */
  const [selectedSticker, setSelectedSticker] = useState<number | null>(null);
  /** GIPHY stickers: trending first, then whatever the box searches for. */
  const [gifQuery, setGifQuery] = useState('');
  const [gifResults, setGifResults] = useState<{ id: string; url: string; preview: string; title: string }[]>([]);
  const [gifBusy, setGifBusy] = useState(false);
  const [gifError, setGifError] = useState<string | null>(null);
  useEffect(() => {
    if (designSub !== 'stickers') return;
    let dead = false;
    const t = setTimeout(() => {
      void (async () => {
        setGifBusy(true);
        setGifError(null);
        try {
          const { data, error } = await (await sb()).functions.invoke('giphy', { body: { q: gifQuery.trim() } });
          if (dead) return;
          if (error) throw new Error(error.message);
          const body = data as { stickers?: typeof gifResults; error?: string };
          if (body?.error) setGifError(body.error);
          setGifResults(body?.stickers ?? []);
        } catch (e) {
          if (dead) return;
          setGifResults([]);
          setGifError(e instanceof Error ? e.message : 'Could not load GIPHY.');
        } finally {
          if (!dead) setGifBusy(false);
        }
      })();
    }, gifQuery ? 350 : 0);
    return () => { dead = true; clearTimeout(t); };
    // sb is a stable loader; the query and the open panel decide the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gifQuery, designSub]);
  /** "Added ..." across the top after a block joins the page. */
  const [toast, setToast] = useState<string | null>(null);
  /** The "selling is on paid plans" note, shown instead of adding a shop block on Free. */
  const [shopLock, setShopLock] = useState(false);
  const clearToast = useCallback(() => setToast(null), []);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const page = pages.find((p) => p.id === pageId) ?? null;
  const sb = async () => (await import('@/lib/supabase/client')).createClient();
  const host = siteUrl.replace(/^https?:\/\//, '');

  async function act(fn: () => Promise<void>) {
    setErr(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------------------------------------ images */
  const [images, setImages] = useState<Record<string, string>>({});
  const [library, setLibrary] = useState<LibraryMedia[] | null>(null);
  const [pickFor, setPickFor] = useState<PickTarget | null>(null);
  /** Which product in a collection the picker is choosing a photo for. */
  const pickItem = useRef(0);
  /** Which slide of a sliding banner the picker is choosing a picture for (one past the last adds a slide). */
  const pickSlide = useRef(0);
  /** Which form question the picker is choosing a picture or clip for. */
  const pickQuestion = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  /** The Add panel's "Upload from device" input (a new photo block). */
  const addPhotoRef = useRef<HTMLInputElement>(null);
  const signIds = async (list: { id: string; thumb_path: string | null; storage_path: string }[], full = false) => {
    const need = list.filter((m) => !images[m.id]);
    if (!need.length) return;
    // Look each one up by the same path it was signed under: a photo block
    // signs the full file even when it has a thumbnail.
    const pathOf = (m: (typeof need)[number]) => (full ? m.storage_path : m.thumb_path || m.storage_path);
    const got = await signPaths(await sb(), need.map(pathOf)).catch(() => new Map<string, string>());
    const next: Record<string, string> = {};
    need.forEach((m) => {
      const u = got.get(pathOf(m));
      if (u) next[m.id] = u;
    });
    if (Object.keys(next).length) setImages((x) => ({ ...x, ...next }));
  };
  useEffect(() => {
    // Form questions' pictures show the width of the form, like photo blocks.
    const questionPics = blocks.flatMap((b) => (b.kind === 'form' ? fieldMediaIds(b.data?.fields).images : []));
    const slidePics = blocks.flatMap((b) => bannerSlides(b).map((sl) => sl.media_id));
    const fullIds = new Set([...blocks.filter((b) => b.kind === 'image' && b.media_id).map((b) => b.media_id!), ...questionPics, ...slidePics]);
    const ids = [
      page?.avatar_media_id,
      ...questionPics,
      ...slidePics,
      ...blocks.flatMap((b) => [b.media_id, b.media2_id, b.style?.icon?.kind === 'image' ? b.style.icon.media_id : null, b.data?.icon_media_id ?? null, ...(b.data?.items ?? []).map((it) => it.media_id)]),
    ].filter((x): x is string => !!x && !images[x]);
    if (!ids.length) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('id,thumb_path,storage_path').eq('workspace_id', workspaceId).in('id', ids);
      const rows = (data ?? []) as { id: string; thumb_path: string | null; storage_path: string }[];
      // A photo block shows large, so sign its file, not the thumbnail.
      await Promise.all([
        signIds(rows.filter((m) => !fullIds.has(m.id))),
        signIds(rows.filter((m) => fullIds.has(m.id)), true),
      ]);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.avatar_media_id, blocks]);
  // The background picture or clip, signed full size (thumbnails look blurry
  // stretched over a whole phone screen), under its own key like the public
  // page; a clip's still frame as poster:<id>.
  const bgLook = page ? resolveLook(page.theme, page.appearance) : null;
  const bgMediaId = bgLook ? bgLook.bgImageId ?? bgLook.bgVideoId : null;
  useEffect(() => {
    if (!bgMediaId || images[`bg:${bgMediaId}`]) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('storage_path,thumb_path,kind').eq('workspace_id', workspaceId).eq('id', bgMediaId).maybeSingle();
      const row = data as { storage_path: string; thumb_path: string | null; kind: string } | null;
      if (!row) return;
      const poster = row.kind === 'video' ? row.thumb_path : null;
      const urls = await signPaths(c, [row.storage_path, poster ?? '']).catch(() => new Map<string, string>());
      const url = urls.get(row.storage_path);
      const posterUrl = poster ? urls.get(poster) : undefined;
      setImages((x) => ({ ...x, ...(url ? { [`bg:${bgMediaId}`]: url } : {}), ...(posterUrl ? { [`poster:${bgMediaId}`]: posterUrl } : {}) }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bgMediaId]);
  const deskMediaId = page?.appearance.bgDesktop?.kind === 'image' ? page.appearance.bgDesktop.media_id ?? null : null;
  useEffect(() => {
    if (!deskMediaId || images[`bgd:${deskMediaId}`]) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('storage_path').eq('workspace_id', workspaceId).eq('id', deskMediaId).maybeSingle();
      const path = (data as { storage_path: string } | null)?.storage_path;
      if (!path) return;
      const url = (await signPaths(c, [path]).catch(() => new Map<string, string>())).get(path);
      if (url) setImages((x) => ({ ...x, [`bgd:${deskMediaId}`]: url }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deskMediaId]);
  // The cover (lib/linkProfile), signed full size like the public page; a clip's still frame as poster:<id>.
  const coverId = page ? cleanProfile(page.profile).cover?.media_id ?? null : null;
  useEffect(() => {
    if (!coverId || images[`cover:${coverId}`]) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('storage_path,thumb_path,kind').eq('workspace_id', workspaceId).eq('id', coverId).maybeSingle();
      const row = data as { storage_path: string; thumb_path: string | null; kind: string } | null;
      if (!row) return;
      const poster = row.kind === 'video' ? row.thumb_path : null;
      const urls = await signPaths(c, [row.storage_path, poster ?? '']).catch(() => new Map<string, string>());
      const url = urls.get(row.storage_path);
      const posterUrl = poster ? urls.get(poster) : undefined;
      setImages((x) => ({ ...x, ...(url ? { [`cover:${coverId}`]: url } : {}), ...(posterUrl ? { [`poster:${coverId}`]: posterUrl } : {}) }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coverId]);
  // The share preview's picture (p229), signed full size as og:<id>, like the public page's metadata.
  const shareMediaId = page ? cleanProfile(page.profile).share?.media_id ?? null : null;
  useEffect(() => {
    if (!shareMediaId || images[`og:${shareMediaId}`]) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('storage_path').eq('workspace_id', workspaceId).eq('id', shareMediaId).maybeSingle();
      const path = (data as { storage_path: string } | null)?.storage_path;
      if (!path) return;
      const url = (await signPaths(c, [path]).catch(() => new Map<string, string>())).get(path);
      if (url) setImages((x) => ({ ...x, [`og:${shareMediaId}`]: url }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareMediaId]);
  // A hero, poster or blob header shows the profile picture large: signed full size as avatar:<id>, like the public page.
  const bigAvatarId = page && isBigHeader(cleanProfile(page.profile).header) ? page.avatar_media_id ?? null : null;
  useEffect(() => {
    if (!bigAvatarId || images[`avatar:${bigAvatarId}`]) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('storage_path').eq('workspace_id', workspaceId).eq('id', bigAvatarId).maybeSingle();
      const path = (data as { storage_path: string } | null)?.storage_path;
      if (!path) return;
      const url = (await signPaths(c, [path]).catch(() => new Map<string, string>())).get(path);
      if (url) setImages((x) => ({ ...x, [`avatar:${bigAvatarId}`]: url }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bigAvatarId]);
  const openPicker = (target: PickTarget) =>
    act(async () => {
      setPickFor(target);
      setLibrary(null);
      // A cover can be a picture or a clip.
      const clip = target === 'bgvideo' || (target === 'block' && draftRef.current?.kind === 'video');
      const either = target === 'cover' || target === 'question';
      const want = (kind: string) => (either ? kind === 'image' || kind === 'video' : kind === (clip ? 'video' : 'image'));
      const list = (await recentMedia(await sb(), workspaceId, clip || either ? 40 : 18)).filter((m) => want(m.kind));
      setLibrary(list);
      await signIds(list);
    });
  // The list of pages opens a page on its picture (?picture=1): the Header section with the picker open.
  useEffect(() => {
    if (search.get('picture') !== '1' || !page) return;
    const q = new URLSearchParams(window.location.search);
    q.delete('picture');
    window.history.replaceState(null, '', `/link-page/edit${q.size ? `?${q}` : ''}`);
    setView('header');
    void openPicker('avatar');
    // Once the section is drawn: the picture sits below the header layouts.
    const t = setTimeout(() => document.getElementById('lp-picture')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const closePicker = () => {
    setPickFor(null);
    setLibrary(null);
  };
  const usePicked = (mediaId: string, bytes?: number | null, kind?: string) => {
    if ((pickFor === 'bgvideo' || pickingClip || ((pickFor === 'cover' || pickFor === 'question') && kind === 'video')) && bytes && bytes > BG_VIDEO_MAX_BYTES) return setErr(tooBig().message);
    if (pickFor === 'cover' && page) {
      // A cover is the Banner layout: it takes the place of a hero, poster or blob header.
      const header = cleanProfile(page.profile).header === 'side' ? 'side' : undefined;
      void savePage({ profile: cleanProfile({ ...page.profile, header, cover: { kind: kind === 'video' ? 'video' : 'image', media_id: mediaId } }) });
    }
    if (pickFor === 'avatar') void savePage({ avatar_media_id: mediaId });
    if (pickFor === 'share' && page) void savePage({ profile: cleanProfile({ ...page.profile, share: { ...cleanProfile(page.profile).share, media_id: mediaId } }) });
    if (pickFor === 'block') {
      // A photo block keeps the picture's shape so it can reserve its space.
      const cur = draftRef.current;
      if (cur?.kind === 'image' || cur?.kind === 'form') {
        const picked = library?.find((m) => m.id === mediaId);
        const dims = picked?.width && picked.height ? { media_width: picked.width, media_height: picked.height } : {};
        editDraft({ media_id: mediaId, data: { ...cur.data, ...dims } });
      } else {
        editDraft({ media_id: mediaId });
      }
    }
    if (pickFor === 'block2') editDraft({ media2_id: mediaId });
    // A form question's picture or clip.
    if (pickFor === 'question' && draftRef.current?.kind === 'form') {
      const d = draftRef.current.data ?? {};
      const media = { id: mediaId, kind: kind === 'video' ? ('video' as const) : ('image' as const) };
      editDraft({ data: { ...d, fields: (d.fields ?? []).map((f, j) => (j === pickQuestion.current ? { ...f, media } : f)) } });
    }
    // A product's photo inside a collection.
    if (pickFor === 'item' && draftRef.current) {
      const d = draftRef.current.data ?? {};
      editDraft({ data: { ...d, items: (d.items ?? []).map((x, j) => (j === pickItem.current ? { ...x, media_id: mediaId } : x)) } });
    }
    // A picture in a sliding banner: a new slide, or another picture for one that's there.
    if (pickFor === 'slide' && draftRef.current?.kind === 'banner') {
      const d = draftRef.current.data ?? {};
      const slides = d.slides ?? [];
      const at = pickSlide.current;
      editDraft({ data: { ...d, slides: at < slides.length ? slides.map((x, j) => (j === at ? { ...x, media_id: mediaId } : x)) : [...slides, { media_id: mediaId }].slice(0, BANNER_SLIDES_MAX) } });
    }
    if (pickFor === 'icon') {
      const curDraft = draftRef.current;
      if (curDraft?.kind === 'social') {
        editDraft({ data: { ...(curDraft.data ?? {}), icon: 'custom', icon_media_id: mediaId } });
      } else {
        const cur = curDraft?.style?.icon;
        editStyle({ icon: { kind: 'image', media_id: mediaId, side: cur?.side, size: cur?.size } });
      }
    }
    if (pickFor === 'bg' && page) {
      const r = resolveLook(page.theme, page.appearance);
      void savePage({ appearance: cleanAppearance({ ...page.appearance, bg: { kind: 'image', color: r.bgColor, media_id: mediaId, motion: page.appearance.bg?.motion } }) });
    }
    if (pickFor === 'bgdesktop' && page) {
      const cur = page.appearance.bgDesktop;
      void savePage({ appearance: cleanAppearance({ ...page.appearance, bgDesktop: { kind: 'image', color: cur?.color ?? resolveLook(page.theme, page.appearance).bgColor, media_id: mediaId } }) });
    }
    if (pickFor === 'bgvideo' && page) {
      const r = resolveLook(page.theme, page.appearance);
      // Glass buttons let the clip show through; only when the user hasn't picked a style.
      const button = page.appearance.button?.style ? page.appearance.button : { ...page.appearance.button, style: 'glass' as const };
      void savePage({ appearance: cleanAppearance({ ...page.appearance, button, bg: { kind: 'video', color: r.bgColor, media_id: mediaId } }) });
    }
    closePicker();
  };
  const onUpload = (files: FileList | null) => {
    const file = files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    void act(async () => {
      if (pickFor === 'bgvideo' || pickingClip || ((pickFor === 'cover' || pickFor === 'question') && file.type.startsWith('video/'))) {
        if (!file.type.startsWith('video/')) throw new Error('Pick a video file.');
        if (file.size > BG_VIDEO_MAX_BYTES) throw tooBig();
        const up = await uploadMedia(await sb(), workspaceId, file, 'video', undefined, undefined, { videoPoster: true });
        usePicked(up.mediaId, file.size, 'video');
        return;
      }
      if (!file.type.startsWith('image/')) throw new Error('Pick an image file.');
      const { file: small } = await shrinkImage(file);
      const up = await uploadMedia(await sb(), workspaceId, small, 'image');
      await signIds([{ id: up.mediaId, thumb_path: up.thumbPath, storage_path: up.storagePath }]);
      usePicked(up.mediaId, undefined, 'image');
    });
  };

  /** Upload a photo from the device and put it straight on the page as a new block. */
  const addPhoto = (files: FileList | null) => {
    const file = files?.[0];
    if (addPhotoRef.current) addPhotoRef.current.value = '';
    if (!file || !page) return;
    void act(async () => {
      if (!file.type.startsWith('image/')) throw new Error('Pick an image file.');
      if (blocksRef.current.length >= LINK_BLOCK_LIMIT) throw capError();
      const { file: small } = await shrinkImage(file);
      const up = await uploadMedia(await sb(), workspaceId, small, 'image');
      await signIds([{ id: up.mediaId, thumb_path: up.thumbPath, storage_path: up.storagePath }], true);
      const b: LinkBlock = {
        id: `new:${Date.now()}`, page_id: page.id, position: blocksRef.current.length, kind: 'image',
        title: '', subtitle: '', url: '', price: '', media_id: up.mediaId, media2_id: null,
        data: up.width && up.height ? { media_width: up.width, media_height: up.height } : {},
        visible: true,
      };
      select(b);
      setView('content');
      setMobilePreview(false);
      await saveDraft(b);
      setToast('Added a photo to your draft');
    });
  };

  /* -------------------------------------------------------------- page */
  const [claim, setClaim] = useState('');
  const claimProblem = claim ? handleProblem(claim, plan) : null;
  const createFirst = () =>
    act(async () => {
      const h = normalizeHandle(claim);
      const problem = handleProblem(h, plan);
      if (problem) throw new Error(problem);
      const p = await createPage(await sb(), workspaceId, h, '', pageLimit);
      setPages((l) => [...l, { ...p, appearance: p.appearance ?? {} }]);
      setPageId(p.id);
      setBlocks([]);
      setClaim('');
    });
  // Page saves: the change shows at once, the network call follows. Style
  // changes wait a moment so a colour drag is one save, not fifty, and only
  // the newest reply may touch the screen (an older, slower one never undoes
  // a newer change).
  type PagePatch = Partial<Omit<LinkPage, 'id'>>;
  const pending = useRef<{ id: string; patch: PagePatch; before: LinkPage } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeq = useRef(0);
  const flushSave = async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const job = pending.current;
    pending.current = null;
    if (!job) return;
    const mine = ++saveSeq.current;
    try {
      const saved = await updatePage(await sb(), workspaceId, job.id, job.patch);
      if (mine === saveSeq.current && !pending.current) {
        setPages((l) => l.map((p) => (p.id === saved.id ? { ...saved, appearance: saved.appearance ?? {} } : p)));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong. Try again.');
      if (mine === saveSeq.current && !pending.current) setPages((l) => l.map((p) => (p.id === job.id ? job.before : p)));
    }
  };
  const savePage = (patch: PagePatch, wait = 0, record = true): Promise<void> => {
    if (!page) return Promise.resolve();
    setErr(null);
    // Content and look are undoable; the address, visibility and footer apply at once.
    const keys = Object.keys(patch);
    if (record && keys.length && keys.every((k) => DESIGN_KEYS.has(k))) {
      const before = Object.fromEntries(keys.map((k) => [k, (page as unknown as Record<string, unknown>)[k]])) as PagePatch;
      // Quick changes merge only when they touch the same part of the design
      // (one slider dragged), so two different controls stay two undo steps.
      const parts = (a?: Record<string, unknown>, b?: Record<string, unknown>) =>
        [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((k) => JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])).sort();
      const what = keys.includes('appearance') && !keys.includes('theme')
        ? `appearance:${parts(page.appearance as Record<string, unknown>, patch.appearance as Record<string, unknown>).join()}`
        : [...keys].sort().join();
      historyRef.current?.push({
        label: keys.includes('theme') ? 'Change theme' : keys.includes('appearance') ? 'Change the design' : keys.includes('layout') ? 'Change the layout' : 'Edit profile',
        key: `page:${what}`,
        undo: () => savePageRef.current(before, 0, false),
        redo: () => savePageRef.current(patch, 0, false),
      });
    }
    if (pending.current && pending.current.id !== page.id) void flushSave();
    pending.current = pending.current
      ? { ...pending.current, patch: { ...pending.current.patch, ...patch } }
      : { id: page.id, patch, before: page };
    setPages((l) => l.map((p) => (p.id === page.id ? { ...p, ...patch } : p)));
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (wait > 0) {
      saveTimer.current = setTimeout(() => void flushSave(), wait);
      return Promise.resolve();
    }
    return flushSave();
  };
  const savePageRef = useRef(savePage);
  savePageRef.current = savePage;
  // Leaving the editor mid-wait still saves the last change.
  const flushRef = useRef(flushSave);
  flushRef.current = flushSave;
  useEffect(() => () => void flushRef.current(), []);
  const look = page ? page.appearance : {};
  const setLook = (patch: LinkAppearance) => {
    // Changing the background's type or colour keeps the "move with the phone" choice.
    const bg = patch.bg && patch.bg.motion === undefined && look.bg?.motion !== undefined ? { ...patch.bg, motion: look.bg.motion } : patch.bg;
    void savePage({ appearance: cleanAppearance({ ...look, ...patch, ...(bg ? { bg } : {}) }) }, 400);
  };
  /** Patch the fine-tune values; an undefined value clears that override. */
  const setTune = (patch: Partial<Tune>) => {
    const next: Record<string, unknown> = { ...(look.tune ?? {}), ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
    setLook({ tune: Object.keys(next).length ? (next as Tune) : undefined });
  };
  const resolved = page ? resolveLook(page.theme, page.appearance) : null;

  /* ------------------------------------------------- draft & publish */
  // Edits change the draft; visitors see the latest release until Publish (p186).
  const [live, setLive] = useState<{ key: string; version: number } | null>(null);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [releases, setReleases] = useState<ReleaseInfo[] | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Other notices (delete, template applied, payment) fade after a few seconds
  // instead of sitting above the editor until the next one.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);
  const loadLive = async (id: string) => {
    const rel = await liveRelease(await sb(), id).catch(() => null);
    setLive(rel ? { key: draftKey(rel.page, rel.blocks), version: rel.version } : null);
    setLiveLoaded(true);
  };
  useEffect(() => {
    if (!pageId) return;
    setLiveLoaded(false);
    setReleases(null);
    setVersionsOpen(false);
    void loadLive(pageId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);
  const dirty = !!page && liveLoaded && (!live || draftKey(page, blocks) !== live.key);
  /** Reload the draft from the database (after discard or restore replaced it). */
  const reloadDraft = async (id: string) => {
    const c = await sb();
    const [ps, bs] = await Promise.all([listPages(c, workspaceId), listBlocks(c, workspaceId, id)]);
    setPages(ps.map((p) => ({ ...p, appearance: p.appearance ?? {} })));
    setBlocks(bs.sort((a, b) => a.position - b.position));
    // The draft was replaced wholesale: what could be undone no longer applies.
    select(null);
    historyRef.current?.clear();
  };
  // No message after publish / discard / restore: the toolbar's status
  // ("Everything is live", "Version N") already says what happened.
  const afterRelease = async (id: string) => {
    await loadLive(id);
    if (versionsOpen) setReleases(await listReleases(await sb(), id).catch(() => []));
  };
  const publish = () =>
    act(async () => {
      if (!page) return;
      await flushSave();
      await releaseAction(page.id, 'publish');
      await afterRelease(page.id);
    });
  const discard = () => {
    if (!page || !window.confirm('Discard your unpublished changes? The page goes back to what visitors see now.')) return;
    void act(async () => {
      await flushSave();
      await releaseAction(page.id, 'discard');
      await reloadDraft(page.id);
      await afterRelease(page.id);
    });
  };
  const restore = (version: number) => {
    if (!page || !window.confirm(`Put version ${version} live again? It replaces your draft${dirty ? ', including unpublished changes' : ''}.`)) return;
    void act(async () => {
      await flushSave();
      await releaseAction(page.id, 'restore', version);
      await reloadDraft(page.id);
      await afterRelease(page.id);
    });
  };
  const toggleVersions = () =>
    act(async () => {
      if (!page) return;
      const open = !versionsOpen;
      setVersionsOpen(open);
      if (open) setReleases(await listReleases(await sb(), page.id).catch(() => []));
    });

  const [title, setTitle] = useState(page?.title ?? '');
  const [bio, setBio] = useState(page?.bio ?? '');
  const [handle, setHandle] = useState(page?.handle ?? '');
  const [headline, setHeadline] = useState(page?.profile?.headline ?? '');
  const [place, setPlace] = useState(page?.profile?.location ?? '');
  const [shareTitle, setShareTitle] = useState(page?.profile?.share?.title ?? '');
  const [shareDesc, setShareDesc] = useState(page?.profile?.share?.desc ?? '');
  useEffect(() => {
    setTitle(page?.title ?? '');
    setBio(page?.bio ?? '');
    setHandle(page?.handle ?? '');
    setHeadline(page?.profile?.headline ?? '');
    setPlace(page?.profile?.location ?? '');
    setShareTitle(page?.profile?.share?.title ?? '');
    setShareDesc(page?.profile?.share?.desc ?? '');
  }, [page?.id, page?.title, page?.bio, page?.handle, page?.profile?.headline, page?.profile?.location, page?.profile?.share?.title, page?.profile?.share?.desc]);
  /* The verified-owner badge (lib/linkVerify, p193): the plan and the checked accounts. */
  const [badgeStatus, setBadgeStatus] = useState<{ paid: boolean; accounts: Identity[] } | null>(null);
  const [badgeChecking, setBadgeChecking] = useState(false);
  const loadBadge = async (id: string) => {
    const { data, error } = await (await sb()).rpc('link_badge_status', { p_page_id: id });
    if (error || !data) return setBadgeStatus(null);
    const d = data as { paid?: boolean; accounts?: Identity[] };
    setBadgeStatus({ paid: !!d.paid, accounts: Array.isArray(d.accounts) ? d.accounts : [] });
  };
  useEffect(() => {
    if (page?.id) void loadBadge(page.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.id]);
  /**
   * Ask the worker to check the accounts again, then look twice while it does.
   * Not through act(): the rest of the editor stays usable meanwhile.
   */
  const recheckBadge = async () => {
    if (!page || badgeChecking) return;
    const id = page.id;
    setErr(null);
    setBadgeChecking(true);
    try {
      const r = await fetch('/api/channels/sync', { method: 'POST' });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? 'Couldn’t start the check. Try again.');
      for (const wait of [5000, 15000]) {
        await new Promise((res) => setTimeout(res, wait));
        await loadBadge(id);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t start the check. Try again.');
    } finally {
      setBadgeChecking(false);
    }
  };
  /** Change the profile header (lib/linkProfile); undefined removes a field. */
  const setProfile = (patch: Partial<PageProfile>) => {
    if (!page) return;
    const next = cleanProfile({ ...page.profile, ...patch });
    if (JSON.stringify(next) !== JSON.stringify(cleanProfile(page.profile))) void savePage({ profile: next });
  };
  const saveField = (patch: Partial<Pick<LinkPage, 'title' | 'bio'>>) => {
    if (!page) return;
    const changed = Object.entries(patch).some(([k, v]) => (page as unknown as Record<string, unknown>)[k] !== v);
    if (changed) void savePage(patch);
  };
  /* Templates (lib/linkTemplates, p195): the gallery, applying one, sharing this page's look. */
  const [gallery, setGallery] = useState<LinkTemplate[] | null>(null);
  const [mine, setMine] = useState<(LinkTemplate & { hidden: boolean })[]>([]);
  const [sharing, setSharing] = useState(false);
  const loadTemplates = async () => {
    const c = await sb();
    const [g, m] = await Promise.all([galleryTemplates(c, 12).catch(() => []), workspaceTemplates(c, workspaceId).catch(() => [])]);
    setGallery(g);
    setMine(m);
  };
  useEffect(() => {
    void loadTemplates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);
  /** One undoable edit: theme, appearance, layout and the header's arrangement. */
  const startFromTemplate = (t: LinkTemplate) => {
    if (!page) return;
    void savePage(applyTemplate(page, t.doc));
    void (async () => (await sb()).rpc('link_template_used', { p_id: t.id }))();
    setNotice(`Applied “${t.name}”. Your words, links and pictures stay; Undo brings your old look back.`);
  };
  // From the public gallery: /link-page?template=<id>.
  const templateAsked = useRef(false);
  useEffect(() => {
    if (!page || templateAsked.current) return;
    const id = new URLSearchParams(window.location.search).get('template');
    if (!id) return;
    templateAsked.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    void (async () => {
      const t = await oneTemplate(await sb(), id).catch(() => null);
      if (t) startFromTemplate(t);
      else setErr('That template isn’t available any more.');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.id]);
  const shareLook = (input: { name: string; description: string; credit: boolean }) =>
    act(async () => {
      if (!page) return;
      setSharing(true);
      try {
        const c = await sb();
        await shareTemplate(c, { workspaceId, name: input.name, description: input.description, authorHandle: input.credit ? page.handle : null, doc: templateFrom(page) });
        await loadTemplates();
        setNotice(`Shared “${input.name.trim()}”. Anyone can start from it now.`);
      } finally {
        setSharing(false);
      }
    });
  const removeTemplate = (t: LinkTemplate) =>
    act(async () => {
      if (!window.confirm(`Delete the template “${t.name}”? Pages that used it keep their look.`)) return;
      await deleteTemplate(await sb(), t.id);
      await loadTemplates();
    });

  /* Premium handles (lib/premiumHandles, p194): Sosial sells some handles. */
  const [premium, setPremium] = useState<PremiumInfo | null>(null);
  const [buying, setBuying] = useState(false);
  useEffect(() => {
    const h = normalizeHandle(handle);
    if (!page || h === page.handle || handleProblem(h)) return setPremium(null);
    let gone = false;
    const t = setTimeout(async () => {
      const { data } = await (await sb()).rpc('premium_handle_info', { p_handle: h, p_workspace: workspaceId });
      if (!gone) setPremium(readPremiumInfo(data));
    }, 350);
    return () => {
      gone = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, page?.handle, workspaceId]);
  const buyHandle = async () => {
    if (!page || !premium || buying) return;
    setErr(null);
    setBuying(true);
    try {
      const r = await fetch('/api/handles/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: premium.handle, page_id: page.id }) });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !j.url) throw new Error(j.error ?? 'Couldn’t open the checkout. Try again.');
      window.location.href = j.url;
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t open the checkout. Try again.');
      setBuying(false);
    }
  };
  // Back from the checkout: the webhook moves the page to the new handle a moment later.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('handle');
    if (q !== 'bought' && q !== 'cancelled') return;
    window.history.replaceState(null, '', window.location.pathname);
    if (q === 'cancelled') return setNotice('Checkout cancelled. The handle wasn’t bought.');
    setNotice('Payment received. Your page is moving to its new handle…');
    const t = setTimeout(() => {
      void (async () => {
        const ps = await listPages(await sb(), workspaceId).catch(() => null);
        if (ps) setPages(ps.map((x) => ({ ...x, appearance: x.appearance ?? {} })));
        setNotice('Payment received. The handle is yours.');
      })();
    }, 4000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const saveHandle = () => {
    if (!page) return;
    const h = normalizeHandle(handle);
    if (h === page.handle) return;
    const problem = handleProblem(h, plan);
    if (problem) return setErr(problem);
    // A premium handle that isn't this workspace's: the box below offers it instead.
    if (premium && premium.handle === h && premium.state !== 'yours') return;
    void savePage({ handle: h });
  };
  const switchPage = (id: string) =>
    act(async () => {
      select(null);
      setBlocks((await listBlocks(await sb(), workspaceId, id)).sort((a, b) => a.position - b.position));
      setPageId(id);
      historyRef.current?.clear();
    });

  /* ------------------------------------------- blocks: the workspace */
  // Click a block (on the canvas or in Layers) to edit it on the right;
  // nothing selected = the page's design. Every change is saved to the draft
  // as it's made (published only with Publish) and can be undone.
  const [, bumpHistory] = useReducer((n: number) => n + 1, 0);
  const historyRef = useRef<EditHistory | null>(null);
  if (!historyRef.current) historyRef.current = new EditHistory(100, 1200, undefined, bumpHistory);
  const history = historyRef.current;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<LinkBlock | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');
  /** Bumped by Play: remounts the canvas page so its entrance animation runs again. */
  const [replay, setReplay] = useState(0);
  const draftRef = useRef<LinkBlock | null>(null);
  draftRef.current = draft;
  /** The picker is choosing a video block's clip. */
  const pickingClip = pickFor === 'block' && draft?.kind === 'video';
  // Video blocks: the clip full size (clip:<id>) and its still frame, like the public page.
  const clipIds = [...new Set([...blocks, ...(draft ? [draft] : [])].flatMap((b) => (b.kind === 'video' && b.media_id ? [b.media_id] : b.kind === 'form' ? fieldMediaIds(b.data?.fields).videos : [])))];
  const clipKey = clipIds.filter((x) => !images[`clip:${x}`]).join();
  useEffect(() => {
    if (!clipKey) return;
    void (async () => {
      const c = await sb();
      const { data } = await c.from('media_assets').select('id,storage_path,thumb_path').eq('workspace_id', workspaceId).in('id', clipKey.split(','));
      const rows = (data ?? []) as { id: string; storage_path: string; thumb_path: string | null }[];
      if (!rows.length) return;
      const urls = await signPaths(c, rows.flatMap((r) => [r.storage_path, r.thumb_path ?? ''])).catch(() => new Map<string, string>());
      const next: Record<string, string> = {};
      for (const r of rows) {
        const url = urls.get(r.storage_path);
        const poster = r.thumb_path ? urls.get(r.thumb_path) : undefined;
        if (url) next[`clip:${r.id}`] = url;
        if (poster) next[`poster:${r.id}`] = poster;
      }
      setImages((x) => ({ ...x, ...next }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipKey]);
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  /** A pending block's real id once it's been added (its form keeps the temporary one meanwhile). */
  const addedAs = useRef(new Map<string, string>());
  const toDraft = (b: LinkBlock): BlockDraft => ({
    kind: b.kind, title: b.title, subtitle: b.subtitle, url: b.url, price: b.price, media_id: b.media_id, media2_id: b.media2_id, data: b.data,
    layout: b.layout ?? {},
    style: b.style ?? {},
  });
  const pageLayout = resolveLayout(page?.layout);
  const shopPageLayout = resolveShopLayout(page?.layout);
  const blockName = (b: LinkBlock) => b.title || (isPending(b.id) ? '' : b.url) || b.data?.email || KIND_LABEL(b.kind);
  const sorted = (l: LinkBlock[]) => l.slice().sort((a, b) => a.position - b.position);

  /** Undo/redo: put a block's fields back, keeping an open form in step. */
  const applyBlock = async (row: LinkBlock) => {
    const saved = await updateBlock(await sb(), workspaceId, row.id, toDraft(row));
    setBlocks((l) => l.map((x) => (x.id === saved.id ? { ...saved, position: x.position } : x)));
    if (draftRef.current?.id === saved.id) {
      draftRef.current = saved;
      setDraft(saved);
      setDraftError(null);
    }
  };
  const removeQuiet = async (id: string) => {
    if (draftRef.current?.id === id) select(null);
    await deleteBlock(await sb(), workspaceId, id);
    setBlocks((l) => l.filter((x) => x.id !== id));
  };
  const restoreQuiet = async (id: string) => {
    const b = await restoreBlock(await sb(), workspaceId, id);
    setBlocks((l) => sorted([...l.filter((x) => x.id !== b.id), b]));
  };
  const setVisibleQuiet = async (id: string, visible: boolean) => {
    await setBlockVisible(await sb(), workspaceId, id, visible);
    setBlocks((l) => l.map((x) => (x.id === id ? { ...x, visible } : x)));
    if (draftRef.current?.id === id) setDraft((d) => (d ? { ...d, visible } : d));
  };
  const applyOrder = async (ids: string[]) => {
    setBlocks((l) => {
      const byId = new Map(l.map((b) => [b.id, b]));
      const inOrder = ids.map((id) => byId.get(id)).filter((b): b is LinkBlock => !!b);
      const rest = l.filter((b) => !ids.includes(b.id));
      return [...inOrder, ...rest].map((b, i) => ({ ...b, position: i }));
    });
    await saveOrder(await sb(), workspaceId, ids);
  };
  const recordAdd = (b: LinkBlock) =>
    history.push({ label: `Add ${blockName(b)}`, undo: () => removeQuiet(b.id), redo: () => restoreQuiet(b.id) });

  /**
   * Save the open form. A pending block is added once its form is valid; an
   * existing one is updated (and the change recorded for undo). Saves run one
   * at a time, so a pending block is never added twice.
   */
  const saveDraft = (d: LinkBlock | null = draftRef.current): Promise<void> => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = null;
    const run = async () => {
      if (!d || !page) return;
      const id = addedAs.current.get(d.id) ?? d.id;
      const before = isPending(id) ? null : blocksRef.current.find((x) => x.id === id) ?? null;
      if (before && JSON.stringify(toDraft(before)) === JSON.stringify(toDraft(d))) return;
      const check = cleanBlock(toDraft(d));
      if ('error' in check) {
        if (draftRef.current?.id === d.id) setDraftError(check.error);
        return;
      }
      if (draftRef.current?.id === d.id) setDraftError(null);
      setDraftSaving(true);
      try {
        const c = await sb();
        if (isPending(id)) {
          const b = await addBlock(c, workspaceId, page.id, blocksRef.current.length, toDraft(d));
          addedAs.current.set(d.id, b.id);
          blocksRef.current = [...blocksRef.current, b];
          setBlocks((l) => [...l, b]);
          if (draftRef.current?.id === d.id) {
            // A short SoundCloud link came back as its full address: show that.
            const now = { ...draftRef.current, id: b.id, position: b.position, ...(isShortSoundcloud(draftRef.current.url) && b.url ? { url: b.url } : {}) };
            draftRef.current = now;
            setDraft(now);
            setSelectedId(b.id);
          }
          recordAdd(b);
          setToast(`Added “${blockName(b)}” to your draft`);
        } else if (before) {
          const saved = await updateBlock(c, workspaceId, id, toDraft(d));
          setBlocks((l) => l.map((x) => (x.id === saved.id ? { ...saved, position: x.position } : x)));
          if (draftRef.current?.id === d.id && isShortSoundcloud(draftRef.current.url) && saved.url && saved.url !== draftRef.current.url) {
            const now = { ...draftRef.current, url: saved.url };
            draftRef.current = now;
            setDraft(now);
          }
          history.push({ label: `Edit ${blockName(saved)}`, key: `block:${saved.id}`, undo: () => applyBlock(before), redo: () => applyBlock(saved) });
        }
      } catch (e) {
        setDraftError(e instanceof Error ? e.message : 'Couldn’t save. Try again.');
      } finally {
        setDraftSaving(false);
      }
    };
    saveQueue.current = saveQueue.current.then(run, run);
    return saveQueue.current;
  };
  /** A change in the open form: shown at once, saved a moment after typing stops. */
  const editDraft = (patch: Partial<LinkBlock>) => {
    const cur = draftRef.current;
    if (!cur) return;
    const next = { ...cur, ...patch };
    draftRef.current = next;
    setDraft(next);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => void saveDraft(), 600);
  };
  /** A change to the open block's style, merged into the latest draft (two quick clicks both count; undefined clears a field). */
  const editStyle = (patch: Partial<BlockStyle> | null) =>
    editDraft({ style: patch ? cleanBlockStyle({ ...(draftRef.current?.style ?? {}), ...patch }) : {} });
  /** Open a block's form (null = back to the page's design). The open form's last change is saved first. */
  function select(b: LinkBlock | null) {
    const cur = draftRef.current;
    if (cur && cur.id === b?.id) return;
    if (cur) void saveDraft(cur);
    setPickFor(null);
    setLibrary(null);
    const next = b ? { ...b } : null;
    draftRef.current = next;
    setDraft(next);
    setSelectedId(next?.id ?? null);
    setDraftError(null);
    setBlockTab('details');
  }
  /** Start a new block from the library; it joins the page once its form is filled in. */
  // Layers on the page, counting one still being written; capped on every plan.
  const layerCount = blocks.length + (isPending(draft?.id) ? 1 : 0);
  const atLayerCap = layerCount >= LINK_BLOCK_LIMIT;
  const capError = () => new Error(linkWriteError('link_block_limit'));
  const addNew = (kind: LinkBlockKind, init: Partial<LinkBlock> = {}) => {
    if (!page) return;
    if (atLayerCap) {
      setErr(capError().message);
      return;
    }
    select({
      id: `new:${Date.now()}`, page_id: page.id, position: blocks.length, kind, title: '', subtitle: '', url: '', price: '',
      media_id: null, media2_id: null, data: BLOCKS[kind].empty(), visible: true, ...init,
    });
    setView('content');
    setMobilePreview(false);
  };

  /** Add a pasted address as the block it reads as (a player, a social icon or a button). True when added. */
  const addFromUrl = async (raw: string): Promise<boolean> => {
    let ok = false;
    await act(async () => {
      if (!page) return;
      if (blocksRef.current.length >= LINK_BLOCK_LIMIT) throw capError();
      const d = detectLink(raw);
      if (!d) throw new Error('That doesn’t look like a web link. Try something like shop.example.com');
      const b = await addBlock(await sb(), workspaceId, page.id, blocksRef.current.length, { kind: d.kind, title: d.title, url: d.url });
      setBlocks((l) => [...l, b]);
      blocksRef.current = [...blocksRef.current, b];
      recordAdd(b);
      setToast(`Added “${blockName(b)}” to your draft`);
      ok = true;
    });
    return ok;
  };
  const toggle = (b: LinkBlock) =>
    act(async () => {
      await setVisibleQuiet(b.id, !b.visible);
      history.push({ label: `${b.visible ? 'Hide' : 'Show'} ${blockName(b)}`, undo: () => setVisibleQuiet(b.id, b.visible), redo: () => setVisibleQuiet(b.id, !b.visible) });
    });
  const remove = (b: LinkBlock) =>
    act(async () => {
      await removeQuiet(b.id);
      history.push({ label: `Delete ${blockName(b)}`, undo: () => restoreQuiet(b.id), redo: () => removeQuiet(b.id) });
      setNotice(`Deleted “${blockName(b)}”. Undo brings it back.`);
    });
  const duplicate = (b: LinkBlock) =>
    act(async () => {
      if (!page) return;
      await saveDraft();
      if (blocksRef.current.length >= LINK_BLOCK_LIMIT) throw capError();
      const src = blocksRef.current.find((x) => x.id === b.id) ?? b;
      const copy = await addBlock(await sb(), workspaceId, page.id, blocksRef.current.length, { ...toDraft(src), visible: src.visible });
      const ids = blocksRef.current.map((x) => x.id);
      ids.splice(ids.indexOf(src.id) + 1, 0, copy.id);
      setBlocks((l) => [...l, copy]);
      await applyOrder(ids);
      history.push({ label: `Duplicate ${blockName(src)}`, undo: () => removeQuiet(copy.id), redo: async () => { await restoreQuiet(copy.id); await applyOrder(ids); } });
      select(copy);
    });
  /** Undo / redo, after the open form's last change is saved (so it can be undone too). */
  const runHistory = (dir: 'undo' | 'redo') =>
    act(async () => {
      await saveDraft();
      await (dir === 'undo' ? history.undo() : history.redo());
    });
  // Keyboard: Ctrl/⌘+Z, Ctrl/⌘+Shift+Z or Ctrl+Y, Esc to close a block. Typing
  // in a field keeps the browser's own undo for that field.
  const keysRef = useRef({ runHistory, select, view, designSub, hasDraft: !!draft, addFromUrl, form: false });
  keysRef.current = { runHistory, select, view, designSub, hasDraft: !!draft, addFromUrl, form: isFormPage(cleanProfile(page?.profile)) };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const k = keysRef.current;
      if (k.view === 'insights' || k.view === 'add') return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (typing) return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && (key === 'z' || key === 'y')) {
        e.preventDefault();
        void k.runHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo');
      } else if (key === 'escape') {
        if (k.hasDraft) k.select(null);
        else if (k.designSub) setDesignSub(null);
      }
    };
    // Paste a link anywhere outside a field and it's added (the Add sheet's paste, without opening it).
    const onPaste = (e: ClipboardEvent) => {
      const k = keysRef.current;
      const t = e.target as HTMLElement | null;
      // A form page has no links: a pasted address would add one nobody sees.
      if (k.form || k.view === 'add' || k.view === 'insights' || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable))) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (!looksLikeUrl(text)) return;
      e.preventDefault();
      void k.addFromUrl(text.trim());
    };
    addEventListener('keydown', onKey);
    addEventListener('paste', onPaste);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('paste', onPaste);
    };
  }, []);
  // Leaving the editor saves the open form's last change.
  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;
  useEffect(() => () => void saveDraftRef.current(), []);

  const [lookTab, setLookTab] = useState<'templates' | 'styles' | 'themes'>('themes');

  /* ------------------------------------------------- drag to reorder */
  const listRef = useRef<HTMLUListElement>(null);
  /**
   * A row in the air. Everything needed to place the slot is measured once, on
   * pick-up, so rows sliding to open the gap can never feed back into the hit
   * test (that feedback is what made the old version stutter and reorder on
   * every pointer move).
   */
  const [drag, setDrag] = useState<{
    id: string; from: number; w: number;
    offX: number; offY: number; x: number; y: number;
    /** Row height plus the list gap: how far a row travels for one slot. */
    step: number;
    tops: number[]; heights: number[];
  } | null>(null);
  const dropRef = useRef(0);
  const ghostRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLLIElement | null)[]>([]);
  const socialRefs = useRef<(HTMLDivElement | null)[]>([]);
  const socialListRef = useRef<HTMLDivElement>(null);
  const socialGhostRef = useRef<HTMLDivElement>(null);
  const socialDragRef = useRef<{
    id: string; from: number; over: number; w: number;
    offX: number; offY: number; x: number; y: number;
    step: number; tops: number[]; heights: number[];
  } | null>(null);
  const socialDragDone = useRef(false);
  const dragStart = useRef<string[]>([]);
  /** Makes the drop idempotent: pointerup and lostpointercapture both end it. */
  const dragDone = useRef(false);
  const persistOrder = (next: LinkBlock[], before: string[]) => {
    const ids = next.map((b) => b.id);
    if (ids.join() === before.join()) return;
    void act(async () => {
      await saveOrder(await sb(), workspaceId, ids);
      history.push({ label: 'Reorder', undo: () => applyOrder(before), redo: () => applyOrder(ids) });
    });
  };
  /** Slide the rows to show the gap. Direct style writes: no React render. */
  const slideRows = (from: number, drop: number, step: number) => {
    for (let i = 0; i < bodyBlocks.length; i++) {
      const el = rowRefs.current[i];
      if (!el) continue;
      const y = rowShift(i, from, drop, step);
      el.style.transform = y ? `translate3d(0, ${y}px, 0)` : '';
    }
  };
  const onGripDown = (e: PointerEvent<HTMLButtonElement>, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = bodyBlocks.findIndex((b) => b.id === id);
    const rect = e.currentTarget.closest('li')?.getBoundingClientRect();
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-body-row]') ?? []);
    if (!rect || from < 0 || rows.length !== bodyBlocks.length) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const boxes = rows.map((r) => r.getBoundingClientRect());
    const step = rect.height + (boxes.length > 1 ? Math.max(0, boxes[1].top - boxes[0].bottom) : 8);
    dragStart.current = [...socials, ...bodyBlocks].map((b) => b.id);
    dragDone.current = false;
    dropRef.current = from;
    setDrag({
      id, from, w: rect.width, offX: e.clientX - rect.left, offY: e.clientY - rect.top,
      x: rect.left, y: rect.top, step, tops: boxes.map((b) => b.top), heights: boxes.map((b) => b.height),
    });
  };
  const onGripMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    // Move the floating card by hand: no React render per pointer event.
    if (ghostRef.current) {
      ghostRef.current.style.transform = `translate3d(${e.clientX - drag.offX}px, ${e.clientY - drag.offY}px, 0)`;
    }
    // Insertion index among the rows that stay put. The dragged row is skipped
    // and the lines were measured at pick-up, so this only changes when the
    // finger crosses another row, not on every pixel.
    const k = dropIndex(e.clientY, drag);
    if (k === dropRef.current) return;
    dropRef.current = k;
    slideRows(drag.from, k, drag.step);
  };
  const onGripUp = () => {
    if (!drag || dragDone.current) return;
    dragDone.current = true;
    const from = drag.from;
    const to = dropRef.current;
    const before = dragStart.current;
    dropRef.current = from;
    // The layout effect below takes the transforms off in the same commit that
    // reorders the rows, so the handoff is invisible.
    setDrag(null);
    if (to === from) return persistOrder([...socials, ...bodyBlocks], before);
    const nextBody = moveTo(bodyBlocks, from, to).map((b, i) => ({ ...b, position: i }));
    const next = [...socials, ...nextBody].map((b, i) => ({ ...b, position: i }));
    setBlocks(next);
    persistOrder(next, before);
  };
  // Put the floating copy under the finger the moment it mounts.
  useEffect(() => {
    if (drag && ghostRef.current) {
      ghostRef.current.style.transform = `translate3d(${drag.x}px, ${drag.y}px, 0)`;
    }
  }, [drag]);
  // After a drop (or any other change while idle) the inline transforms come
  // off before paint, exactly as the rows reach their new places.
  useLayoutEffect(() => {
    if (drag) return;
    for (const el of rowRefs.current) if (el) el.style.transform = '';
  }, [drag, blocks]);
  // While a card is in the air: grabbing cursor everywhere and no text selection.
  useEffect(() => {
    if (!drag && !socialDrag) return;
    const root = document.documentElement;
    const prevCursor = root.style.cursor;
    const prevSelect = document.body.style.userSelect;
    root.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    return () => {
      root.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [drag, socialDrag]);
  const onGripKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const to = index + (e.key === 'ArrowUp' ? -1 : 1);
    if (to < 0 || to >= bodyBlocks.length) return;
    const before = [...socials, ...bodyBlocks].map((b) => b.id);
    const nextBody = moveTo(bodyBlocks, index, to).map((b, i) => ({ ...b, position: i }));
    const next = [...socials, ...nextBody].map((b, i) => ({ ...b, position: i }));
    setBlocks(next);
    persistOrder(next, before);
    requestAnimationFrame(() => (listRef.current?.querySelectorAll('[data-body-row]')[to]?.querySelector('[data-grip]') as HTMLElement | null)?.focus());
  };
  /** Move one social icon in the merged icon block, then save the full order. */
  const moveSocial = (from: number, to: number) => {
    if (from === to || to < 0 || to >= socials.length) return;
    const before = [...socials, ...bodyBlocks].map((b) => b.id);
    const nextSocials = moveTo(socials, from, to).map((b, i) => ({ ...b, position: i }));
    const next = [...nextSocials, ...bodyBlocks].map((b, i) => ({ ...b, position: i }));
    setBlocks(next);
    persistOrder(next, before);
  };
  /** Drag one social row over the others; drop it where the pointer is. */
  const socialSlideRows = (from: number, drop: number, step: number) => {
    for (let i = 0; i < socials.length; i++) {
      const el = socialRefs.current[i];
      if (!el) continue;
      const y = rowShift(i, from, drop, step);
      el.style.transform = y ? `translate3d(0, ${y}px, 0)` : '';
    }
  };
  const onSocialGripDown = (e: PointerEvent<HTMLButtonElement>, id: string, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = e.currentTarget.closest('[data-social-row]')?.getBoundingClientRect();
    const rows = Array.from(socialListRef.current?.querySelectorAll<HTMLElement>('[data-social-row]') ?? []);
    if (!rect || from < 0 || rows.length !== socials.length) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers have no capture target */
    }
    const boxes = rows.map((r) => r.getBoundingClientRect());
    const step = rect.height + (boxes.length > 1 ? Math.max(0, boxes[1].top - boxes[0].bottom) : 8);
    const d = {
      id, from, over: from, w: rect.width,
      offX: e.clientX - rect.left, offY: e.clientY - rect.top, x: rect.left, y: rect.top,
      step, tops: boxes.map((b) => b.top), heights: boxes.map((b) => b.height),
    };
    socialDragRef.current = d;
    socialDragDone.current = false;
    setSocialDrag(d);
  };
  const onSocialGripMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = socialDragRef.current;
    if (!d) return;
    if (socialGhostRef.current) {
      socialGhostRef.current.style.transform = `translate3d(${e.clientX - d.offX}px, ${e.clientY - d.offY}px, 0)`;
    }
    const k = dropIndex(e.clientY, d);
    if (k === d.over) return;
    d.over = k;
    socialSlideRows(d.from, k, d.step);
  };
  const onSocialGripUp = () => {
    if (!socialDragRef.current || socialDragDone.current) return;
    socialDragDone.current = true;
    const d = socialDragRef.current;
    socialDragRef.current = null;
    setSocialDrag(null);
    if (d.over !== d.from) moveSocial(d.from, d.over);
  };
  const onSocialGripKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    moveSocial(index, index + (e.key === 'ArrowUp' ? -1 : 1));
  };
  // The floating social row follows the pointer; if the panel closes, drop it.
  useEffect(() => {
    if (socialDrag && socialGhostRef.current) {
      socialGhostRef.current.style.transform = `translate3d(${socialDrag.x}px, ${socialDrag.y}px, 0)`;
    }
  }, [socialDrag]);
  useLayoutEffect(() => {
    if (socialDrag) return;
    for (const el of socialRefs.current) if (el) el.style.transform = '';
  }, [socialDrag, socials]);
  // Leaving the panel drops any half-finished drag.
  useEffect(() => {
    if (view === 'socials' || !socialDragRef.current) return;
    socialDragRef.current = null;
    setSocialDrag(null);
  }, [view]);

  /* ------------------------------------------------------------- stats */
  // Analytics (lib/linkAnalytics, p196) over a window the plan allows.
  // Without the full dashboard: the plan's window, as before.
  const ranges = fullAnalytics ? [7, 30, 90, 365].filter((d) => d <= statsDays) : [statsDays];
  const [range, setRange] = useState(() => (fullAnalytics ? Math.min(30, statsDays) : statsDays));
  const [analytics, setAnalytics] = useState<PageAnalytics | null>(null);
  useEffect(() => {
    if (!page) return;
    let gone = false;
    setAnalytics(null);
    void (async () => {
      const c = await sb();
      const { data, error } = await c.rpc('link_page_analytics', { p_page_id: page.id, p_days: range });
      let next: PageAnalytics;
      if (!error) next = readAnalytics(data);
      else {
        // Before p196: views and clicks from the older stats.
        const old = await pageStats(c, page.id, range);
        next = { ...EMPTY_ANALYTICS, days: old.days.map((d) => ({ ...d, visitors: 0 })), totals: { views: old.views, visitors: 0, clicks: old.clicks }, blocks: old.perBlock };
      }
      if (!gone) setAnalytics(next);
    })();
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.id, range]);


  /* ----------------------------------------------------------- preview */
  const [latest, setLatest] = useState<LinkLatestPost[]>([]);
  useEffect(() => {
    if (!page?.show_latest_posts) return;
    void (async () => {
      const c = await sb();
      const { data } = await c
        .from('post_targets')
        .select('id,provider,caption,remote_url,posts!inner(workspace_id,body)')
        .eq('posts.workspace_id', workspaceId)
        .eq('status', 'sent')
        .not('remote_url', 'is', null)
        .order('sent_at', { ascending: false })
        .limit(5);
      setLatest(((data ?? []) as unknown as { id: string; provider: string; caption: string | null; remote_url: string; posts: { body: string } | { body: string }[] }[]).map((r) => {
        const post = Array.isArray(r.posts) ? r.posts[0] : r.posts;
        return { id: r.id, provider: r.provider, text: (r.caption?.trim() || post?.body || '').slice(0, 140), url: r.remote_url };
      }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.show_latest_posts]);
  // The canvas shows the open form as it's typed, and a block being added at the end.
  const previewBlocks = useMemo(() => {
    if (!draft) return blocks;
    if (isPending(draft.id)) return [...blocks, { ...draft, position: blocks.length }];
    return blocks.map((b) => (b.id === draft.id ? { ...draft, position: b.position } : b));
  }, [blocks, draft]);
  // The preview shows what's being typed, before it's saved (on leaving the field).
  const previewPage = page
    ? { ...page, title, bio, profile: cleanProfile({ ...page.profile, headline: headline || undefined, location: place || undefined }) }
    : null;

  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!page) return;
    void navigator.clipboard.writeText(`https://${host}${pagePath(page)}`).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };

  /* ------------------------------------------------------------ render */
  if (!page || !resolved) {
    return (
      <div className="mt-4 max-w-xl rounded-3xl bg-card p-6 sm:p-8">
        <h2 className="font-display text-xl font-extrabold tracking-tight">Pick your link</h2>
        <p className="mt-1 text-sm text-muted">Put it in your Instagram or TikTok bio. Free, no fees on sales.</p>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row">
          <label className="flex min-w-0 flex-1 items-center overflow-hidden rounded-xl bg-surface" htmlFor="lp-claim">
            <span className="pl-3 text-sm text-faint">{host}/@</span>
            <input
              id="lp-claim"
              autoFocus
              value={claim}
              onChange={(e) => setClaim(normalizeHandle(e.target.value).slice(0, 30))}
              onKeyDown={(e) => { if (e.key === 'Enter' && claim && !claimProblem) void createFirst(); }}
              placeholder="yourname"
              aria-label="Your link name"
              className="min-w-0 flex-1 bg-transparent px-1 py-3 text-sm text-ink focus:outline-none"
            />
          </label>
          <button type="button" onClick={() => void createFirst()} disabled={busy || !claim || !!claimProblem} className="btn btn-bolt">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Create
          </button>
        </div>
        {claimProblem || err ? <p role="alert" className="mt-2 text-xs font-semibold text-[#9F2F2D] dark:text-[#F2A8A8]">{claimProblem ?? err}</p> : null}
      </div>
    );
  }

  const pickerCard = pickFor ? (
    <Card title={pickFor === 'avatar' ? 'Profile image' : pickFor === 'share' ? 'Share picture' : pickFor === 'question' ? 'Picture or video for the question' : pickFor === 'cover' ? 'Cover' : pickFor === 'bg' ? 'Background image' : pickFor === 'bgdesktop' ? 'Desktop background' : pickFor === 'bgvideo' ? 'Background video' : pickFor === 'icon' ? 'Icon picture' : draft?.kind === 'flip' ? (pickFor === 'block2' ? 'Back of the card' : 'Front of the card') : draft?.kind === 'banner' ? 'Banner picture' : draft?.kind === 'video' ? 'Video' : draft?.kind === 'form' ? 'Form cover' : 'Product photo'} aside={
      <span className="flex gap-2">
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="btn btn-bolt btn-sm">Upload</button>
        <button type="button" onClick={closePicker} className="btn btn-ghost btn-sm">Cancel</button>
      </span>
    }>
      <input ref={fileRef} type="file" accept={pickFor === 'bgvideo' || pickingClip ? 'video/*' : pickFor === 'cover' || pickFor === 'question' ? 'image/*,video/*' : 'image/*'} className="sr-only" onChange={(e) => onUpload(e.target.files)} />
      {pickingClip ? (
        <p className="mb-3 text-xs text-muted">A short clip under {VIDEO_CAP_MB} MB. For longer videos, add a YouTube or TikTok link as a player instead.</p>
      ) : null}
      {pickFor === 'cover' ? (
        <p className="mb-3 text-xs text-muted">A wide picture works best (about 3 by 1). A short, muted clip under {VIDEO_CAP_MB} MB loops; visitors with data saver or reduced motion see its first frame.</p>
      ) : null}
      {pickFor === 'question' ? (
        <p className="mb-3 text-xs text-muted">A picture, or a clip under {VIDEO_CAP_MB} MB that plays with controls. It shows above the question’s answer.</p>
      ) : null}
      {pickFor === 'bgvideo' ? (
        <p className="mb-3 text-xs text-muted">A short, muted loop under {VIDEO_CAP_MB} MB works best. It plays behind your page; visitors with data saver or reduced motion see its first frame.</p>
      ) : null}
      {library === null ? (
        <Loader2 className="h-4 w-4 animate-spin text-faint" aria-hidden="true" />
      ) : library.length ? (
        <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6">
          {library.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                onClick={() => usePicked(m.id, m.byte_size, m.kind)}
                title={m.kind === 'video' && m.byte_size && m.byte_size > BG_VIDEO_MAX_BYTES ? `Over ${VIDEO_CAP_MB} MB` : m.original_filename ?? undefined}
                className={`relative block aspect-square w-full max-w-full overflow-hidden rounded-xl bg-surface hover:ring-2 hover:ring-accent ${m.kind === 'video' && m.byte_size && m.byte_size > BG_VIDEO_MAX_BYTES ? 'opacity-40' : ''}`}
              >
                {images[m.id] && (m.kind === 'image' || m.thumb_path) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={images[m.id]} alt={m.original_filename ?? ''} className="h-full w-full object-cover" />
                ) : images[m.id] ? (
                  // A clip without a stored still frame: let the browser show its first frame.
                  <video src={`${images[m.id]}#t=0.5`} muted playsInline preload="metadata" className="h-full w-full object-cover" aria-label={m.original_filename ?? 'Video'} />
                ) : null}
                {m.kind === 'video' ? <Film className="absolute bottom-1.5 right-1.5 h-4 w-4 text-white drop-shadow" aria-hidden="true" /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-faint">No {pickFor === 'bgvideo' || pickingClip ? 'videos' : pickFor === 'cover' || pickFor === 'question' ? 'images or videos' : 'images'} in your media yet. Upload one.</p>
      )}
    </Card>
  ) : null;

  /* ------------------------------------------------------------ shell */
  // Linktree-style: an icon rail, one focused panel (rows that drill into a
  // page with a back arrow), and the live phone beside it.
  const theme = THEMES[page.theme as keyof typeof THEMES] ?? THEMES.light;
  const prof = cleanProfile(page.profile);
  // A form page (profile.kind 'form'): one form is the page; no links, shop or icons.
  const formPage = isFormPage(prof);
  const formBlock = blocks.find((b) => b.kind === 'form');
  /** Switch what the page is; a form page without a form starts one. */
  const switchKind = (k: 'links' | 'form') => {
    if (k === (formPage ? 'form' : 'links')) return;
    setProfile({ kind: k === 'form' ? 'form' : undefined });
    if (k === 'form' && !formBlock) addNew('form', { title: 'Untitled form' });
  };
  const headerLayout: 'classic' | 'side' | 'banner' | 'hero' | 'poster' | 'blob' = isBigHeader(prof.header) ? prof.header : prof.cover ? 'banner' : prof.header === 'side' ? 'side' : 'classic';
  const goView = (v: View) => {
    if (v !== 'content') select(null);
    setView(v);
    setDesignSub(null);
    setMobilePreview(false);
  };
  const openAdd = (cat: CatalogCategory | 'all' = 'suggested') => {
    if (atLayerCap) return setErr(capError().message);
    setAddCat(cat);
    select(null);
    setView('add');
    setMobilePreview(false);
  };
  const pickCatalog = (item: CatalogItem) => {
    // Free can sell single products (they sit with the links); collections and the Shop page are paid.
    if (!canShop && item.id === 'collection') {
      setShopLock(true);
      return;
    }
    setView('content');
    addNew(item.kind, { ...(item.init ?? {}), ...(item.init?.data ? { data: { ...BLOCKS[item.kind].empty(), ...item.init.data } } : {}) });
  };
  const stickers = resolved.stickers;
  const setStickers = (next: Sticker[]) => setLook({ stickers: next.length ? next : undefined });
  const shuffle = () => {
    const keys = (Object.keys(THEMES) as (keyof typeof THEMES)[]).filter((k) => k !== page.theme);
    const pick = <T,>(l: readonly T[]) => l[Math.floor(Math.random() * l.length)];
    const k = pick(keys);
    const materials: Material[] = ['fill', 'soft', 'hard', 'glass', 'outline', 'clay', 'gradient', 'liquid'];
    void savePage({
      theme: k,
      appearance: cleanAppearance({ button: { style: pick(materials), shape: pick(BUTTON_SHAPES) }, font: pick(FONTS), ...(stickers.length ? { stickers } : {}) }),
    });
  };
  const blockMeta = (b: LinkBlock) => {
    const parts = [KIND_LABEL(b.kind)];
    const sum = blockSummary(b);
    if (sum) parts.push(sum);
    else if (b.data?.email) parts.push(b.data.email);
    else if (b.url && b.kind !== 'header') parts.push(b.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''));
    return parts.join(' · ');
  };
  const socialBrand = (b: LinkBlock) => {
    const chosen = typeof b.data?.icon === 'string' && BRANDS.has(b.data.icon) ? b.data.icon : null;
    return chosen ?? socialOf(b.url) ?? (b.data?.email ? 'email' : null);
  };
  const blockIcon = (b: LinkBlock, size = 'h-10 w-10') => {
    const brand = b.kind === 'social' ? socialBrand(b) : b.kind === 'embed' ? embedFor(b.url)?.provider : null;
    const Icon = BLOCK_ICONS[b.kind];
    if (b.media_id && images[b.media_id]) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={images[b.media_id]} alt="" className={`${size} shrink-0 rounded-xl object-cover`} />;
    }
    return (
      <span className={`grid ${size} shrink-0 place-items-center rounded-xl bg-card`}>
        {brand && BRANDS.has(brand) ? <BrandIcon provider={brand as BrandProvider} className="h-[18px] w-[18px]" /> : <Icon className="h-[18px] w-[18px] text-ink" aria-hidden="true" />}
      </span>
    );
  };
  const clicksOf = (b: LinkBlock) => (analytics ? analytics.blocks[b.id] ?? 0 : null);

  const RAIL: { id: View; label: string; icon: typeof Link2 }[] = [
    formPage ? { id: 'content', label: 'Form', icon: ListChecks } : { id: 'content', label: 'Content', icon: Layers },
    ...(formPage ? [] : [{ id: 'shop' as const, label: 'Shop', icon: ShoppingBag }]),
    { id: 'header', label: 'Header', icon: UserRound },
    { id: 'qr', label: 'QR', icon: QrCode },
    { id: 'design', label: 'Design', icon: Palette },
    { id: 'motion', label: 'Motion', icon: Sparkles },
    { id: 'insights', label: 'Insights', icon: ChartColumn },
    { id: 'settings', label: 'Settings', icon: Settings2 },
  ];
  const wide = view === 'insights';

  /* ---- Panels ---- */
  const contentPanel = (
    <>
      <PanelHead title="Content" sub={`${layerCount} of ${LINK_BLOCK_LIMIT} layers`} />
      {/* Who it is: the header in miniature; click to edit it. */}
      <div className="rounded-3xl bg-surface p-4">
        <button type="button" onClick={() => goView('header')} className="flex w-full items-center gap-3 text-left">
          <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full bg-card">
            {page.avatar_media_id && images[page.avatar_media_id] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={images[page.avatar_media_id]} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="font-display text-xl font-extrabold text-ink">{(page.title || page.handle).charAt(0).toUpperCase()}</span>
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-display text-base font-extrabold tracking-tight text-ink">{title || `@${page.handle}`}</span>
            <span className="line-clamp-2 text-xs text-muted">{bio || 'Add a bio: one line on what people get here.'}</span>
          </span>
        </button>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {socials.map((s) => {
            const p = socialBrand(s);
            return (
              <button key={s.id} type="button" onClick={() => select(s)} title={`Edit ${blockName(s)}`} aria-label={`Edit ${blockName(s)}`} className={`grid h-8 w-8 place-items-center rounded-full bg-card transition hover:scale-105 ${s.visible ? '' : 'opacity-40'}`}>
                {p && BRANDS.has(p) ? <BrandIcon provider={p as BrandProvider} className="h-4 w-4" /> : <Users className="h-4 w-4 text-ink" aria-hidden="true" />}
              </button>
            );
          })}
          <button type="button" onClick={() => openAdd('social')} aria-label="Add a social icon" title="Add a social icon" className="grid h-8 w-8 place-items-center rounded-full border border-dashed border-line text-soft hover:border-ink hover:text-ink">
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          {!socials.length ? <span className="ml-1 text-xs text-faint">Social icons</span> : null}
        </div>
      </div>

      <button type="button" onClick={() => openAdd()} disabled={atLayerCap} className="btn btn-bolt mt-4 h-12 w-full gap-2 text-[15px]">
        <Plus className="h-5 w-5" aria-hidden="true" />Add
      </button>
      {atLayerCap ? (
        <p className="mt-2 rounded-2xl bg-accent-soft px-3 py-2 text-xs font-semibold text-[#1C1A14]">This page has {LINK_BLOCK_LIMIT} layers, the most a page can hold. Delete one to add another.</p>
      ) : (
        <p className="mt-2 text-center text-[11px] text-faint max-sm:hidden">Tip: paste a link anywhere here (Ctrl+V) and it’s added.</p>
      )}

      {blocks.length === 0 && !isPending(draft?.id) ? (
        <div className="mt-6 rounded-3xl border-2 border-dashed border-line px-6 py-10 text-center">
          <p className="font-display text-lg font-extrabold tracking-tight text-ink">Your page is empty</p>
          <p className="mx-auto mt-1 max-w-xs text-sm text-muted">Add your shop, your latest video or a WhatsApp button. It shows on the phone as you go.</p>
        </div>
      ) : (
        <>
          {socials.length ? (
            <div className="mt-5 rounded-2xl bg-surface p-2">
              <button type="button" onClick={() => { select(null); setView('socials'); }} className="flex w-full items-center gap-3 rounded-xl p-1 text-left transition hover:bg-line-soft">
                <span className="flex shrink-0 -space-x-2">
                  {socials.slice(0, 3).map((s) => {
                    const p = socialBrand(s);
                    return (
                      <span key={s.id} className="grid h-8 w-8 place-items-center rounded-full bg-card ring-2 ring-surface">
                        {p && BRANDS.has(p) ? <BrandIcon provider={p as BrandProvider} className="h-4 w-4" /> : <Users className="h-4 w-4 text-ink" aria-hidden="true" />}
                      </span>
                    );
                  })}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-ink">Social icons</span>
                  <span className="block text-xs text-faint">
                    {socials.length} {socials.length === 1 ? 'icon' : 'icons'} · tap to reorder
                  </span>
                </span>
                <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden="true" />
              </button>
            </div>
          ) : null}
          <ul ref={listRef} className="mt-3 space-y-2" aria-label="Your page, in order">
            {bodyBlocks.map((b, i) => {
              const n = clicksOf(b);
              return (
                <li
                  key={b.id}
                  data-body-row=""
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  className={`group/row flex items-center gap-2 rounded-2xl bg-surface p-2 pr-1.5 ${
                    drag ? 'transition-transform duration-150 ease-out' : 'transition-colors'
                  } ${drag?.id === b.id ? 'outline-2 -outline-offset-2 outline-dashed outline-line [&>*]:opacity-0' : ''}`}
                >
                  <button
                    type="button"
                    data-grip
                    onPointerDown={(e) => onGripDown(e, b.id)}
                    onPointerMove={onGripMove}
                    onPointerUp={onGripUp}
                    onPointerCancel={onGripUp}
                    onLostPointerCapture={onGripUp}
                    onKeyDown={(e) => onGripKey(e, i)}
                    aria-label={`Move ${blockName(b)}. Drag, or use the up and down arrow keys.`}
                    title="Drag to reorder"
                    className={`grid h-10 w-5 shrink-0 touch-none place-items-center rounded-lg text-faint hover:text-ink ${drag?.id === b.id ? 'cursor-grabbing' : 'cursor-grab'}`}
                  >
                    <GripVertical className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button type="button" onClick={() => select(b)} className={`flex min-w-0 flex-1 items-center gap-2.5 text-left sm:gap-3 ${b.visible ? '' : 'opacity-45'}`}>
                    {blockIcon(b)}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-ink">{blockName(b)}</span>
                      <span className="block truncate text-xs text-faint">
                        {BLOCKS[b.kind].clicks && n !== null ? <><b className="font-semibold text-soft">{n} {n === 1 ? 'click' : 'clicks'}</b> · </> : null}
                        {blockMeta(b)}
                      </span>
                    </span>
                  </button>
                  <span className="flex max-sm:hidden">
                    <Switch phone="green" on={b.visible} onChange={() => void toggle(b)} label={b.visible ? `Hide ${blockName(b)}` : `Show ${blockName(b)}`} disabled={busy} />
                  </span>
                  <Kebab
                    label={`More for ${blockName(b)}`}
                    items={[
                      { label: 'Edit', icon: <Pencil className="h-4 w-4" aria-hidden="true" />, onClick: () => select(b) },
                      b.visible
                        ? { label: 'Hide', icon: <EyeOff className="h-4 w-4" aria-hidden="true" />, onClick: () => void toggle(b), disabled: busy }
                        : { label: 'Show', icon: <Eye className="h-4 w-4" aria-hidden="true" />, onClick: () => void toggle(b), disabled: busy },
                      { label: 'Duplicate', icon: <Copy className="h-4 w-4" aria-hidden="true" />, onClick: () => void duplicate(b), disabled: atLayerCap },
                      { label: 'Delete', icon: <Trash2 className="h-4 w-4" aria-hidden="true" />, onClick: () => void remove(b), danger: true },
                    ]}
                  />
                </li>
              );
            })}
            {draft && isPending(draft.id) && BLOCKS[draft.kind].zone !== 'icons' ? (
              <li className="flex items-center gap-3 rounded-2xl bg-accent-soft p-2 pl-9 ring-2 ring-accent">
                {blockIcon(draft)}
                <span className="min-w-0 flex-1 truncate text-sm font-semibold italic text-soft">New {kindInText(draft.kind)}</span>
              </li>
            ) : null}
          </ul>
          {!bodyBlocks.length ? (
            <p className="mt-3 px-2 text-xs text-faint">Add a link, product or text block below the icons.</p>
          ) : null}
        </>
      )}

      <div className="mt-6 space-y-3 border-t border-line/70 pt-5">
        <SettingRow title="Latest posts" hint="Your newest posts, updated as you publish">
          <Switch phone="green" on={page.show_latest_posts} onChange={(on) => void savePage({ show_latest_posts: on })} label="Show my latest posts" />
        </SettingRow>
        <SettingRow title="Sosial footer" hint={canHideBranding ? '“Made with Sosial” at the bottom' : 'Paid plans can hide it'}>
          {canHideBranding ? (
            <Switch phone="green" on={page.show_branding} onChange={(on) => void savePage({ show_branding: on })} label="Show the Made with Sosial footer" />
          ) : (
            <Link href="/billing" className="rounded-full bg-ink px-3 py-1 text-xs font-bold text-paper">Upgrade</Link>
          )}
        </SettingRow>
      </div>

      {/* The card in the air: a fixed copy under the finger, outside any
          transformed parent so it tracks the pointer exactly. */}
      {drag
        ? createPortal(
            (() => {
              const b = blocks.find((x) => x.id === drag.id);
              if (!b) return null;
              return (
                <div
                  ref={ghostRef}
                  aria-hidden="true"
                  className="pointer-events-none fixed top-0 left-0 z-[80] will-change-transform"
                  style={{ width: drag.w }}
                >
                  <div className="flex rotate-1 scale-[1.03] items-center gap-2 rounded-2xl bg-surface p-2 pr-1.5 shadow-[0_22px_44px_-14px_rgba(0,0,0,0.55)] ring-1 ring-ink/15">
                    <span className="grid h-10 w-5 shrink-0 place-items-center text-faint">
                      <GripVertical className="h-4 w-4" />
                    </span>
                    <span className={`flex min-w-0 flex-1 items-center gap-3 ${b.visible ? '' : 'opacity-45'}`}>
                      {blockIcon(b)}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold text-ink">{blockName(b)}</span>
                        <span className="block truncate text-xs text-faint">{blockMeta(b)}</span>
                      </span>
                    </span>
                    <span className={`relative h-6 w-10 shrink-0 rounded-full ${b.visible ? 'bg-[#2E9E5B]' : 'bg-line'}`}>
                      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow ${b.visible ? 'left-[1.125rem]' : 'left-0.5'}`} />
                    </span>
                    <span className="w-8 shrink-0" />
                  </div>
                </div>
              );
            })(),
            document.querySelector('[data-theme-root]') ?? document.body,
          )
        : null}
    </>
  );

  /* A form page's main panel: its one form, and what shows around it. */
  const formPanel = (
    <>
      <PanelHead title="Form" sub="One form is the whole page, like Google Forms" />
      {formBlock ? (
        <>
          <button type="button" onClick={() => select(formBlock)} className="flex w-full items-center gap-3 rounded-3xl bg-surface p-4 text-left transition hover:ring-1 hover:ring-line">
            {blockIcon(formBlock, 'h-14 w-14')}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-base font-extrabold tracking-tight text-ink">{formBlock.title.trim() || 'Untitled form'}</span>
              <span className="mt-0.5 block text-xs text-muted">{blockSummary(formBlock)} · banner, title, questions and thank-you message</span>
            </span>
            <span className="btn btn-bolt btn-sm shrink-0"><Pencil className="h-3.5 w-3.5" aria-hidden="true" />Edit</span>
          </button>
          {formBlock.visible ? null : (
            <div className="mt-3 flex items-center gap-3 rounded-2xl bg-accent-soft px-4 py-3 text-sm text-[#1C1A14]">
              <span className="min-w-0 flex-1 font-semibold">The form is hidden, so the page shows “not ready yet”.</span>
              <button type="button" onClick={() => void toggle(formBlock)} disabled={busy} className="btn btn-sm bg-ink text-card">Show it</button>
            </div>
          )}
        </>
      ) : (
        <div className="rounded-3xl border-2 border-dashed border-line px-6 py-10 text-center">
          <p className="font-display text-lg font-extrabold tracking-tight text-ink">No form yet</p>
          <p className="mx-auto mt-1 max-w-xs text-sm text-muted">Add it: a banner, your questions and the button. It shows on the phone as you go.</p>
          <button type="button" onClick={() => addNew('form', { title: 'Untitled form' })} className="btn btn-bolt mt-4 h-11 !px-5">
            <Plus className="h-4 w-4" aria-hidden="true" />Add the form
          </button>
        </div>
      )}
      <div className="mt-6 space-y-3 border-t border-line/70 pt-5">
        <SettingRow title="Profile above the form" hint="Your picture, name and bio (edit them in Header)">
          <Switch phone="green" on={!!prof.formHeader} onChange={(on) => setProfile({ formHeader: on ? true : undefined })} label="Show my profile above the form" />
        </SettingRow>
        <SettingRow title="Sosial footer" hint={canHideBranding ? '“Made with Sosial” at the bottom' : 'Paid plans can hide it'}>
          {canHideBranding ? (
            <Switch phone="green" on={page.show_branding} onChange={(on) => void savePage({ show_branding: on })} label="Show the Made with Sosial footer" />
          ) : (
            <Link href="/billing" className="rounded-full bg-ink px-3 py-1 text-xs font-bold text-paper">Upgrade</Link>
          )}
        </SettingRow>
      </div>
      <p className="mt-4 text-xs text-faint">Answers arrive in Insights, where you can export them to Excel or CSV. To make this a link in bio again, use Settings › Page type.</p>
    </>
  );

  const blockPanel = draft ? (() => {
    const b = blocks.find((x) => x.id === draft.id);
    const pendingNow = isPending(draft.id);
    const Fields = BLOCK_EDITORS[draft.kind];
    const n = b ? clicksOf(b) : null;
    const tabs: { id: BlockTab; label: string }[] = [
      { id: 'details', label: 'Details' },
      { id: 'style', label: 'Style' },
      ...(!pendingNow && BLOCKS[draft.kind].clicks ? [{ id: 'insights' as const, label: 'Insights' }] : []),
      ...(!pendingNow && draft.kind === 'form' ? [{ id: 'responses' as const, label: 'Responses' }] : []),
    ];
    const shownTab = tabs.some((t) => t.id === blockTab) ? blockTab : 'details';
    // A block's size follows the layout of the tab it lives in.
    const blockGrid = pageLayout.tabs && blockTabOf(draft) === 'shop' ? shopPageLayout : pageLayout;
    return (
      <section aria-label={`${KIND_LABEL(draft.kind)} settings`} onKeyDown={(e) => { if (e.key === 'Escape') select(null); }}>
        {/* Back, name and tabs stay put while the settings scroll. */}
        <div className="sticky top-0 z-20 -mx-4 -mt-4 mb-5 rounded-t-[2rem] border-b border-line/60 bg-card/95 px-4 pb-3 pt-4 backdrop-blur sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6 [&>div]:mb-3">
        <PanelHead
          onBack={() => select(null)}
          title={pendingNow ? `New ${kindInText(draft.kind)}` : blockName(draft)}
          sub={KIND_LABEL(draft.kind)}
          aside={
            b ? (
              <>
                <Switch phone="green" on={b.visible} onChange={() => void toggle(b)} label={b.visible ? 'Hide it' : 'Show it'} disabled={busy} />
                <Kebab
                  label="More"
                  items={[
                    { label: 'Duplicate', icon: <Copy className="h-4 w-4" aria-hidden="true" />, onClick: () => void duplicate(b), disabled: atLayerCap },
                    { label: 'Delete', icon: <Trash2 className="h-4 w-4" aria-hidden="true" />, onClick: () => void remove(b), danger: true },
                  ]}
                />
              </>
            ) : undefined
          }
        />
        <div className="mb-5 grid rounded-full bg-surface p-1 text-sm font-semibold" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }} role="tablist" aria-label="Block">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={shownTab === t.id} onClick={() => setBlockTab(t.id)} className={`h-9 rounded-full transition ${shownTab === t.id ? 'bg-card text-ink shadow-sm' : 'text-soft hover:text-ink'}`}>
              {t.label}
            </button>
          ))}
        </div>
        </div>
        {shownTab === 'details' ? (
          <>
            <Fields edit={draft} set={editDraft} images={images} onPhoto={() => void openPicker('block')} onPhoto2={() => void openPicker('block2')} onItemPhoto={(i) => { pickItem.current = i; void openPicker('item'); }} onSlidePhoto={(i) => { pickSlide.current = i; void openPicker('slide'); }} onQuestionMedia={(i) => { pickQuestion.current = i; void openPicker('question'); }} onSave={() => void saveDraft()} />
            {blockGrid.mode === 'grid' && blockSpot(draft) === 'links' ? (
              <BlockSize
                layout={draft.layout ?? {}}
                kindDefault={BLOCKS[draft.kind].grid}
                cols={blockGrid.cols}
                colsSm={blockGrid.colsSm}
                onChange={(patch) => editDraft({ layout: patch ? cleanBlockLayout({ ...(draftRef.current?.layout ?? {}), ...patch }) : {} })}
              />
            ) : null}
            {pageLayout.tabs && BLOCKS[draft.kind].zone === 'body' && blockSpot(draft) === 'links' ? (
              <BlockTabPicker
                layout={draft.layout ?? {}}
                onChange={(tab) => editDraft({ layout: cleanBlockLayout({ ...(draftRef.current?.layout ?? {}), tab }) })}
              />
            ) : null}
          </>
        ) : null}
        {shownTab === 'style' ? (
          <>
            {isStylable(draft.kind) ? (
              <ButtonStyleFields key={draft.id} alwaysOpen style={draft.style ?? {}} kind={draft.kind} images={images} pageButton={resolved.tokens.button} onChange={editStyle} onPicture={() => void openPicker('icon')} iconPicker={pickFor === 'icon' ? pickerCard : undefined} />
            ) : draft.kind === 'form' ? (
              <FormButtonFields data={draft.data ?? {}} pageAccent={{ color: resolved.accent, text: resolved.accentFg, radius: resolved.radius }} onChange={(patch) => editDraft({ data: { ...(draftRef.current?.data ?? {}), ...patch } })} />
            ) : draft.kind === 'faq' ? (
              <CardStyleFields style={draft.style ?? {}} pageCard={{ material: resolved.tokens.card.material, color: resolved.tokens.card.color, text: resolved.tokens.card.text }} onChange={editStyle} />
            ) : (
              <p className="text-sm text-muted">This block follows the page’s cards. Change them in Design → Buttons.</p>
            )}
            <BlockMotionFields key={`m-${draft.id}`} alwaysOpen style={draft.style ?? {}} onChange={editStyle} />
          </>
        ) : null}
        {shownTab === 'responses' && b ? <LinkFormResponses key={b.id} blockId={b.id} /> : null}
        {shownTab === 'insights' && b ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              {[
                ['Clicks', n === null ? '…' : String(n)],
                ['Click rate', analytics ? ctr(analytics.totals.views, n ?? 0) : '…'],
              ].map(([label, value]) => (
                <div key={label} className="rounded-2xl bg-surface px-4 py-3">
                  <p className="text-xs text-faint">{label}</p>
                  <p className="mt-0.5 font-display text-2xl font-extrabold tabular-nums text-ink">{value}</p>
                </div>
              ))}
            </div>
            {analytics && analytics.totals.clicks ? (
              <div>
                <div className="flex justify-between text-xs text-soft"><span>Share of all clicks</span><span className="tabular-nums">{Math.round(((n ?? 0) / analytics.totals.clicks) * 100)}%</span></div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface"><div className="h-full rounded-full bg-accent" style={{ width: `${((n ?? 0) / analytics.totals.clicks) * 100}%` }} /></div>
              </div>
            ) : null}
            <p className="text-xs text-faint">The last {range === 365 ? 'year' : `${range} days`}. <button type="button" onClick={() => goView('insights')} className="font-semibold underline">All insights</button></p>
          </div>
        ) : null}
        <p role="status" className={`mt-4 text-xs ${draftError ? 'font-semibold text-[#9F2F2D] dark:text-[#F2A8A8]' : 'text-faint'}`}>
          {draftError ?? (draftSaving ? 'Saving…' : pendingNow ? 'Fill this in and it joins your page.' : 'Changes save to your draft as you type.')}
        </p>
        {pendingNow ? (
          <div className="mt-3 flex justify-end">
            <button type="button" onClick={() => select(null)} className="btn btn-ghost btn-sm">Cancel</button>
          </div>
        ) : b && !b.visible ? (
          <p className="mt-1 text-xs text-faint">Hidden: visitors don’t see it.</p>
        ) : null}
        {pickFor === 'block' || pickFor === 'block2' || pickFor === 'item' || pickFor === 'slide' || pickFor === 'question' ? <div className="mt-5">{pickerCard}</div> : null}
      </section>
    );
  })() : null;

  // The page's alignment (Design → Text): the header lines up with it, so the
  // Header panel shows it, sets it, and draws its layout pictures to match.
  const align: TextAlign = resolved?.tokens.align ?? 'center';
  const alignItems = align === 'left' ? 'items-start' : align === 'right' ? 'items-end' : 'items-center';
  const alignJustify = align === 'left' ? 'justify-start' : align === 'right' ? 'justify-end' : 'justify-center';
  const headerPanel = (
    <>
      <PanelHead title="Header" sub="Who you are, at the top of your page" />
      <GroupLabel>Layout</GroupLabel>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Header layout">
        {([
          ['classic', 'Classic'],
          ['side', 'Side by side'],
          ['banner', 'Banner'],
          ['hero', 'Hero'],
          ['poster', 'Poster'],
          ['blob', 'Blob'],
        ] as const).map(([v, label]) => {
          const on = headerLayout === v;
          const big = v === 'hero' || v === 'poster' || v === 'blob';
          // Little drawings of each layout: the picture in ink, the name and bio as bars.
          const nameBar = <span className={`rounded bg-ink/60 ${big ? 'h-2 w-12' : 'h-1.5 w-10'}`} />;
          const bioBar = <span className="h-1.5 w-7 rounded bg-ink/25" />;
          return (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                if (v === 'banner') return prof.cover ? setProfile({ header: undefined }) : void openPicker('cover');
                setProfile({ header: v === 'classic' ? undefined : v, cover: undefined });
                // A big picture needs a picture: offer to pick one.
                if (big && !page.avatar_media_id) void openPicker('avatar');
              }}
              className={`rounded-2xl p-2 text-center transition ${on ? 'bg-accent-soft ring-2 ring-accent' : 'bg-surface hover:bg-line-soft'}`}
            >
              <span className={`relative mx-auto flex h-16 w-full flex-col justify-center gap-1 overflow-hidden rounded-xl bg-card px-2 ${v === 'side' ? '' : alignItems}`}>
                {v === 'banner' ? <span className="absolute inset-x-0 top-0 h-6 bg-bolt/70" /> : null}
                {v === 'side' ? (
                  <span className={`flex w-full items-center gap-1 sm:gap-1.5 ${alignJustify}`}>
                    <span className="h-5 w-5 shrink-0 rounded-full bg-ink/80 sm:h-6 sm:w-6" />
                    <span className="flex w-5 shrink-0 flex-col gap-1 sm:w-8"><span className="h-1.5 w-full rounded bg-ink/60" /><span className="h-1.5 w-[70%] rounded bg-ink/25" /></span>
                  </span>
                ) : v === 'hero' ? (
                  <>
                    <span className="absolute inset-x-0 top-0 h-11 bg-gradient-to-b from-ink/80 to-transparent" />
                    <span className="relative mt-6 flex flex-col gap-1" style={{ alignItems: 'inherit' }}>{nameBar}{bioBar}</span>
                  </>
                ) : v === 'poster' ? (
                  <>
                    {nameBar}
                    <span className="h-7 w-9 rounded-t-md bg-gradient-to-b from-ink/80 to-ink/10" />
                  </>
                ) : v === 'blob' ? (
                  <>
                    <span className="h-7 w-9 bg-ink/80" style={{ borderRadius: '58% 42% 55% 45% / 52% 60% 40% 48%' }} />
                    {nameBar}
                  </>
                ) : (
                  <>
                    <span className={`relative h-6 w-6 rounded-full bg-ink/80 ${v === 'banner' ? 'ring-2 ring-card' : ''}`} />
                    {nameBar}
                    {bioBar}
                  </>
                )}
              </span>
              <span className="mt-1.5 block text-xs font-semibold text-ink">{label}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl bg-surface px-4 py-2.5">
        <span className="min-w-0 flex-1 basis-40">
          <span id="lp-head-align" className="block text-sm font-semibold text-ink">Alignment</span>
          <span className="block text-xs text-faint">Also lines up your text and buttons</span>
        </span>
        <span className="inline-flex shrink-0 rounded-full bg-card p-0.5 text-xs font-semibold" role="radiogroup" aria-labelledby="lp-head-align">
          {(['left', 'center', 'right'] as TextAlign[]).map((a) => (
            <button
              key={a}
              type="button"
              role="radio"
              aria-checked={align === a}
              onClick={() => setTune({ align: a === 'center' ? undefined : a })}
              className={`rounded-full px-3 py-1 capitalize transition ${align === a ? 'bg-accent text-[#1C1A14] shadow-sm' : 'text-soft hover:text-ink'}`}
            >
              {a}
            </button>
          ))}
        </span>
      </div>
      {prof.cover ? (
        <div className="mt-3 flex items-center gap-3">
          <span className="relative block aspect-[3/1] w-32 overflow-hidden rounded-xl bg-surface">
            {(() => {
              const u = prof.cover.kind === 'video' ? images[`poster:${prof.cover.media_id}`] : images[`cover:${prof.cover.media_id}`] ?? images[prof.cover.media_id];
              // eslint-disable-next-line @next/next/no-img-element
              return u ? <img src={u} alt="" className="h-full w-full object-cover" /> : null;
            })()}
            {prof.cover.kind === 'video' ? <Film className="absolute bottom-1 right-1 h-3.5 w-3.5 text-white drop-shadow" aria-hidden="true" /> : null}
          </span>
          <button type="button" onClick={() => void openPicker('cover')} className="btn btn-ghost btn-sm">Change banner</button>
          <button type="button" onClick={() => setProfile({ cover: undefined })} className="btn btn-ghost btn-sm">Remove</button>
        </div>
      ) : null}

      <GroupLabel>Profile image</GroupLabel>
      <div id="lp-picture" className="flex scroll-mt-20 items-center gap-4 rounded-3xl bg-surface p-3">
        <button type="button" onClick={() => void openPicker('avatar')} className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-full bg-card" aria-label="Change profile image">
          {page.avatar_media_id && images[page.avatar_media_id] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={images[page.avatar_media_id]} alt="" className="h-full w-full object-cover" />
          ) : (
            <ImagePlus className="h-5 w-5 text-faint" aria-hidden="true" />
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-wrap gap-2">
          <button type="button" onClick={() => void openPicker('avatar')} className="btn btn-bolt btn-sm">{page.avatar_media_id ? 'Change' : 'Add image'}</button>
          {page.avatar_media_id ? <button type="button" onClick={() => void savePage({ avatar_media_id: null })} className="btn btn-ghost btn-sm">Remove</button> : null}
        </div>
        <Switch phone="green" on={prof.avatar !== 'hide'} onChange={(on) => setProfile({ avatar: on ? undefined : 'hide' })} label="Show the profile image" />
      </div>
      {pickFor === 'avatar' || pickFor === 'cover' ? <div className="mt-4">{pickerCard}</div> : null}

      <GroupLabel>Words</GroupLabel>
      <div className="space-y-2">
        <label className="block rounded-2xl bg-surface px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-title">
          <span className="flex justify-between text-xs text-faint"><span>Title</span><span className="tabular-nums">{title.length} / 80</span></span>
          <input id="lp-title" value={title} onChange={(e) => setTitle(e.target.value.slice(0, 80))} onBlur={() => saveField({ title: title.trim() })} placeholder={`@${page.handle}`} className="w-full bg-transparent text-sm font-semibold text-ink focus:outline-none" />
        </label>
        <label className="block rounded-2xl bg-surface px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-bio">
          <span className="flex justify-between text-xs text-faint"><span>Bio</span><span className="tabular-nums">{bio.length} / 300</span></span>
          <textarea id="lp-bio" value={bio} onChange={(e) => setBio(e.target.value.slice(0, 300))} onBlur={() => saveField({ bio: bio.trim() })} rows={3} placeholder="Take a bite, want more bites 🍜" className="w-full resize-none bg-transparent text-sm text-ink focus:outline-none" />
        </label>
        <label className="block rounded-2xl bg-surface px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-headline">
          <span className="block text-xs text-faint">Line under your name <span className="opacity-70">(optional)</span></span>
          <input id="lp-headline" value={headline} onChange={(e) => setHeadline(e.target.value.slice(0, PROFILE_MAX.headline))} onBlur={() => setProfile({ headline: headline.trim() || undefined })} placeholder="Home cook · Kuala Lumpur" className="w-full bg-transparent text-sm text-ink focus:outline-none" />
        </label>
        <label className="block rounded-2xl bg-surface px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-location">
          <span className="block text-xs text-faint">Location <span className="opacity-70">(optional)</span></span>
          <input id="lp-location" value={place} onChange={(e) => setPlace(e.target.value.slice(0, PROFILE_MAX.location))} onBlur={() => setProfile({ location: place.trim() || undefined })} placeholder="Kuala Lumpur" className="w-full bg-transparent text-sm text-ink focus:outline-none" />
        </label>
      </div>

      <GroupLabel>Social icons</GroupLabel>
      <div className="rounded-3xl bg-surface p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {socials.map((s) => {
            const p = socialBrand(s);
            return (
              <button key={s.id} type="button" onClick={() => { setView('content'); select(s); }} title={`Edit ${blockName(s)}`} aria-label={`Edit ${blockName(s)}`} className="grid h-9 w-9 place-items-center rounded-full bg-card hover:scale-105">
                {p && BRANDS.has(p) ? <BrandIcon provider={p as BrandProvider} className="h-4 w-4" /> : <Users className="h-4 w-4 text-ink" aria-hidden="true" />}
              </button>
            );
          })}
          <button type="button" onClick={() => openAdd('social')} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-3 text-xs font-semibold text-ink hover:ring-1 hover:ring-line">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />Add icon
          </button>
          {socials.length ? (
            <button type="button" onClick={() => { select(null); setView('socials'); }} className="inline-flex h-9 items-center rounded-full bg-card px-3 text-xs font-semibold text-ink hover:ring-1 hover:ring-line">
              Reorder
            </button>
          ) : null}
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span id="lp-socials-pos" className="text-sm font-semibold text-ink">Position</span>
          <Segments<'top' | 'bottom'>
            label="Social icon position"
            value={prof.socials === 'bottom' ? 'bottom' : 'top'}
            options={[{ value: 'top', label: 'Under the bio' }, { value: 'bottom', label: 'At the bottom' }]}
            onChange={(v) => setProfile({ socials: v === 'bottom' ? 'bottom' : undefined })}
          />
        </div>
      </div>

      <div className="mt-6">
        <BadgeCard
          on={!!prof.badge}
          handle={page.handle}
          status={badgeStatus}
          matched={badgeStatus ? verifiedAccounts(page.handle, blocks, badgeStatus.accounts) : []}
          checking={badgeChecking}
          onToggle={(on) => setProfile({ badge: on ? true : undefined })}
          onCheck={() => void recheckBadge()}
        />
      </div>

    </>
  );

  const qrPanel = (
    <>
      <PanelHead title="QR code" sub="The corner button, and the wheel behind it" />
      <QrCard
        picked={prof.qr ?? []}
        look={prof.qrLook ?? {}}
        accent={resolved?.accent ?? '#FFC62E'}
        blocks={blocks}
        name={blockName}
        onChange={(qr, qrLook) => setProfile({ qr: qr.length ? qr : undefined, qrLook: Object.keys(qrLook).length ? qrLook : undefined })}
      />
    </>
  );

  const themeCard = (k: keyof typeof THEMES, onClick: () => void, on: boolean) => {
    const l = resolveLook(k, {});
    return (
      <button key={k} type="button" onClick={onClick} aria-pressed={on} className="group text-center">
        <span
          className={`relative flex aspect-[4/5] w-full flex-col justify-between overflow-hidden rounded-2xl p-2.5 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)] transition ${on ? 'ring-2 ring-accent ring-offset-2 ring-offset-[var(--color-card)]' : 'group-hover:-translate-y-0.5'}`}
          style={{ background: l.background }}
        >
          <span className="text-left text-[22px] font-bold leading-none" style={{ fontFamily: `'${THEMES[k].font}', sans-serif`, color: l.fg }}>Aa</span>
          <span className="lp-root block !min-h-0 !p-0" style={{ ...(l.vars as CSSProperties), background: 'transparent' }}>
            <span className="lp-btn block h-5 w-full" />
          </span>
        </span>
        <span className="mt-1.5 block truncate text-xs font-semibold text-soft">{THEMES[k].label}</span>
      </button>
    );
  };

  const designRoot = (
    <>
      <PanelHead title="Design" sub="How your page looks. Every change shows on the phone." />
      <button type="button" onClick={() => setDesignSub('theme')} className="group flex w-full items-center gap-4 rounded-3xl bg-surface p-3 text-left transition hover:bg-line-soft">
        <span className="relative flex h-20 w-16 shrink-0 flex-col justify-between overflow-hidden rounded-2xl p-2" style={{ background: resolved.background }}>
          <span className="text-base font-bold leading-none" style={{ fontFamily: `'${resolved.font}', sans-serif`, color: resolved.fg }}>Aa</span>
          <span className="lp-root block !min-h-0 !p-0" style={{ ...(resolved.vars as CSSProperties), background: 'transparent' }}><span className="lp-btn block h-3.5 w-full" /></span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold text-faint">Theme</span>
          <span className="block truncate font-display text-lg font-extrabold tracking-tight text-ink">{currentStyle(page.theme, page.appearance)?.label ?? (Object.keys(page.appearance).length ? `${theme.label}, customised` : theme.label)}</span>
          <span className="block text-xs text-muted">Themes, styles and templates</span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden="true" />
      </button>
      <GroupLabel>Customise</GroupLabel>
      <div className="space-y-0.5">
        <NavRow icon={<Image className="h-[18px] w-[18px]" aria-hidden="true" />} preview={<span className="h-full w-full" style={{ background: resolved.background }} />} label="Wallpaper" value={BG_KINDS.find((k) => k.value === resolved.bgKind)?.label} onClick={() => setDesignSub('wallpaper')} />
        <NavRow icon={<Box className="h-[18px] w-[18px]" aria-hidden="true" />} label="Buttons" value={`${MATERIALS.find((m) => m.value === resolved.tokens.button.material)?.label ?? ''} · ${resolved.tokens.button.radius >= PILL ? 'pill' : resolved.tokens.button.radius === 0 ? 'square' : 'rounded'}`} onClick={() => setDesignSub('buttons')} />
        <NavRow icon={<Type className="h-[18px] w-[18px]" aria-hidden="true" />} preview={<span className="text-sm font-bold text-ink" style={{ fontFamily: `'${resolved.font}', sans-serif` }}>Aa</span>} label="Text" value={resolved.font} onClick={() => setDesignSub('text')} />
        <NavRow icon={<LayoutGrid className="h-[18px] w-[18px]" aria-hidden="true" />} label="Layout" value={pageLayout.mode === 'grid' ? `Bento, ${pageLayout.cols} columns` : 'Stack'} onClick={() => setDesignSub('layout')} />
        <NavRow icon={<Smile className="h-[18px] w-[18px]" aria-hidden="true" />} preview={stickers.length ? (stickers[0].g ? <img src={stickers[0].g} alt="" className="h-6 w-6 object-contain" /> : <span className="text-lg leading-none">{stickers[0].e}</span>) : undefined} label="Stickers" value={stickers.length ? `${stickers.length} on the page` : 'Decorate your page'} onClick={() => setDesignSub('stickers')} />
        <NavRow icon={<Zap className="h-[18px] w-[18px]" aria-hidden="true" />} label="Footer" value={page.show_branding ? 'Made with Sosial' : 'Hidden'} onClick={() => setDesignSub('footer')} />
      </div>
      <div className="mt-6 rounded-3xl bg-accent-soft p-4">
        <p className="text-sm font-bold text-ink">Feeling stuck?</p>
        <p className="mt-0.5 text-xs text-soft">Shuffle mixes a theme, a button material and a font. Ctrl+Z goes back.</p>
        <button type="button" onClick={shuffle} className="btn btn-bolt btn-sm mt-3 gap-1.5"><Shuffle className="h-3.5 w-3.5" aria-hidden="true" />Shuffle</button>
      </div>
    </>
  );

  const designSubPanel = (() => {
    const back = () => setDesignSub(null);
    switch (designSub) {
      case 'theme':
        return (
          <>
            <PanelHead
              onBack={back}
              title="Theme"
              aside={<button type="button" onClick={shuffle} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-semibold text-ink hover:bg-line-soft"><Shuffle className="h-3.5 w-3.5" aria-hidden="true" />Shuffle</button>}
            />
            <div className="mb-5 grid grid-cols-3 rounded-full bg-surface p-1 text-sm font-semibold" role="tablist" aria-label="Start from">
              {([['themes', 'Themes'], ['styles', 'Styles'], ['templates', 'Templates']] as const).map(([v, label]) => (
                <button key={v} type="button" role="tab" aria-selected={lookTab === v} onClick={() => setLookTab(v)} className={`h-9 rounded-full transition ${lookTab === v ? 'bg-card text-ink shadow-sm' : 'text-soft hover:text-ink'}`}>{label}</button>
              ))}
            </div>
            {lookTab === 'themes' ? (
              <>
                <p className="mb-3 text-xs text-muted">Colours, buttons and a font that go together. Pick one, then customise anything.</p>
                <div className="grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-4">
                  <button type="button" onClick={() => setDesignSub('wallpaper')} className="group text-center">
                    <span className={`grid aspect-[4/5] w-full place-items-center rounded-2xl border-2 border-dashed px-2 text-xs font-bold text-ink transition ${Object.keys(page.appearance).length ? 'border-accent bg-accent-soft' : 'border-line group-hover:border-ink'}`}>
                      <span className="flex flex-col items-center gap-1"><PaintBucket className="h-5 w-5" aria-hidden="true" />Custom</span>
                    </span>
                    <span className="mt-1.5 block text-xs font-semibold text-soft">Make your own</span>
                  </button>
                  {(Object.keys(THEMES) as (keyof typeof THEMES)[]).map((k) => themeCard(k, () => void savePage({ theme: k, appearance: stickers.length ? { stickers } : {} }), page.theme === k && Object.keys(page.appearance).every((x) => x === 'stickers')))}
                </div>
              </>
            ) : null}
            {lookTab === 'styles' ? (
              <>
                <p className="mb-3 text-xs text-muted">A whole look in one click: glass, clay, chrome, risograph, cut paper, neon, pixel… Mix after: buttons and cards can each take another style’s material.</p>
                <div className="grid grid-cols-2 gap-2.5">
                  {STYLES.map((st) => {
                    const l = resolveLook(st.theme, st.appearance);
                    const on = currentStyle(page.theme, page.appearance)?.id === st.id;
                    return (
                      <button key={st.id} type="button" onClick={() => void savePage({ theme: st.theme, appearance: structuredClone(st.appearance) })} aria-pressed={on} title={st.blurb} className={`group overflow-hidden rounded-2xl text-left transition ${on ? 'ring-2 ring-accent ring-offset-2 ring-offset-[var(--color-card)]' : 'hover:-translate-y-0.5'}`}>
                        <span className="lp-root flex h-24 flex-col justify-center gap-1.5 px-3" style={{ ...(l.vars as CSSProperties), background: l.background }}>
                          <span className="lp-btn block h-6 w-full" />
                          <span className="flex gap-1.5"><span className="lp-btn block h-6 flex-1" /><span className="lp-card block h-6 flex-1" /></span>
                        </span>
                        <span className="block bg-surface px-2.5 py-1.5">
                          <span className="block truncate text-xs font-bold text-ink">{st.label}</span>
                          <span className="block truncate text-[11px] text-faint">{st.blurb}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}
            {lookTab === 'templates' ? (
              <TemplatesCard gallery={gallery} mine={mine} handle={page.handle} sharing={sharing} onUse={startFromTemplate} onShare={(x) => void shareLook(x)} onDelete={(t) => void removeTemplate(t)} />
            ) : null}
          </>
        );
      case 'wallpaper': {
        // The ASCII wallpaper's second ink rides along when another colour changes.
        const asciiInk = resolved.bgKind === 'ascii' ? { color3: resolved.bgColor3.slice(0, 7) } : {};
        return (
          <>
            <PanelHead onBack={back} title="Wallpaper" sub="What’s behind everything" />
            <GroupLabel>Wallpaper style</GroupLabel>
            <div className="grid grid-cols-4 gap-x-2.5 gap-y-3 sm:grid-cols-5">
              {BG_KINDS.map(({ value: kind, label }) => {
                const on = resolved.bgKind === kind;
                const alive = (BG_ALIVE as readonly string[]).includes(kind);
                const c2 =
                  kind === 'gradient' && resolved.bgKind !== 'gradient'
                    ? '#FFFFFF'
                    : alive && !(BG_ALIVE as readonly string[]).includes(resolved.bgKind) && resolved.bgKind !== 'gradient'
                      ? resolved.accent
                      : resolved.bgColor2;
                const pic = kind === 'image' && resolved.bgImageId ? images[`bg:${resolved.bgImageId}`] ?? images[resolved.bgImageId] : kind === 'video' && resolved.bgVideoId ? images[`poster:${resolved.bgVideoId}`] : undefined;
                const hasClip = kind === 'video' && !!resolved.bgVideoId;
                return (
                  <button key={kind} type="button" onClick={() => (kind === 'image' ? void openPicker('bg') : kind === 'video' ? void openPicker('bgvideo') : setLook({ bg: { kind, color: resolved.bgColor, color2: c2, ...(kind === 'ascii' ? { color3: resolved.bgKind === 'ascii' ? resolved.bgColor3 : secondInk(c2, resolved.accent) } : {}) } }))} aria-pressed={on} className="group text-center">
                    <span
                      className={`relative grid aspect-square w-full place-items-center overflow-hidden rounded-2xl shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)] transition ${on ? 'ring-2 ring-accent ring-offset-2 ring-offset-[var(--color-card)]' : 'group-hover:scale-[1.03]'} ${bgUsesMedia(kind) && !pic && !hasClip ? 'border-2 border-dashed border-line' : ''}`}
                      style={bgUsesMedia(kind) ? (pic ? { background: `url("${pic}") center / cover no-repeat` } : hasClip ? { background: resolved.bgColor } : undefined) : { background: bgCss(kind, resolved.bgColor, c2, kind === 'ascii' ? (resolved.bgKind === 'ascii' ? resolved.bgColor3 : secondInk(c2, resolved.accent)) : c2) }}
                    >
                      {alive ? (
                        <span title="Moves" className="absolute right-1.5 top-1.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-black/30 text-white backdrop-blur-sm">
                          <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                        </span>
                      ) : null}
                      {kind === 'image' && !pic ? <ImagePlus className="h-5 w-5 text-faint" aria-hidden="true" /> : null}
                      {kind === 'video' && !pic ? <Film className={`h-5 w-5 ${hasClip ? 'text-white/80' : 'text-faint'}`} aria-hidden="true" /> : null}
                    </span>
                    <span className="mt-1 block truncate text-[11px] font-semibold text-soft">{label}</span>
                  </button>
                );
              })}
            </div>
            {pickFor === 'bg' || pickFor === 'bgvideo' ? <div className="mt-4">{pickerCard}</div> : null}
            <p className="mt-3 flex items-center gap-1.5 text-[11px] text-faint">
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              Sparkles mark wallpapers that move on their own.
            </p>
            <GroupLabel>Colours</GroupLabel>
            {isParallaxBg(resolved.bgKind) ? (
              <p className="rounded-2xl bg-surface px-3 py-2.5 text-xs text-muted">
                This scene has its own colours. Add an overlay below to tint it.
              </p>
            ) : (
              <div className="flex flex-wrap gap-5">
                <ColorField
                  id="lp-bg1"
                  label={BG_COLOUR_LABELS[resolved.bgKind]?.[0] ?? 'Background colour'}
                  value={resolved.bgColor}
                  onChange={(v) => setLook({ bg: { kind: resolved.bgKind, color: v, color2: resolved.bgColor2.slice(0, 7), ...asciiInk, ...(resolved.bgImageId ?? resolved.bgVideoId ? { media_id: (resolved.bgImageId ?? resolved.bgVideoId)! } : {}) } })}
                />
                {resolved.bgKind !== 'flat' && !bgUsesMedia(resolved.bgKind) ? (
                  <ColorField id="lp-bg2" label={BG_COLOUR_LABELS[resolved.bgKind]?.[1] || 'Pattern colour'} value={resolved.bgColor2.slice(0, 7)} onChange={(v) => setLook({ bg: { kind: resolved.bgKind, color: resolved.bgColor, color2: v, ...asciiInk } })} />
                ) : null}
                {resolved.bgKind === 'ascii' ? (
                  <ColorField id="lp-bg3" label="Second colour" value={resolved.bgColor3.slice(0, 7)} onChange={(v) => setLook({ bg: { kind: 'ascii', color: resolved.bgColor, color2: resolved.bgColor2.slice(0, 7), color3: v } })} />
                ) : null}
                {bgUsesMedia(resolved.bgKind) ? (
                  <div className="flex items-end"><button type="button" onClick={() => void openPicker(resolved.bgKind === 'video' ? 'bgvideo' : 'bg')} className="btn btn-ghost btn-sm">Change {resolved.bgKind === 'video' ? 'video' : 'image'}</button></div>
                ) : null}
              </div>
            )}
            {canMove(resolved.bgKind) ? (
              <div className="mt-5">
                <SettingRow
                  id="lp-motion-label"
                  title="Move with the phone"
                  hint={BG_MOTION_HINT[resolved.bgKind] ?? 'The background shifts as visitors tilt their phone (or move the mouse).'}
                >
                  <Switch phone="green" on={resolved.bgMotion} label="Move with the phone" onChange={() => setLook({ bg: { kind: resolved.bgKind, color: resolved.bgColor, color2: resolved.bgColor2.slice(0, 7), ...asciiInk, ...(resolved.bgImageId ? { media_id: resolved.bgImageId } : {}), motion: !resolved.bgMotion } })} />
                </SettingRow>
              </div>
            ) : null}
            {isParallaxBg(resolved.bgKind) ? (
              <div className="mt-5">
                <Slider
                  id="lp-parallax-speed"
                  label="Parallax speed"
                  min={TUNE.speed.min}
                  max={TUNE.speed.max}
                  step={TUNE.speed.step}
                  value={look.tune?.speed ?? TUNE.speed.def}
                  onChange={(v) => setTune({ speed: v === TUNE.speed.def ? undefined : v })}
                  text={tuneLabel('speed', look.tune?.speed ?? TUNE.speed.def)}
                  ariaValueText={`${tuneLabel('speed', look.tune?.speed ?? TUNE.speed.def)} scroll speed`}
                  {...(look.tune?.speed !== undefined ? { onReset: () => setTune({ speed: undefined }) } : {})}
                />
                <p className="mt-2 text-xs text-muted">How fast the layers scroll sideways. Tilt and mouse movement stay responsive.</p>
              </div>
            ) : null}
            <div className="mt-6">
              <BackgroundExtras appearance={look} bgKind={resolved.bgKind} bgColor={resolved.bgColor} images={images} onChange={(patch) => setLook(patch)} onDesktopPicture={() => void openPicker('bgdesktop')} />
            </div>
            {pickFor === 'bgdesktop' ? <div className="mt-4">{pickerCard}</div> : null}
          </>
        );
      }
      case 'buttons':
        return (
          <>
            <PanelHead onBack={back} title="Buttons" />
            <GroupLabel>Button style</GroupLabel>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Button style">
              {BUTTON_STYLES.map((m) => {
                const l = resolveLook(page.theme, { ...look, button: { ...look.button, style: m.value as ButtonStyle } });
                const on = resolved.tokens.button.material === m.value;
                return (
                  <button key={m.value} type="button" role="radio" aria-checked={on} onClick={() => setLook({ button: { ...look.button, style: m.value } })} className={`rounded-2xl p-1 text-center transition ${on ? 'bg-accent-soft ring-2 ring-accent' : 'hover:bg-surface'}`}>
                    <span className="lp-root block rounded-xl px-2.5 py-3" style={{ ...(l.vars as CSSProperties), background: resolved.background }}>
                      <span className="lp-btn block h-7 w-full" />
                    </span>
                    <span className="mt-1 block truncate text-[11px] font-semibold text-ink">{m.label}</span>
                  </button>
                );
              })}
            </div>
            <GroupLabel>Corner roundness</GroupLabel>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Corner roundness">
              {BUTTON_SHAPES.map((shape) => {
                const on = (look.button?.shape ?? theme.shape) === shape && look.tune?.btnRadius === undefined;
                return (
                  <button key={shape} type="button" role="radio" aria-checked={on} onClick={() => setLook({ button: { ...look.button, shape }, tune: look.tune ? (() => { const t = { ...look.tune }; delete t.btnRadius; return Object.keys(t).length ? t : undefined; })() : undefined })} className={`flex flex-col items-center gap-2 rounded-2xl p-3 transition ${on ? 'bg-accent-soft ring-2 ring-accent' : 'bg-surface hover:bg-line-soft'}`}>
                    <span className="block h-7 w-full border-2 border-ink bg-card" style={{ borderRadius: shape === 'square' ? 2 : shape === 'rounded' ? 9 : 999 }} />
                    <span className="text-xs font-semibold capitalize text-ink">{shape}</span>
                  </button>
                );
              })}
            </div>
            <GroupLabel>Colours</GroupLabel>
            <div className="flex flex-wrap gap-5">
              <ColorField id="lp-btn" label="Button colour" value={look.button?.color ?? theme.card} onChange={(v) => setLook({ button: { ...look.button, color: v } })} />
              <ColorField id="lp-btn-text" label="Button text colour" value={look.button?.text ?? theme.cardFg} onChange={(v) => setLook({ button: { ...look.button, text: v } })} />
            </div>
            <GroupLabel>Finish</GroupLabel>
            <Slider
              id="lp-btn-transparency"
              label="Fill transparency"
              min={TUNE.btnTransparency.min}
              max={TUNE.btnTransparency.max}
              step={TUNE.btnTransparency.step}
              value={look.tune?.btnTransparency ?? 0}
              onChange={(v) => setTune({ btnTransparency: v > 0 ? v : undefined })}
              text={`${look.tune?.btnTransparency ?? 0}%`}
              ariaValueText={`${look.tune?.btnTransparency ?? 0} percent see-through`}
            />
            <p className="mt-1 text-xs text-muted">Lets the wallpaper show through the fill. Words, border and shadow stay solid.</p>
            {resolved.tokens.button.shadowInk || resolved.tokens.card.shadowInk ? (
              <div className="mt-4 flex flex-wrap items-end gap-3">
                <ColorField
                  id="lp-shadow-ink"
                  label="Shadow ink"
                  value={look.tune?.shadowColor ?? resolved.tokens.button.shadowInk ?? resolved.tokens.card.shadowInk ?? '#000000'}
                  onChange={(v) => setTune({ shadowColor: v })}
                />
                {look.tune?.shadowColor ? (
                  <button type="button" onClick={() => setTune({ shadowColor: undefined })} className="mb-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">Auto</button>
                ) : (
                  <span className="mb-3 text-[11px] text-faint">Auto: the style’s own ink</span>
                )}
              </div>
            ) : null}
            <GroupLabel>Cards and panels</GroupLabel>
            <p className="-mt-1 mb-3 text-xs text-muted">FAQ, dropdowns and products.</p>
            <div className="mb-3 flex flex-wrap gap-5">
              <ColorField id="lp-card-colour" label="Card colour" value={resolved.tokens.card.color} onChange={(v) => setLook({ card: { ...look.card, color: v } })} />
              <ColorField id="lp-card-text" label="Card text colour" value={resolved.tokens.card.text} onChange={(v) => setLook({ card: { ...look.card, text: v } })} />
            </div>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Card material">
              {[{ value: '', label: 'Same as buttons' }, ...MATERIALS].map((m) => {
                const on = (look.card?.style ?? '') === m.value;
                return (
                  <button key={m.value || 'same'} type="button" role="radio" aria-checked={on} onClick={() => setLook({ card: m.value ? { ...look.card, style: m.value as Material } : look.card?.color || look.card?.text ? { color: look.card.color, text: look.card.text } : undefined })} className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${on ? 'bg-ink text-card' : 'bg-surface text-soft hover:text-ink'}`}>
                    {m.label}
                  </button>
                );
              })}
            </div>
            <div className="mt-4">
              <Slider
                id="lp-card-transparency"
                label="Card fill transparency"
                min={TUNE.cardTransparency.min}
                max={TUNE.cardTransparency.max}
                step={TUNE.cardTransparency.step}
                value={look.tune?.cardTransparency ?? 0}
                onChange={(v) => setTune({ cardTransparency: v > 0 ? v : undefined })}
                text={`${look.tune?.cardTransparency ?? 0}%`}
                ariaValueText={`${look.tune?.cardTransparency ?? 0} percent see-through`}
              />
            </div>
            <div className="mt-6">
              <FineTune tune={look.tune ?? {}} tokens={resolved.tokens} onChange={(tune) => setLook({ tune })} groups={['Shape', 'Depth']} title="Fine-tune" />
            </div>
          </>
        );
      case 'text':
        return (
          <>
            <PanelHead onBack={back} title="Text" />
            <GroupLabel>Page font</GroupLabel>
            <FontPicker id="lp-font" value={resolved.font} onChange={(f) => setLook({ font: f })} />
            <div className="mt-4">
              <ColorField id="lp-text" label="Page text colour" value={look.text ?? theme.fg} onChange={(v) => setLook({ text: v })} />
            </div>
            <GroupLabel>Title</GroupLabel>
            <SettingRow title="Its own font" hint="Your name in a different font from the rest">
              <Switch phone="green" on={!!look.title?.font} label="Give the title its own font" onChange={(on) => setLook({ title: on ? { ...look.title, font: resolved.font === 'DM Serif Display' ? 'Syne' : 'DM Serif Display' } : look.title?.color ? { color: look.title.color } : undefined })} />
            </SettingRow>
            {look.title?.font ? <div className="mt-3"><FontPicker id="lp-title-font" value={resolved.titleFont} onChange={(f) => setLook({ title: { ...look.title, font: f } })} /></div> : null}
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <ColorField id="lp-title-colour" label="Title colour" value={resolved.titleColor} onChange={(v) => setLook({ title: { ...look.title, color: v } })} />
              {look.title?.color ? <button type="button" onClick={() => setLook({ title: look.title?.font ? { font: look.title.font } : undefined })} className="mb-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">Same as text</button> : null}
            </div>
            <div className="mt-6">
              <FineTune tune={look.tune ?? {}} tokens={resolved.tokens} onChange={(tune) => setLook({ tune })} groups={['Text']} title="Size and spacing" />
            </div>
          </>
        );
      case 'layout':
        return (
          <>
            <PanelHead onBack={back} title="Layout" />
            <LayoutCard layout={page.layout ?? {}} onChange={(layout) => void savePage({ layout })} />
            <div className="mt-6">
              <FineTune tune={look.tune ?? {}} tokens={resolved.tokens} onChange={(tune) => setLook({ tune })} groups={['Layout']} title="Spacing and width" />
            </div>
          </>
        );
      case 'stickers':
        return (
          <>
            <PanelHead
              onBack={back}
              title="Stickers"
              sub={`${stickers.length} of ${STICKER_MAX} · drag to move, pick one to resize and rotate`}
              aside={stickers.length ? <button type="button" onClick={() => { setStickers([]); setSelectedSticker(null); }} className="rounded-full px-3 py-1.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">Clear all</button> : undefined}
            />
            {stickers.length ? (
              <div className="mb-2 rounded-3xl bg-surface p-3">
                <div className="flex flex-wrap gap-1.5">
                  {stickers.map((s, i) => (
                    <span key={`${i}-${s.e ?? s.g}`} className={`group relative grid h-11 w-11 place-items-center rounded-2xl text-2xl transition ${selectedSticker === i ? 'bg-card ring-2 ring-accent' : 'bg-card hover:bg-line-soft'}`}>
                      <button type="button" onClick={() => setSelectedSticker(i)} aria-label={`Select sticker ${i + 1}`} aria-pressed={selectedSticker === i} className="grid h-full w-full place-items-center rounded-2xl">
                        {s.g ? <img src={s.g} alt="" className="h-8 w-8 object-contain" /> : s.e}
                      </button>
                      <button type="button" onClick={() => { setStickers(stickers.filter((_, j) => j !== i)); if (selectedSticker === i) setSelectedSticker(null); }} aria-label={`Remove sticker ${i + 1}`} className="absolute -right-1 -top-1 grid h-5 w-5 place-items-center rounded-full bg-ink text-[10px] text-card opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100">
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
                {selectedSticker !== null && stickers[selectedSticker] ? (
                  <div className="mt-3 space-y-3 rounded-2xl bg-card p-3">
                    <Slider
                      id="lp-sticker-size"
                      label="Size"
                      min={STICKER_RANGE.s.min}
                      max={STICKER_RANGE.s.max}
                      step={2}
                      value={stickers[selectedSticker].s}
                      onChange={(v) => setStickers(stickers.map((x, j) => (j === selectedSticker ? { ...x, s: v } : x)))}
                      text={`${stickers[selectedSticker].s}px`}
                    />
                    <Slider
                      id="lp-sticker-rotate"
                      label="Rotation"
                      min={STICKER_RANGE.r.min}
                      max={STICKER_RANGE.r.max}
                      step={1}
                      value={stickers[selectedSticker].r}
                      onChange={(v) => setStickers(stickers.map((x, j) => (j === selectedSticker ? { ...x, r: v } : x)))}
                      text={`${stickers[selectedSticker].r}°`}
                    />
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-muted">Pick a sticker (or tap one on the phone) to resize and rotate it.</p>
                )}
                <button type="button" onClick={() => setStickers(stickers.reduce<Sticker[]>((acc, s) => [...acc, placeSticker(s, acc)], []).map((s, i) => ({ ...s, s: stickers[i].s, r: stickers[i].r })))} className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1.5 text-xs font-semibold text-ink hover:ring-1 hover:ring-line">
                  <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />Scatter again
                </button>
              </div>
            ) : (
              <p className="mb-2 text-sm text-muted">Pick a few to decorate your page. They land around your header; drag them on the phone, then resize and rotate them.</p>
            )}
            <GroupLabel>GIPHY <span className="font-semibold normal-case tracking-normal text-faint/80">· moving stickers</span></GroupLabel>
            <div className="mb-3 space-y-2">
              <input
                value={gifQuery}
                onChange={(e) => setGifQuery(e.target.value.slice(0, 80))}
                placeholder="Search GIPHY stickers"
                aria-label="Search GIPHY stickers"
                className="h-10 w-full rounded-xl bg-surface px-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-1 focus:ring-line"
              />
              {gifBusy && !gifResults.length ? <p className="text-xs text-muted">Loading GIPHY…</p> : null}
              {gifError ? <p className="text-xs text-muted">{gifError}</p> : null}
              {gifResults.length ? (
                <div className="grid grid-cols-4 gap-1.5">
                  {gifResults.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      disabled={stickers.length >= STICKER_MAX}
                      onClick={() => { setStickers([...stickers, placeSticker({ g: g.url }, stickers)]); setSelectedSticker(stickers.length); }}
                      aria-label={`Add ${g.title || 'GIPHY sticker'}`}
                      className="grid aspect-square place-items-center overflow-hidden rounded-2xl bg-card transition hover:scale-105 hover:bg-surface disabled:opacity-30"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={g.preview} alt="" loading="lazy" className="h-full w-full object-contain" />
                    </button>
                  ))}
                </div>
              ) : null}
              <p className="text-[10px] text-faint">Powered by GIPHY</p>
            </div>
            {STICKER_PACKS.map((pack) => (
              <div key={pack.id}>
                <GroupLabel>{pack.label} <span className="font-semibold normal-case tracking-normal text-faint/80">· {pack.blurb}</span></GroupLabel>
                <div className="grid grid-cols-8 gap-1">
                  {pack.items.map((e) => (
                    <button key={e} type="button" disabled={stickers.length >= STICKER_MAX} onClick={() => { setStickers([...stickers, placeSticker(e, stickers)]); setSelectedSticker(stickers.length); }} aria-label={`Add ${e}`} className="grid aspect-square place-items-center rounded-2xl text-[26px] transition hover:scale-110 hover:bg-surface disabled:opacity-30">
                      {e}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </>
        );
      case 'footer':
        return (
          <>
            <PanelHead onBack={back} title="Footer" />
            <SettingRow title="Made with Sosial" hint="The ⚡ logo top left and the line at the bottom of your page">
              {canHideBranding ? (
                <Switch phone="green" on={page.show_branding} onChange={(on) => void savePage({ show_branding: on })} label="Show Made with Sosial" />
              ) : (
                <Link href="/billing" className="rounded-full bg-ink px-3 py-1 text-xs font-bold text-paper">Upgrade</Link>
              )}
            </SettingRow>
            {!canHideBranding ? <p className="mt-3 text-xs text-muted">Free pages show it. Any paid plan can hide it.</p> : null}
          </>
        );
      default:
        return null;
    }
  })();

  const motionPanel = (
    <>
      <PanelHead title="Motion" sub="How your page arrives and answers a finger or the mouse" />
      <MotionCard motion={look.motion ?? {}} onChange={(motion) => setLook({ motion })} onPlay={() => setReplay((n) => n + 1)} />
      <div className="mt-6">
        <FineTune tune={look.tune ?? {}} tokens={resolved.tokens} onChange={(tune) => setLook({ tune })} groups={['Motion']} title="Speed" />
      </div>
    </>
  );

  const settingsPanel = (
    <>
      <PanelHead title="Settings" />
      <GroupLabel>Your link</GroupLabel>
      {formPage && pagePath(page).startsWith('/f/') ? (
        <>
          <div className="flex items-center gap-2 rounded-2xl bg-surface py-1.5 pl-4 pr-1.5">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{host}{pagePath(page)}</span>
            <button type="button" onClick={copy} className="btn btn-ghost btn-sm">{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p className="mt-2 text-xs text-faint">Your form’s private link. It stays the same for good, and it can’t be guessed.</p>
        </>
      ) : (
      <>
      <label className="flex items-center overflow-hidden rounded-2xl bg-surface focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-handle">
        <span className="pl-4 text-sm text-faint">{host}/@</span>
        <input id="lp-handle" value={handle} onChange={(e) => setHandle(normalizeHandle(e.target.value).slice(0, 30))} onBlur={saveHandle} className="min-w-0 flex-1 bg-transparent px-1 py-3 text-sm font-semibold text-ink focus:outline-none" />
      </label>
      {premium && premium.handle === normalizeHandle(handle) && premium.state !== 'yours' ? (
        <div className="mt-3 rounded-2xl border border-line bg-surface p-3 text-sm" role="status">
          <p>{premiumMessage(premium)}</p>
          {premium.state === 'available' ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void buyHandle()} disabled={buying} className="btn btn-bolt btn-sm">{buying ? 'Opening checkout…' : `Buy @${premium.handle} for ${formatPrice(premium.price_cents, premium.currency)}`}</button>
              <button type="button" onClick={() => setHandle(page.handle)} className="btn btn-ghost btn-sm">Keep @{page.handle}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      <p className="mt-2 text-xs text-faint">Changing it breaks the old link everywhere you’ve shared it.</p>
      </>
      )}
      <GroupLabel>Share preview</GroupLabel>
      <SharePreviewSettings
        handle={page.handle}
        host={host}
        name={page.title.trim() || `@${page.handle}`}
        about={page.bio.trim() || cleanProfile(page.profile).headline || ''}
        picture={shareMediaId ? images[`og:${shareMediaId}`] : undefined}
        fallbackPicture={page.avatar_media_id ? images[page.avatar_media_id] : undefined}
        title={shareTitle}
        desc={shareDesc}
        onTitle={setShareTitle}
        onDesc={setShareDesc}
        onSave={(patch) => setProfile({ share: { ...cleanProfile(page.profile).share, ...patch } })}
        onPick={() => void openPicker('share')}
        onRemovePicture={() => setProfile({ share: { ...cleanProfile(page.profile).share, media_id: undefined } })}
      />
      <GroupLabel>Page type</GroupLabel>
      <div role="radiogroup" aria-label="Page type" className="grid grid-cols-2 gap-2">
        {([['links', 'Link in bio', Link2], ['form', 'Form page', ListChecks]] as const).map(([k, label, Icon]) => {
          const on = (formPage ? 'form' : 'links') === k;
          return (
            <button key={k} type="button" role="radio" aria-checked={on} onClick={() => switchKind(k)} className={`flex items-center gap-2.5 rounded-2xl p-3 text-left text-sm font-bold transition ${on ? 'bg-accent-soft text-ink ring-2 ring-bolt' : 'bg-surface text-soft hover:text-ink'}`}>
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{label}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-faint">{formPage ? 'Only the form shows. Your links stay saved for when you switch back.' : 'A form page shows one form and nothing else, like Google Forms.'}</p>
      <GroupLabel>Page</GroupLabel>
      <div className="space-y-3">
        {formPage ? null : (
        <SettingRow title="Show my latest posts" hint="Updates by itself as you publish">
          <Switch phone="green" on={page.show_latest_posts} onChange={(on) => void savePage({ show_latest_posts: on })} label="Show my latest posts" />
        </SettingRow>
        )}
        <SettingRow title="Page is public" hint="Off: visitors see “not found”">
          <Switch phone="green" on={page.published} onChange={(on) => void savePage({ published: on })} label="Page is public" />
        </SettingRow>
        <SettingRow title="Made with Sosial" hint={canHideBranding ? 'The footer and the ⚡ corner logo' : 'Paid plans can hide it'}>
          {canHideBranding ? (
            <Switch phone="green" on={page.show_branding} onChange={(on) => void savePage({ show_branding: on })} label="Show Made with Sosial" />
          ) : (
            <Link href="/billing" className="rounded-full bg-ink px-3 py-1 text-xs font-bold text-paper">Upgrade</Link>
          )}
        </SettingRow>
      </div>
    </>
  );

  const socialsPanel = (
    <>
      <PanelHead
        onBack={() => setView('content')}
        title="Social icons"
        sub="One row on the page · reorder, show or hide, and edit"
        aside={
          <button type="button" onClick={() => openAdd('social')} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-semibold text-ink hover:bg-line-soft">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />Add icon
          </button>
        }
      />
      <div ref={socialListRef} className="space-y-2">
        {socials.map((s, i) => {
          const p = socialBrand(s);
          const name = p ? BRAND_NAMES[p as BrandProvider] ?? p : blockName(s);
          const dragging = socialDrag?.id === s.id;
          return (
            <div
              key={s.id}
              ref={(el) => {
                socialRefs.current[i] = el;
              }}
              data-social-row=""
              className={`flex items-center gap-1.5 rounded-2xl bg-surface p-2 ${
                socialDrag ? 'transition-transform duration-150 ease-out' : 'transition-colors'
              } ${dragging ? 'outline-2 -outline-offset-2 outline-dashed outline-line [&>*]:opacity-0' : ''}`}
            >
              <button
                type="button"
                data-social-grip
                onPointerDown={(e) => onSocialGripDown(e, s.id, i)}
                onPointerMove={onSocialGripMove}
                onPointerUp={onSocialGripUp}
                onPointerCancel={onSocialGripUp}
                onLostPointerCapture={onSocialGripUp}
                onKeyDown={(e) => onSocialGripKey(e, i)}
                aria-label={`Drag ${name} to reorder. Use the up and down arrow keys too.`}
                title="Drag to reorder"
                className={`grid h-10 w-6 shrink-0 touch-none place-items-center rounded-lg text-faint hover:bg-card hover:text-ink ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
              >
                <GripVertical className="h-4 w-4" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => select(s)} className={`flex min-w-0 flex-1 items-center gap-3 text-left ${s.visible ? '' : 'opacity-45'}`}>
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-card">
                  {p && BRANDS.has(p) ? <BrandIcon provider={p as BrandProvider} className="h-[18px] w-[18px]" /> : <Users className="h-[18px] w-[18px] text-ink" aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-ink">{name}</span>
                  <span className="block truncate text-xs text-faint">{s.data?.email ?? s.url?.replace(/^https?:\/\/(www\.)?/, '') ?? 'Social icon'}</span>
                </span>
              </button>
              <Switch phone="green" on={s.visible} onChange={() => void toggle(s)} label={s.visible ? `Hide ${name}` : `Show ${name}`} disabled={busy} />
              <Kebab
                label={`More for ${name}`}
                items={[
                  { label: 'Edit', icon: <Pencil className="h-4 w-4" aria-hidden="true" />, onClick: () => select(s) },
                  { label: 'Delete', icon: <Trash2 className="h-4 w-4" aria-hidden="true" />, onClick: () => void remove(s), danger: true },
                ]}
              />
            </div>
          );
        })}
      </div>
      {socialDrag
        ? (() => {
            const s = socials.find((x) => x.id === socialDrag.id);
            if (!s) return null;
            const p = socialBrand(s);
            const name = p ? BRAND_NAMES[p as BrandProvider] ?? p : blockName(s);
            return createPortal(
              <div
                ref={socialGhostRef}
                className="pointer-events-none fixed top-0 left-0 z-[80] will-change-transform"
                style={{ width: socialDrag.w }}
              >
                <div className="flex rotate-1 scale-[1.03] items-center gap-1.5 rounded-2xl bg-surface p-2 pr-1.5 shadow-[0_22px_44px_-14px_rgba(0,0,0,0.55)] ring-1 ring-ink/15">
                  <span className="grid h-10 w-6 shrink-0 place-items-center text-faint">
                    <GripVertical className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-card">
                    {p && BRANDS.has(p) ? <BrandIcon provider={p as BrandProvider} className="h-[18px] w-[18px]" /> : <Users className="h-[18px] w-[18px] text-ink" aria-hidden="true" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-ink">{name}</span>
                    <span className="block truncate text-xs text-faint">{s.data?.email ?? s.url?.replace(/^https?:\/\/(www\.)?/, '') ?? 'Social icon'}</span>
                  </span>
                  <span className="relative h-6 w-10 shrink-0 rounded-full bg-[#2E9E5B]">
                    <span className="absolute top-0.5 left-[1.125rem] h-5 w-5 rounded-full bg-white shadow" />
                  </span>
                  <span className="w-8 shrink-0" />
                </div>
              </div>,
              document.querySelector('[data-theme-root]') ?? document.body,
            );
          })()
        : null}
      {!socials.length ? (
        <p className="rounded-2xl bg-surface px-4 py-6 text-center text-sm text-muted">No social icons yet. Add the first one, then reorder them here.</p>
      ) : null}
      <div className="mt-5 flex items-center justify-between gap-3 border-t border-line/70 pt-4">
        <span className="text-sm font-semibold text-ink">Position</span>
        <Segments<'top' | 'bottom'>
          label="Social icon position"
          value={prof.socials === 'bottom' ? 'bottom' : 'top'}
          options={[{ value: 'top', label: 'Under the bio' }, { value: 'bottom', label: 'At the bottom' }]}
          onChange={(v) => setProfile({ socials: v === 'bottom' ? 'bottom' : undefined })}
        />
      </div>
      <p className="mt-3 text-xs text-muted">Drag the handle to set the order visitors see. The keyboard’s up and down arrows work too. All the icons are one block in the page list.</p>
    </>
  );

  const addPanel = (
    <AddPanel
      initialCat={addCat}
      atCap={atLayerCap}
      busy={busy}
      onClose={closeAdd}
      onPick={pickCatalog}
      onPaste={addFromUrl}
      onUpload={() => addPhotoRef.current?.click()}
    />
  );

  const shopBlocks = blocks.filter((b) => blockTabOf(b) === 'shop');
  const setShopMode = (on: boolean) => {
    if (on && !canShop) {
      setShopLock(true);
      return;
    }
    if (!on) {
      void savePage({ layout: cleanPageLayout({ ...(page.layout ?? {}), tabs: undefined }) });
      return;
    }
    // Turn Shop on with a layout of its own, copied from Links the first time.
    const nextShop = page.layout?.shop ?? {
      mode: pageLayout.mode,
      cols: pageLayout.cols,
      colsSm: pageLayout.colsSm,
      row: pageLayout.row,
    };
    void savePage({ layout: cleanPageLayout({ ...(page.layout ?? {}), tabs: true, shop: nextShop }) });
  };
  const setShopLayout = (patch: Partial<TabLayout>) => {
    const current = page.layout?.shop ?? {
      mode: shopPageLayout.mode,
      cols: shopPageLayout.cols,
      colsSm: shopPageLayout.colsSm,
      row: shopPageLayout.row,
    };
    void savePage({ layout: cleanPageLayout({ ...(page.layout ?? {}), shop: { ...current, ...patch } }) });
  };

  const shopPanel = (
    <>
      <PanelHead title="Shop" sub="One place to set up products and their layout" />
      <LinkGetPaid />
      <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface px-3 py-2.5">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-ink">Shop page</span>
          <span className="mt-0.5 block text-xs text-muted">
            {pageLayout.tabs ? 'On. Visitors see Links and Shop under your bio.' : 'Off. Products show with your normal links.'}
          </span>
        </span>
        <Switch phone="green" on={pageLayout.tabs} onChange={setShopMode} label="Shop page" />
      </div>

      {!pageLayout.tabs ? (
        <div className="mt-4 rounded-2xl bg-surface px-4 py-6 text-center">
          <p className="text-sm font-semibold text-ink">{canShop ? 'Start with Shop page on' : 'Products show with your links'}</p>
          <p className="mx-auto mt-1 max-w-xs text-xs text-muted">
            {canShop
              ? 'It adds the Links / Shop switch. Products get their own space; your links stay in Links.'
              : 'Add a product and sell it right here. A Shop page of its own and collections come with paid plans.'}
          </p>
          <button type="button" onClick={() => addNew('product')} disabled={atLayerCap} className="btn btn-bolt btn-sm mt-3 gap-1.5">
            <Plus className="h-4 w-4" aria-hidden="true" />Add product
          </button>
        </div>
      ) : (
        <>
          <p className="mt-5 text-xs font-bold uppercase tracking-wide text-faint">1. Choose Shop layout</p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <Segments<LayoutMode> label="Shop layout" value={shopPageLayout.mode} options={[{ value: 'stack', label: 'Stack' }, { value: 'grid', label: 'Grid' }]} onChange={(mode) => setShopLayout({ mode })} />
            {shopPageLayout.mode === 'grid' ? (
              <Segments<number> label="Columns" value={shopPageLayout.cols} options={GRID_COLS.map((c) => ({ value: c, label: `${c} columns` }))} onChange={(cols) => setShopLayout({ cols: cols as 2 | 3 | 4 })} />
            ) : null}
          </div>
          {shopPageLayout.mode === 'grid' ? (
            <div className="mt-3 space-y-2">
              <Segments<number> label="Phone columns" value={shopPageLayout.colsSm} options={PHONE_COLS.map((c) => ({ value: c, label: c === 1 ? '1 column' : `${c} columns` }))} onChange={(colsSm) => setShopLayout({ colsSm: colsSm as PhoneCols })} />
              <Slider
                id="lp-shop-row"
                label="Row height"
                min={ROW.min}
                max={ROW.max}
                step={ROW.step}
                value={shopPageLayout.row}
                onChange={(row) => setShopLayout({ row })}
                text={`${shopPageLayout.row}px`}
                ariaValueText={`${shopPageLayout.row} pixels`}
              />
            </div>
          ) : null}

          <p className="mt-5 text-xs font-bold uppercase tracking-wide text-faint">2. Add products</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => addNew('product')} disabled={atLayerCap} className="btn btn-bolt btn-sm gap-1.5">
              <Plus className="h-4 w-4" aria-hidden="true" />Add product
            </button>
            <button
              type="button"
              onClick={() => addNew('collection', { layout: { tab: 'shop' } })}
              disabled={atLayerCap}
              className="btn btn-ghost btn-sm gap-1.5"
            >
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />Add collection
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">A product is one item. A collection holds several, with its own list, grid or carousel.</p>

          <div className="mt-5 flex items-baseline justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wide text-faint">3. In your shop</p>
            <span className="text-xs text-muted">{shopBlocks.length} {shopBlocks.length === 1 ? 'block' : 'blocks'}</span>
          </div>
          {shopBlocks.length ? (
            <ul className="mt-2 space-y-1.5">
              {shopBlocks.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => select(b)}
                    className="flex w-full items-center gap-3 rounded-2xl bg-surface/70 px-3 py-2 text-left transition hover:bg-surface"
                  >
                    {blockIcon(b, 'h-9 w-9')}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{blockName(b) || KIND_LABEL(b.kind)}</span>
                      <span className="block truncate text-xs text-muted">{blockMeta(b)}</span>
                    </span>
                    {b.visible ? null : <span className="text-[11px] font-semibold text-faint">Hidden</span>}
                    <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 rounded-2xl bg-surface px-4 py-5 text-center text-sm text-muted">Nothing yet. Add your first product above.</p>
          )}
          <p className="mt-3 text-xs text-muted">Products go to Shop automatically. To move another block, select it and use Show in.</p>
        </>
      )}
    </>
  );

  const panelBody = view === 'content'
    ? (draft ? blockPanel : formPage ? formPanel : contentPanel)
    : view === 'add' ? addPanel
    : view === 'shop' ? shopPanel
    : view === 'socials' ? socialsPanel
    : view === 'header' ? headerPanel
    : view === 'qr' ? qrPanel
    : view === 'design' ? (designSub ? designSubPanel : designRoot)
    : view === 'motion' ? motionPanel
    : view === 'settings' ? settingsPanel
    : null;

  /* ---- The live preview ---- */
  const preview = previewPage ? (
    <LinkPageView
      key={replay}
      page={previewPage}
      blocks={previewBlocks}
      images={images}
      latest={latest}
      verified={page && prof.badge && badgeStatus?.paid ? verifiedAccounts(page.handle, blocks, badgeStatus.accounts) : []}
      hrefFor={(b, item) => clickTarget(b, item) || '#'}
      compact
      loadFont={false}
      onStickerMove={(i, s) => setStickers(stickers.map((x, j) => (j === i ? s : x)))}
      selectedSticker={selectedSticker}
      onStickerSelect={setSelectedSticker}
      wrapBlock={(b, node) => {
        const on = b.id === selectedId;
        return (
          <div
            data-lp-block={b.id}
            onClick={(e) => {
              e.stopPropagation();
              if (isPending(b.id)) return;
              setView('content');
              setMobilePreview(false);
              select(blocks.find((x) => x.id === b.id) ?? null);
            }}
            title={on ? undefined : `Edit ${blockName(b)}`}
            className={`relative cursor-pointer rounded-[var(--lp-card-r)] outline-offset-[5px] ${on ? 'outline-2 outline-[#F2A400]' : 'outline-1 outline-dashed outline-transparent hover:outline-[#F2A400]/80'}`}
          >
            {node}
          </div>
        );
      }}
    />
  ) : null;

  // Whose page this is and whether the draft is live. Phones show it in the top
  // bar; wide screens show it over the phone preview (or by the Insights heading).
  const statusPill = (extra: string) => (
    <div className={`flex min-w-0 items-center gap-2 rounded-full bg-card py-1 pl-1 pr-3 ${extra}`}>
      <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-full bg-surface">
        {page.avatar_media_id && images[page.avatar_media_id] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={images[page.avatar_media_id]} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="text-xs font-extrabold text-ink">{page.handle.charAt(0).toUpperCase()}</span>
        )}
      </span>
      {pages.length > 1 ? (
        <select aria-label="Link page" value={page.id} onChange={(e) => void switchPage(e.target.value)} className="min-w-0 bg-transparent text-sm font-bold text-ink focus:outline-none">
          {pages.map((p) => <option key={p.id} value={p.id}>{isFormPage(cleanProfile(p.profile)) ? `Form: ${p.title || host + pagePath(p)}` : `@${p.handle}`}</option>)}
        </select>
      ) : (
        <span className="max-w-[60%] shrink-0 truncate text-sm font-bold text-ink">{formPage ? page.title || 'Form' : `@${page.handle}`}</span>
      )}
      <span className="mx-1 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${!liveLoaded ? 'bg-line' : dirty ? 'bg-bolt' : 'bg-[#2E9E5B]'}`} />
      <span className="truncate text-xs font-semibold text-soft" role="status">
        {!liveLoaded ? 'Checking…' : draftSaving ? 'Saving…' : dirty ? 'Unpublished changes' : 'Everything is live'}
      </span>
    </div>
  );

  return (
    <div className="mt-4 pb-24 lg:mt-0 lg:-mb-12 lg:flex lg:h-[calc(100dvh-1.5rem)] lg:min-h-[38rem] lg:flex-col lg:pb-3">
      {/* Every font, loaded once and in place: a hoisted (precedence) stylesheet
          would suspend the page on each new font and remount the editor. */}
      {FONTS.map((f) => fontHref(f)).filter((h): h is string => !!h).map((h) => (
        <link key={h} rel="stylesheet" href={h} />
      ))}

      {/* Top bar: the sections (wide screens), history and publishing. Phones
          keep whose page it is up here; wide screens show it over the phone. */}
      <div className="mb-3 flex flex-wrap items-center gap-2 lg:shrink-0">
        <Link href="/link-page" className="inline-flex h-10 items-center gap-1 rounded-full bg-card pl-2.5 pr-3.5 text-sm font-semibold text-ink hover:ring-1 hover:ring-line" title="All your link pages">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />All pages
        </Link>
        <nav aria-label="Editor" data-tour="editor-sections" className="flex min-w-0 items-center gap-0.5 rounded-full bg-card p-1 ring-1 ring-ink/[0.05] max-lg:hidden">
          {RAIL.map((r) => {
            const on = view === r.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => goView(r.id)}
                aria-current={on ? 'page' : undefined}
                title={r.label}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold transition ${on ? 'bg-ink text-card' : 'text-soft hover:bg-surface hover:text-ink'}`}
              >
                <r.icon className="h-4 w-4 shrink-0 xl:hidden" aria-hidden="true" />
                <span className="max-xl:sr-only">{r.label}</span>
              </button>
            );
          })}
        </nav>
        {statusPill('max-lg:basis-full lg:hidden')}
        <div className="flex items-center gap-1 rounded-full bg-card p-1 lg:ml-auto">
          <button type="button" onClick={() => void runHistory('undo')} disabled={busy || !history.canUndo} title={history.undoLabel ? `Undo: ${history.undoLabel} (Ctrl+Z)` : 'Nothing to undo'} aria-label="Undo" className="grid h-8 w-8 place-items-center rounded-full text-soft hover:bg-surface hover:text-ink disabled:opacity-35">
            <Undo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => void runHistory('redo')} disabled={busy || !history.canRedo} title={history.redoLabel ? `Redo: ${history.redoLabel} (Ctrl+Shift+Z)` : 'Nothing to redo'} aria-label="Redo" className="grid h-8 w-8 place-items-center rounded-full text-soft hover:bg-surface hover:text-ink disabled:opacity-35">
            <Redo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => void toggleVersions()} aria-expanded={versionsOpen} title="Versions" aria-label="Versions" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink max-sm:w-8 max-sm:px-0">
            <History className="h-4 w-4" aria-hidden="true" /><span className="max-sm:hidden">Versions</span>
          </button>
          {dirty && live ? (
            <button type="button" onClick={discard} disabled={busy} className="inline-flex h-8 items-center rounded-full px-2.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">Discard</button>
          ) : null}
        </div>
        <button type="button" onClick={copy} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-card px-4 text-sm font-semibold text-ink hover:ring-1 hover:ring-line max-lg:w-10 max-lg:px-0" title={`${host}${pagePath(page)}`}>
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}<span className="max-lg:sr-only">{copied ? 'Copied' : 'Copy link'}</span>
        </button>
        <button type="button" onClick={() => void publish()} disabled={busy || !dirty} data-tour="editor-publish" className="btn btn-bolt h-10 !px-5 max-lg:ml-auto max-sm:!px-4">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Publish
        </button>
      </div>
      {notice || versionsOpen ? (
        <div className="mb-3 rounded-3xl bg-card px-4 py-3 lg:max-h-72 lg:shrink-0 lg:overflow-y-auto">
          {notice ? <p className="text-xs font-semibold text-soft" aria-live="polite">{notice}</p> : null}
          {versionsOpen ? (
            <div className={notice ? 'mt-3 border-t border-line/60 pt-3' : ''}>
              {releases === null ? (
                <Loader2 className="h-4 w-4 animate-spin text-faint" aria-hidden="true" />
              ) : releases.length ? (
                <ol className="max-h-64 space-y-1 overflow-y-auto" aria-label="Published versions">
                  {releases.map((r) => (
                    <li key={r.version} className="flex items-center gap-3 rounded-xl px-2 py-1.5 text-sm hover:bg-surface">
                      <span className="w-24 shrink-0 font-semibold text-ink">Version {r.version}</span>
                      <span className="min-w-0 flex-1 truncate text-xs text-soft">{new Date(r.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                      {live?.version === r.version ? (
                        <span className="rounded-full bg-[#2E9E5B]/15 px-2 py-0.5 text-[11px] font-bold text-[#2E9E5B]">Live</span>
                      ) : (
                        <button type="button" onClick={() => restore(r.version)} disabled={busy} className="rounded-full px-2.5 py-1 text-xs font-semibold text-soft hover:bg-card hover:text-ink">Restore</button>
                      )}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-faint">Nothing published yet.</p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {err ? <p role="alert" className="mb-3 rounded-2xl bg-[#FDF1F0] px-4 py-3 text-sm font-semibold text-[#9F2F2D] dark:bg-[#2A1514] dark:text-[#F2A8A8] lg:shrink-0">{err}</p> : null}

      <div className={`grid grid-cols-1 gap-3 lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)] ${wide ? '' : 'lg:grid-cols-[minmax(20rem,36rem)_minmax(21rem,1fr)]'}`}>
        {/* Phones: the sections as a row that stays at the top. Wide screens have them in the top bar. */}
        <nav aria-label="Editor" data-tour="editor-sections" className="sticky top-[4.3rem] z-20 flex gap-0.5 rounded-[1.75rem] bg-card p-1.5 ring-1 ring-ink/[0.05] lg:hidden">
          {RAIL.map((r) => {
            const on = view === r.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => goView(r.id)}
                aria-current={on ? 'page' : undefined}
                aria-label={r.label}
                title={r.label}
                className={`group flex min-w-0 flex-1 flex-col items-center gap-1 rounded-2xl px-0.5 py-1 text-[11px] font-semibold transition sm:py-1.5 ${on ? 'text-ink' : 'text-soft hover:text-ink'}`}
              >
                <span className={`grid h-8 w-8 place-items-center rounded-xl transition ${on ? 'bg-ink text-card shadow-[0_6px_16px_-6px_rgba(0,0,0,0.5)]' : 'group-hover:bg-surface'}`}>
                  <r.icon className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <span className="max-sm:hidden" aria-hidden="true">{r.label}</span>
              </button>
            );
          })}
        </nav>

        {/* The panel */}
        <section
          aria-label={RAIL.find((r) => r.id === view)?.label}
          className={`${mobilePreview && !wide ? 'max-lg:hidden' : ''} min-w-0 ${wide ? 'lg:overflow-y-auto lg:pr-1' : 'rounded-[2rem] bg-card p-4 ring-1 ring-ink/[0.06] sm:p-6 lg:overflow-y-auto'}`}
        >
          {wide ? (
            <>
              <PanelHead title="Insights" sub={fullAnalytics ? 'Views, visitors and clicks, without cookies' : 'Views and clicks on your page'} aside={statusPill('max-lg:hidden')} />
              <AnalyticsPanel analytics={analytics} range={range} ranges={ranges} onRange={setRange} blocks={blocks} maxDays={statsDays} canUpgrade={!canHideBranding} full={fullAnalytics} />
              <div className="mt-5">
                <PageFormResponses forms={blocks.filter((b) => b.kind === 'form' && !b.id.startsWith('new:')).map((b) => ({ id: b.id, title: b.title }))} />
              </div>
            </>
          ) : (
            <FlatCards.Provider value={true}>
              <div key={`${view}:${designSub ?? ''}:${draft ? draft.id.startsWith('new:') ? 'new' : draft.id : ''}`} className="lp-panel-in">{panelBody}</div>
            </FlatCards.Provider>
          )}
        </section>

        {/* The live phone */}
        {!wide ? (
          <section aria-label="Preview" data-tour="editor-preview" className={`${mobilePreview ? '' : 'max-lg:hidden'} relative min-w-0 overflow-hidden rounded-[2rem] bg-surface hex-paper lg:flex lg:h-full lg:min-h-0 lg:flex-col`}>
            <div className="flex items-center gap-2 px-4 pt-3 lg:shrink-0">
              {statusPill('shadow-sm max-lg:hidden')}
              <span className="ml-auto inline-flex shrink-0 rounded-full bg-card p-1 shadow-sm" role="radiogroup" aria-label="Preview size">
                {([['phone', 'Phone', Smartphone], ['desktop', 'Desktop', MonitorSmartphone]] as const).map(([v, label, Icon]) => (
                  <button key={v} type="button" role="radio" aria-checked={device === v} onClick={() => setDevice(v)} title={label} aria-label={label} className={`grid h-7 w-8 place-items-center rounded-full transition ${device === v ? 'bg-ink text-card' : 'text-soft hover:text-ink'}`}>
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ))}
              </span>
              <a href={pagePath(page)} target="_blank" rel="noopener noreferrer" title="Open your page" aria-label="Open your page" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-card text-soft shadow-sm hover:text-ink">
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>
            <div
              className="min-h-0 p-4 max-lg:h-[78dvh] lg:flex-1 lg:px-6 lg:pb-4 lg:pt-3"
              onClickCapture={(e) => { if ((e.target as HTMLElement).closest('a')) e.preventDefault(); }}
              onClick={() => { select(null); setSelectedSticker(null); }}
            >
              {device === 'phone' ? (
                <FitFrame key="phone" width={410} height={860}>
                  <div className="h-full w-full overflow-hidden rounded-[3rem] bg-[#121212] p-2.5 shadow-[0_30px_70px_-24px_rgba(28,26,20,0.55),inset_0_0_0_2px_#2a2a2a]">
                    <div className="lp-frame lp-frame-phone relative h-full overflow-y-auto rounded-[2.5rem]">
                      <span aria-hidden="true" className="pointer-events-none sticky top-2 z-30 mx-auto -mb-7 block h-7 w-28 rounded-full bg-[#121212]" />
                      {preview}
                    </div>
                  </div>
                </FitFrame>
              ) : (
                <FitFrame key="desktop" width={1280}>
                  <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl bg-[#1d1d1f] shadow-[0_24px_60px_-20px_rgba(0,0,0,0.5)]">
                    <div className="flex h-8 shrink-0 items-center gap-1.5 px-3" aria-hidden="true">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" /><span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" /><span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
                      <span className="ml-3 truncate text-[11px] text-white/60">{host}{pagePath(page)}</span>
                    </div>
                    <div className="lp-frame min-h-0 flex-1 overflow-y-auto">{preview}</div>
                  </div>
                </FitFrame>
              )}
            </div>
            <p className="pb-3 text-center text-[11px] text-faint max-lg:hidden">Click anything on the phone to edit it{stickers.length ? ', drag stickers to move them' : ''}.</p>
          </section>
        ) : null}
      </div>

      {/* Phones: switch between editing and the preview. */}
      {!wide ? (
        <button
          type="button"
          onClick={() => setMobilePreview((p) => !p)}
          data-tour="editor-preview"
          className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-[calc(50%+30px)] z-40 inline-flex h-11 -translate-x-1/2 sm:left-[calc(50%+36px)] items-center gap-2 rounded-full bg-ink px-5 text-sm font-bold text-card shadow-[0_14px_30px_-10px_rgba(0,0,0,0.55)] lg:hidden"
        >
          {mobilePreview ? <><Pencil className="h-4 w-4" aria-hidden="true" />Edit</> : <><Eye className="h-4 w-4" aria-hidden="true" />Preview</>}
        </button>
      ) : null}

      {toast ? <Toast text={toast} action="Copy link" onAction={copy} onDone={clearToast} /> : null}
      {shopLock ? <ShopLock onClose={() => setShopLock(false)} /> : null}
      <input ref={addPhotoRef} type="file" accept="image/*" className="sr-only" onChange={(e) => addPhoto(e.target.files)} />
    </div>
  );
}

/** The fine-tune groups, in the order shown. */
const TUNE_GROUPS: { title: string; keys: (keyof typeof TUNE)[] }[] = [
  { title: 'Text', keys: ['size', 'tracking', 'leading', 'weight'] },
  { title: 'Shape', keys: ['btnRadius', 'cardRadius', 'avatarRadius', 'avatarSize', 'border'] },
  { title: 'Depth', keys: ['shadow', 'angle', 'blur'] },
  { title: 'Layout', keys: ['gap', 'width', 'btnHeight'] },
  { title: 'Motion', keys: ['speed'] },
];

/** A second ink for a new ASCII wallpaper: the page's accent, or pink when that matches the first. */
function secondInk(first: string, accent: string): string {
  const a = accent.slice(0, 7).toUpperCase();
  return /^#[0-9A-F]{6}$/.test(a) && a !== first.slice(0, 7).toUpperCase() ? a : '#FF5FA2';
}

/** What each wallpaper kind's two colours are called (first, second). */
const BG_COLOUR_LABELS: Partial<Record<string, [string, string]>> = {
  gradient: ['Top colour', 'Bottom colour'],
  image: ['Colour behind the image', ''],
  video: ['Tint over the video', ''],
  liquid: ['First liquid', 'Second liquid'],
  sand: ['First flour', 'Second flour'],
  silk: ['Fabric', 'Fold shadow'],
  waves: ['Sky', 'Wave colour'],
  topo: ['Background', 'Contour ink'],
  pixel: ['Sky', 'Ground'],
  tunnel: ['Background', 'Grid lines'],
  ascii: ['Background', 'Characters'],
  meadow: ['Sky', 'Grass'],
  cyber: ['Night sky', 'Neon'],
  quest: ['Sky', 'Grass'],
};

/** One line under "Move with the phone", for the kinds that have a story. */
const BG_MOTION_HINT: Partial<Record<string, string>> = {
  liquid: 'Two liquids slosh as visitors tilt their phone; a finger folds them like cake batter. Drag over the preview to try it.',
  sand: 'Two coloured flours tumble and fold as visitors tilt or stir them; every grain stays visible.',
  silk: 'Soft fabric folds drift, lean with the phone, and dent where you touch.',
  waves: 'Waves roll sideways, and lean with the phone (the mouse on desktop).',
  topo: 'Liquid drops drift and merge into one shape, ringed like a map. They lean with the phone (the mouse on desktop).',
  pixel: 'A cat runs across an endless pixel field while the scene loops from morning to night. It does not follow the phone.',
  tunnel: 'The grid scrolls toward you. It does not follow the phone.',
  ascii: 'Characters ripple like liquid, and the two colours flow into each other. They lean with the phone (the mouse on desktop).',
  meadow: 'A pixel meadow: the sky and grass lean with the phone (the mouse on desktop).',
  cyber: 'The neon city leans with the phone (the mouse on desktop).',
  quest: 'The pixel sky islands lean with the phone (the mouse on desktop).',
  deep_space: 'Stars, planets and asteroids scroll forever at different speeds, and lean with the phone.',
  haunted_forest: 'Dead trees, graves and branches scroll forever at different speeds, and lean with the phone.',
  neon_city: 'The city layers scroll forever at different speeds, and lean with the phone.',
  sakura: 'The hills, pagoda and falling petals scroll forever at different speeds, and lean with the phone.',
  sunny_meadow: 'Clouds, hills and the fence scroll forever at different speeds, and lean with the phone.',
};

/** What a control is showing now: the user's value, else what the theme gives. */
function tuneValue(key: keyof typeof TUNE, tune: Tune, t: DesignTokens): number | null {
  if (tune[key] !== undefined) return tune[key]!;
  switch (key) {
    case 'size': return TUNE.size.def;
    case 'btnRadius': return t.button.radius >= PILL ? TUNE.btnRadius.max : t.button.radius;
    case 'cardRadius': return t.card.radius;
    case 'avatarRadius': return t.avatar.radius;
    case 'speed': return t.speed;
    // The theme, the site or each material decides these until the user does.
    default: return null;
  }
}

function tuneLabel(key: keyof typeof TUNE, v: number | null): string {
  const r = TUNE[key];
  if (v === null) return 'Auto';
  if (key === 'btnRadius' && v >= r.max) return 'Pill';
  if (key === 'shadow' && v === 0) return 'None';
  if (key === 'avatarRadius' && v >= 50) return 'Circle';
  const shown = r.step < 1 ? Number(v.toFixed(2)) : v;
  return `${shown}${r.unit === '×' ? '×' : r.unit}`;
}

/**
 * Fine-tune: sliders over the theme's design tokens (lib/linkDesign). Each
 * control shows the theme's value until moved; Reset gives it back.
 */
function FineTune({ tune, tokens, onChange, groups, title }: { tune: Tune; tokens: DesignTokens; onChange: (tune: Tune | undefined) => void; groups: string[]; title: string }) {
  const shown = TUNE_GROUPS.filter((g) => groups.includes(g.title));
  const keys: (keyof Tune)[] = [...shown.flatMap((g) => g.keys), ...(groups.includes('Text') ? (['align'] as const) : [])];
  const set = (key: keyof Tune, value: Tune[keyof Tune] | undefined) => {
    const next = { ...tune } as Record<string, unknown>;
    if (value === undefined) delete next[key];
    else next[key] = value;
    const clean = cleanTune(next);
    onChange(Object.keys(clean).length ? clean : undefined);
  };
  const changed = keys.filter((k) => tune[k] !== undefined).length;
  const resetShown = () => {
    const next = { ...tune } as Record<string, unknown>;
    keys.forEach((k) => delete next[k]);
    const clean = cleanTune(next);
    onChange(Object.keys(clean).length ? clean : undefined);
  };
  return (
    <Card
      title={title}
      aside={
        changed ? (
          <button type="button" onClick={resetShown} className="rounded-full px-2.5 py-1 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">
            Reset
          </button>
        ) : undefined
      }
    >
      {(
        <div className="space-y-6">
          {shown.map((g) => (
            <fieldset key={g.title} className="space-y-3">
              {shown.length > 1 ? <legend className="mb-1 text-xs font-bold uppercase tracking-wide text-faint">{g.title}</legend> : null}
              {g.title === 'Text' ? (
                <div className="flex items-center justify-between gap-3">
                  <span id="lp-tune-align" className="text-sm font-semibold text-ink">Alignment</span>
                  <span className="inline-flex rounded-full bg-surface p-0.5 text-xs font-semibold" role="radiogroup" aria-labelledby="lp-tune-align">
                    {(['left', 'center', 'right'] as TextAlign[]).map((a) => (
                      <button
                        key={a}
                        type="button"
                        role="radio"
                        aria-checked={tokens.align === a}
                        onClick={() => set('align', a === 'center' ? undefined : a)}
                        className={`rounded-full px-3 py-1 capitalize transition ${tokens.align === a ? 'bg-card text-ink shadow-sm' : 'text-soft hover:text-ink'}`}
                      >
                        {a}
                      </button>
                    ))}
                  </span>
                </div>
              ) : null}
              {g.keys.map((key) => {
                const r = TUNE[key];
                const v = tuneValue(key, tune, tokens);
                const id = `lp-tune-${key}`;
                return (
                  <Slider
                    key={key}
                    id={id}
                    label={r.label}
                    min={r.min}
                    max={r.max}
                    step={r.step}
                    value={v ?? r.def}
                    onChange={(n) => set(key, n)}
                    text={tuneLabel(key, v)}
                    ariaValueText={tuneLabel(key, v)}
                    {...(tune[key] !== undefined ? { onReset: () => set(key, undefined) } : {})}
                  />
                );
              })}
            </fieldset>
          ))}
        </div>
      )}
    </Card>
  );
}

/**
 * A font picker: the current font as a button; open, every font drawn in
 * itself, grouped (clean, bold, serif, character).
 */
function FontPicker({ id, value, onChange }: { id: string; value: string; onChange: (font: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        id={id}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-2xl bg-surface p-2.5 pr-4 text-left hover:ring-1 hover:ring-line"
      >
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-card text-lg font-bold text-ink" style={{ fontFamily: `'${value}', sans-serif` }}>Aa</span>
        <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink" style={{ fontFamily: `'${value}', sans-serif` }}>{value}</span>
        {open ? <ChevronUp className="h-4 w-4 text-faint" aria-hidden="true" /> : <ChevronDown className="h-4 w-4 text-faint" aria-hidden="true" />}
      </button>
      {open ? (
        <div className="mt-2 space-y-3 rounded-2xl bg-surface p-2.5">
          {FONT_GROUPS.map((g) => (
            <div key={g.label}>
              <p className="mb-1.5 px-1 text-[11px] font-bold uppercase tracking-[0.08em] text-faint">{g.label}</p>
              <div className="grid grid-cols-2 gap-1.5">
                {g.fonts.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => onChange(f)}
                    aria-pressed={value === f}
                    className={`truncate rounded-xl bg-card px-3 py-2.5 text-left text-sm text-ink transition ${value === f ? 'ring-2 ring-accent' : 'hover:ring-1 hover:ring-line'}`}
                    style={{ fontFamily: `'${f}', sans-serif` }}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Shows a fixed-size frame (a 390px phone, a 1280px desktop) scaled down to
 * fit the space it's given, so the preview always fits the screen and still
 * lays the page out at its real width. Without a height, the frame fills the
 * space's height (the desktop preview).
 */
function FitFrame({ width, height, children }: { width: number; height?: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = size ? Math.max(0.2, Math.min(1, size.w / width, height ? size.h / height : 1)) : 1;
  const natural = height ?? (size ? size.h / scale : 720);
  return (
    <div ref={box} className="relative h-full w-full">
      {size ? (
        <div className="absolute" style={{ left: (size.w - width * scale) / 2, top: Math.max(0, (size.h - natural * scale) / 2), width: width * scale, height: natural * scale }}>
          <div style={{ width, height: natural, transform: `scale(${scale})`, transformOrigin: 'top left' }}>{children}</div>
        </div>
      ) : null}
    </div>
  );
}

/** A small segmented control (Stack / Grid, column counts, sizes). */
function Segments<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <span className="inline-flex flex-wrap rounded-full bg-surface p-[3px] text-xs font-semibold ring-1 ring-inset ring-ink/[0.04]" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-full px-3 py-1.5 transition ${value === o.value ? 'bg-card text-ink shadow-[0_1px_2px_rgba(10,8,4,0.18)] ring-1 ring-ink/[0.05]' : 'text-muted hover:text-ink'}`}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

/** The Links layout: one column or a bento grid (lib/linkLayout). Shop has its own controls in the Shop panel. */
function LayoutCard({ layout, onChange }: { layout: PageLayoutValue; onChange: (l: PageLayoutValue) => void }) {
  const l = resolveLayout(layout);
  const set = (patch: PageLayoutValue) => onChange(cleanPageLayout({ ...layout, ...patch }));
  return (
    <Card title="Layout">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segments<LayoutMode> label="Links layout" value={l.mode} options={[{ value: 'stack', label: 'Stack' }, { value: 'grid', label: 'Grid' }]} onChange={(mode) => set({ mode })} />
        {l.mode === 'grid' ? (
          <Segments<number> label="Columns" value={l.cols} options={GRID_COLS.map((c) => ({ value: c, label: `${c} columns` }))} onChange={(cols) => set({ cols: cols as 2 | 3 | 4 })} />
        ) : null}
      </div>
      {l.mode === 'grid' ? (
        <div className="mt-4 space-y-2">
          <Segments<number> label="Phone columns" value={l.colsSm} options={PHONE_COLS.map((c) => ({ value: c, label: c === 1 ? '1 column' : `${c} columns` }))} onChange={(colsSm) => set({ colsSm: colsSm as PhoneCols })} />
          <Slider
            id="lp-row"
            label="Row height"
            min={ROW.min}
            max={ROW.max}
            step={ROW.step}
            value={l.row}
            onChange={(row) => set({ row })}
            text={`${l.row}px`}
            ariaValueText={`${l.row} pixels`}
          />
          <p className="text-xs text-muted">Pick a link block to set its size. Phones use {l.colsSm === 1 ? 'one column' : `${l.colsSm} columns`}.</p>
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted">One block under another. Grid arranges them in tiles, like a bento box.</p>
      )}
      {layout.tabs ? <p className="mt-3 text-xs text-muted">Shop has its own layout in the Shop tab.</p> : null}
    </Card>
  );
}
type PageLayoutValue = NonNullable<LinkPage['layout']>;

/** A block's size in the grid; unset follows its kind (lib/linkBlocks grid). */
/** `onChange` gets only what changed (null = back to the kind's default size). */
function BlockSize({ layout, kindDefault, cols, colsSm, onChange }: { layout: NonNullable<LinkBlock['layout']>; kindDefault: NonNullable<LinkBlock['layout']>; cols: 2 | 3 | 4; colsSm: PhoneCols; onChange: (patch: NonNullable<LinkBlock['layout']> | null) => void }) {
  const size = cellSize(layout, kindDefault, cols, colsSm);
  const width: BlockWidth = size.w === 'full' ? 'full' : (Number(size.w) as BlockWidth);
  const widths: { value: string; label: string }[] = [
    ...Array.from({ length: cols - 1 }, (_, i) => ({ value: String(i + 1), label: i === 0 ? '1 column' : `${i + 1} columns` })),
    { value: 'full', label: 'Full row' },
  ];
  const own = cleanBlockLayout(layout);
  const phoneValue = own.sm === undefined ? 'auto' : String(own.sm);
  const phoneWidths: { value: string; label: string }[] = [
    { value: 'auto', label: 'Auto' },
    ...Array.from({ length: colsSm }, (_, i) => ({ value: String(i + 1), label: i === 0 ? '1 column' : `${i + 1} columns` })),
    { value: 'full', label: 'Full row' },
  ];
  return (
    <div className="mt-4 space-y-2.5 border-t border-line/60 pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-faint">Size in the grid</p>
        {own.w !== undefined || own.h !== undefined || own.sm !== undefined ? (
          <button type="button" onClick={() => onChange(null)} className="rounded-full px-2 py-0.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">Reset</button>
        ) : null}
      </div>
      <Segments<string> label="Width" value={String(width)} options={widths} onChange={(v) => onChange({ w: v === 'full' ? 'full' : (Number(v) as BlockWidth) })} />
      <Segments<string> label="On phone" value={phoneValue} options={phoneWidths} onChange={(v) => onChange({ sm: v === 'auto' ? undefined : v === 'full' ? 'full' : (Number(v) as BlockWidth) })} />
      <Segments<number> label="Height" value={Number(size.h)} options={[1, 2, 3].map((h) => ({ value: h, label: h === 1 ? '1 row' : `${h} rows` }))} onChange={(h) => onChange({ h: h as BlockHeight })} />
    </div>
  );
}

/**
 * Which tab a block shows in, when the page has Links / Shop tabs. Auto keeps
 * the registry's choice: products and priced collections in Shop, the rest
 * in Links.
 */
function BlockTabPicker({ layout, onChange }: { layout: NonNullable<LinkBlock['layout']>; onChange: (tab: PageTab | undefined) => void }) {
  return (
    <div className="mt-4 space-y-2 border-t border-line/60 pt-3">
      <Segments<'auto' | PageTab>
        label="Show in"
        value={layout.tab ?? 'auto'}
        options={[
          { value: 'auto', label: 'Auto' },
          { value: 'links', label: 'Links' },
          { value: 'shop', label: 'Shop' },
        ]}
        onChange={(tab) => onChange(tab === 'auto' ? undefined : tab)}
      />
      <p className="text-xs text-muted">Auto puts products and collections with prices in Shop; everything else stays in Links.</p>
    </div>
  );
}

/**
 * An FAQ's own card look: the same materials, colour and text controls as a
 * button, applied to each question card (lib/linkBlockStyle).
 */
function CardStyleFields({ style, pageCard, onChange }: {
  style: BlockStyle;
  pageCard: { material: Material; color: string; text: string };
  onChange: (patch: Partial<BlockStyle> | null) => void;
}) {
  const st = cleanBlockStyle(style);
  const own = !!(st.material || st.color || st.text);
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <p className="text-xs font-bold uppercase tracking-wide text-faint">Card style</p>
        <Segments<string>
          label="Card look"
          value={own ? 'own' : 'page'}
          options={[{ value: 'page', label: 'Page cards' }, { value: 'own', label: 'Its own' }]}
          onChange={(v) => onChange(v === 'own' ? { material: pageCard.material, color: pageCard.color, text: pageCard.text } : { material: undefined, color: undefined, text: undefined })}
        />
        {own ? (
          <>
            <select
              aria-label="Card material"
              value={st.material ?? pageCard.material}
              onChange={(e) => onChange({ material: e.target.value as Material })}
              className="h-10 w-full rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
            >
              {MATERIALS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <div className="flex flex-wrap gap-4">
              <ColorField id="lp-faq-colour" label="Card colour" value={st.color ?? pageCard.color} onChange={(v) => onChange({ color: v })} />
              <ColorField id="lp-faq-text" label="Text colour" value={st.text ?? pageCard.text} onChange={(v) => onChange({ text: v })} />
            </div>
            <Slider
              id="lp-faq-opacity"
              label="Opacity"
              min={0}
              max={100}
              step={1}
              value={st.opacity ?? 100}
              onChange={(v) => onChange({ opacity: v })}
              text={`${st.opacity ?? 100}%`}
            />
            <p className="text-[11px] text-muted">Glass and outline make the cards see-through.</p>
          </>
        ) : (
          <p className="text-xs text-muted">These cards use the same look as the rest of your page.</p>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-xs font-semibold text-ink">Corners</p>
        <Segments<string>
          label="Card corners"
          value={st.corners ?? 'page'}
          options={[{ value: 'page', label: 'Page' }, { value: 'square', label: 'Square' }, { value: 'semi', label: 'Semi-rounded' }, { value: 'round', label: 'Rounded' }]}
          onChange={(v) => onChange({ corners: v === 'page' ? undefined : (v as Corners) })}
        />
      </div>
    </div>
  );
}

/**
 * A form's send button (lib/linkForms formButtonLook): its own fill, words
 * colour and corners. Unset parts keep the page's accent and button corners.
 */
function FormButtonFields({ data, pageAccent, onChange }: {
  data: NonNullable<LinkBlock['data']>;
  pageAccent: { color: string; text: string; radius: string };
  onChange: (patch: Partial<NonNullable<LinkBlock['data']>>) => void;
}) {
  const b = cleanFormButton(data);
  const look = formButtonLook(data);
  const own = !!(b.btnColor || b.btnText);
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <p className="text-xs font-bold uppercase tracking-wide text-faint">Send button</p>
        <Segments<string>
          label="Button colours"
          value={own ? 'own' : 'page'}
          options={[{ value: 'page', label: 'Page accent' }, { value: 'own', label: 'Its own' }]}
          onChange={(v) => onChange(v === 'own' ? { btnColor: pageAccent.color.toUpperCase(), btnText: pageAccent.text.toUpperCase() } : { btnColor: undefined, btnText: undefined })}
        />
        {own ? (
          <div className="flex flex-wrap gap-4">
            <ColorField id="lp-form-btn" label="Button colour" value={look.bg ?? pageAccent.color} onChange={(v) => onChange({ btnColor: v.toUpperCase() })} />
            <ColorField id="lp-form-btn-text" label="Text colour" value={look.fg ?? pageAccent.text} onChange={(v) => onChange({ btnText: v.toUpperCase() })} />
          </div>
        ) : (
          <p className="text-xs text-muted">The button uses your page’s accent colour. Change it in Design.</p>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-xs font-semibold text-ink">Shape</p>
        <Segments<string>
          label="Button shape"
          value={b.btnShape ?? 'page'}
          options={[{ value: 'page', label: 'Page' }, ...FORM_BUTTON_SHAPES.map((s) => ({ value: s.value, label: s.label }))]}
          onChange={(v) => onChange({ btnShape: v === 'page' ? undefined : (v as FormButtonShape) })}
        />
      </div>
      <div className="rounded-2xl bg-surface p-3">
        <span
          className="block py-3 text-center text-sm font-extrabold"
          style={{ background: look.bg ?? pageAccent.color, color: look.fg ?? pageAccent.text, borderRadius: look.radius ?? pageAccent.radius }}
        >
          {data.submit || 'Send'}
        </span>
      </div>
      <p className="text-xs text-muted">The button’s words are in Details.</p>
    </div>
  );
}

/**
 * A button's own style (lib/linkBlockStyle): an icon beside its words, where
 * the words sit, and a look of its own. `onChange` gets only what changed
 * (null = back to the page's look, no icon).
 */
function ButtonStyleFields({
  style, kind, images, pageButton, onChange, onPicture, iconPicker, alwaysOpen = false,
}: {
  /** Shown open with no toggle (the block's Style tab). */
  alwaysOpen?: boolean;
  style: BlockStyle;
  kind: string;
  images: Record<string, string>;
  pageButton: { material: Material; color: string; text: string };
  onChange: (patch: Partial<BlockStyle> | null) => void;
  onPicture: () => void;
  /** The picture picker, shown right under the icon type pills. */
  iconPicker?: ReactNode;
}) {
  const st = cleanBlockStyle(style);
  const [openState, setOpen] = useState(Object.keys(st).length > 0);
  const open = alwaysOpen || openState;
  const icon = st.icon;
  const iconKind = icon?.kind ?? 'none';
  const setIcon = (next: BlockIcon | undefined) => onChange({ icon: next });
  const keep = { side: icon?.side, size: icon?.size } as { side?: IconSide; size?: IconSize };
  const own = !!(st.material || st.color || st.text);
  return (
    <div className={alwaysOpen ? '' : 'mt-4 border-t border-line/60 pt-3'}>
      <div className="flex items-center justify-between gap-2">
        {alwaysOpen ? (
          <p className="text-xs font-bold uppercase tracking-wide text-faint">Button style</p>
        ) : (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-faint hover:text-ink">
          {open ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}Button style
        </button>
        )}
        {Object.keys(st).length ? (
          <button type="button" onClick={() => onChange(null)} className="rounded-full px-2 py-0.5 text-xs font-semibold text-soft hover:bg-surface hover:text-ink">Reset</button>
        ) : null}
      </div>
      {open ? (
        <div className="mt-3 space-y-3">
          {/* Icon */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink">Icon</p>
            <Segments<string>
              label="Icon"
              value={iconKind}
              options={[
                { value: 'none', label: 'None' },
                ...(kind === 'dropdown' ? [] : [{ value: 'auto', label: 'Auto' }]),
                { value: 'lucide', label: 'Icon' },
                { value: 'brand', label: 'Brand' },
                { value: 'image', label: 'Picture' },
              ]}
              onChange={(v) => {
                if (v === 'none') setIcon(undefined);
                else if (v === 'auto') setIcon({ kind: 'auto', ...keep });
                else if (v === 'lucide') setIcon({ kind: 'lucide', name: icon?.kind === 'lucide' ? icon.name : 'Link', ...keep });
                else if (v === 'brand') setIcon({ kind: 'brand', name: icon?.kind === 'brand' ? icon.name : 'instagram', ...keep });
                else onPicture();
              }}
            />
            {iconKind === 'image' && iconPicker ? <div className="mt-2">{iconPicker}</div> : null}
            {iconKind === 'auto' ? <p className="text-xs text-muted">The brand of the site the button goes to (Instagram, TikTok, YouTube…), when it’s one we know.</p> : null}
            {icon?.kind === 'lucide' ? (
              <div className="grid max-h-40 grid-cols-8 gap-1 overflow-y-auto rounded-xl bg-surface p-1.5" role="radiogroup" aria-label="Pick an icon">
                {LUCIDE_ICONS.map((name) => {
                  const I = LUCIDE[name];
                  const on = icon.name === name;
                  return (
                    <button key={name} type="button" role="radio" aria-checked={on} aria-label={name} title={name} onClick={() => setIcon({ ...icon, name })} className={`grid aspect-square place-items-center rounded-lg ${on ? 'bg-card text-ink ring-2 ring-accent' : 'text-soft hover:bg-card hover:text-ink'}`}>
                      <I className="h-4 w-4" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            ) : null}
            {icon?.kind === 'brand' ? (
              <div className="grid grid-cols-7 gap-1 rounded-xl bg-surface p-1.5" role="radiogroup" aria-label="Pick a brand">
                {BRAND_ICONS.map((name) => {
                  const on = icon.name === name;
                  return (
                    <button key={name} type="button" role="radio" aria-checked={on} aria-label={name} title={name} onClick={() => setIcon({ ...icon, name })} className={`grid aspect-square place-items-center rounded-lg ${on ? 'bg-card ring-2 ring-accent' : 'hover:bg-card'}`}>
                      <BrandIcon provider={name as BrandProvider} className="h-4 w-4" />
                    </button>
                  );
                })}
              </div>
            ) : null}
            {icon?.kind === 'image' ? (
              <div className="flex items-center gap-2">
                {images[icon.media_id] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={images[icon.media_id]} alt="" className="h-8 w-8 rounded-md object-cover" />
                ) : null}
                <button type="button" onClick={onPicture} className="btn btn-ghost btn-sm">Change picture</button>
              </div>
            ) : null}
            {icon ? (
              <div className="flex flex-wrap gap-2">
                <Segments<IconSide> label="Icon side" value={icon.side ?? 'left'} options={[{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }]} onChange={(side) => setIcon({ ...icon, side })} />
                <Segments<IconSize> label="Icon size" value={icon.size ?? 'md'} options={[{ value: 'sm', label: 'S' }, { value: 'md', label: 'M' }, { value: 'lg', label: 'L' }, { value: 'xl', label: 'XL' }, { value: 'fill', label: 'Fill' }]} onChange={(size) => setIcon({ ...icon, size })} />
              </div>
            ) : null}
            {icon?.kind === 'image' ? (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-ink">Picture corners</p>
                <Slider
                  id="lp-icon-radius"
                  label="Square to round"
                  min={0}
                  max={50}
                  step={1}
                  value={st.iconRadius ?? 12}
                  onChange={(v) => onChange({ iconRadius: v })}
                  text={st.iconRadius === 0 ? 'Square' : `${st.iconRadius ?? 12}%`}
                />
              </div>
            ) : null}
            {icon?.kind === 'brand' || icon?.kind === 'auto' ? (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-ink">Logo colour</p>
                <div role="radiogroup" aria-label="Logo colour" className="grid grid-cols-4 gap-1.5 rounded-full bg-surface p-1">
                  {([
                    ['page', 'Page'],
                    ['black', 'Black'],
                    ['white', 'White'],
                    ['brand', 'Brand'],
                  ] as const).map(([tone, label]) => {
                    const on = (st.brand ?? 'page') === tone;
                    return (
                      <button
                        key={tone}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => onChange({ brand: tone === 'page' ? undefined : tone })}
                        className={`h-8 rounded-full text-xs font-semibold transition ${on ? 'bg-ink text-card shadow-sm' : 'text-soft hover:bg-card hover:text-ink'}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-muted">Page uses the button’s text colour. Brand uses the platform’s own colour.</p>
              </div>
            ) : null}
          </div>

          {/* Words */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink">Text</p>
            <Segments<string>
              label="Text alignment"
              value={st.align ?? 'page'}
              options={[{ value: 'page', label: 'Page' }, { value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }]}
              onChange={(v) => onChange({ align: v === 'page' ? undefined : (v as 'left' | 'center' | 'right') })}
            />
          </div>

          {/* Look */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink">Look</p>
            <Segments<string>
              label="Look"
              value={own ? 'own' : 'page'}
              options={[{ value: 'page', label: 'Page buttons' }, { value: 'own', label: 'Its own' }]}
              onChange={(v) => onChange(v === 'own' ? { material: pageButton.material, color: pageButton.color, text: pageButton.text } : { material: undefined, color: undefined, text: undefined })}
            />
            {own ? (
              <>
                <select
                  aria-label="Material"
                  value={st.material ?? pageButton.material}
                  onChange={(e) => onChange({ material: e.target.value as Material })}
                  className="h-10 w-full rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
                >
                  {MATERIALS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
                <div className="flex flex-wrap gap-4">
                  <ColorField id="lp-own-colour" label="Colour" value={st.color ?? pageButton.color} onChange={(v) => onChange({ color: v })} />
                  <ColorField id="lp-own-text" label="Text colour" value={st.text ?? pageButton.text} onChange={(v) => onChange({ text: v })} />
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Overlay, blur and a desktop background (lib/linkBackground). Each control
 * shows what's set and clears back to nothing.
 */
function BackgroundExtras({
  appearance, bgKind, bgColor, images, onChange, onDesktopPicture,
}: {
  appearance: LinkAppearance;
  bgKind: string;
  bgColor: string;
  images: Record<string, string>;
  onChange: (patch: LinkAppearance) => void;
  onDesktopPicture: () => void;
}) {
  const fx = cleanBgFx(appearance.bgFx);
  const setFx = (next: typeof fx) => onChange({ bgFx: Object.keys(cleanBgFx(next)).length ? cleanBgFx(next) : undefined });
  const overlay = fx.overlay;
  const desk = appearance.bgDesktop;
  const setDesk = (d: BgDesktop | undefined) => onChange({ bgDesktop: d });
  const deskPic = desk?.kind === 'image' && desk.media_id ? images[`bgd:${desk.media_id}`] ?? images[desk.media_id] : undefined;
  return (
    <>
      <Card title="Overlay and blur">
        <div className="space-y-3">
          <Slider
            id="lp-overlay"
            label="Overlay"
            min={0}
            max={OVERLAY.max}
            step={OVERLAY.step}
            value={overlay?.opacity ?? 0}
            onChange={(opacity) => setFx({ ...fx, overlay: opacity > 0 ? { color: overlay?.color ?? '#000000', opacity, fade: overlay?.fade } : undefined })}
            text={overlay ? `${Math.round(overlay.opacity * 100)}%` : 'None'}
            ariaValueText={overlay ? `${Math.round(overlay.opacity * 100)} percent` : 'None'}
          />
          {overlay ? (
            <div className="flex flex-wrap items-end gap-4">
              <ColorField id="lp-overlay-colour" label="Overlay colour" value={overlay.color} onChange={(color) => setFx({ ...fx, overlay: { ...overlay, color } })} />
              <div className="pb-2">
                <Checkbox checked={!!overlay.fade} onChange={(fade) => setFx({ ...fx, overlay: { ...overlay, fade: fade || undefined } })} label="Fade in from the top" />
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">Darkens or tints the background so your words stay easy to read.</p>
          )}
          {bgKind === 'image' || bgKind === 'video' ? (
            <Slider
              id="lp-bg-blur"
              label="Blur"
              min={0}
              max={BLUR.max}
              step={BLUR.step}
              value={fx.blur ?? 0}
              onChange={(blur) => setFx({ ...fx, blur: blur || undefined })}
              text={fx.blur ? `${fx.blur}px` : 'None'}
              ariaValueText={fx.blur ? `${fx.blur} pixels` : 'None'}
            />
          ) : null}
        </div>
      </Card>

      <Card title="Desktop background">
        <Checkbox
          checked={!!desk}
          onChange={(on) => setDesk(on ? { kind: 'gradient', color: bgColor, color2: '#FFFFFF' } : undefined)}
          label="A different background on wide screens"
          hint="Phones keep the one above."
        />
        {desk ? (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Desktop background type">
              {DESKTOP_BG_KINDS.map((k) => {
                const on = desk.kind === k;
                const label = BG_KINDS.find((x) => x.value === k)?.label ?? k;
                return (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => (k === 'image' ? onDesktopPicture() : setDesk({ kind: k, color: desk.color, color2: desk.color2 ?? '#FFFFFF' }))}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${on ? 'bg-ink text-card' : 'bg-surface text-soft hover:text-ink'}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <ColorField id="lp-desk-colour" label={desk.kind === 'gradient' ? 'Top colour' : desk.kind === 'image' ? 'Colour behind the image' : 'Colour'} value={desk.color} onChange={(color) => setDesk({ ...desk, color })} />
              {desk.kind !== 'flat' && desk.kind !== 'image' ? (
                <ColorField id="lp-desk-colour2" label={desk.kind === 'gradient' ? 'Bottom colour' : 'Pattern colour'} value={desk.color2 ?? '#FFFFFF'} onChange={(color2) => setDesk({ ...desk, color2 })} />
              ) : null}
              {desk.kind === 'image' ? (
                <span className="flex items-end gap-2">
                  {deskPic ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={deskPic} alt="" className="h-10 w-16 rounded-lg object-cover" />
                  ) : null}
                  <button type="button" onClick={onDesktopPicture} className="btn btn-ghost btn-sm">Change image</button>
                </span>
              ) : null}
            </div>
            <p className="text-xs text-muted">Switch the preview to Desktop to see it.</p>
          </div>
        ) : null}
      </Card>
    </>
  );
}

/** The page's motion (lib/linkMotion): how blocks arrive and answer the pointer. */
function MotionCard({ motion, onChange, onPlay }: { motion: PageMotion; onChange: (m: PageMotion | undefined) => void; onPlay: () => void }) {
  const m = cleanPageMotion(motion);
  const set = (patch: Partial<PageMotion>) => {
    const next = cleanPageMotion({ ...m, ...patch });
    onChange(Object.keys(next).length ? next : undefined);
  };
  return (
    <Card
      title="Motion"
      aside={
        <button type="button" onClick={onPlay} disabled={!m.enter} title={m.enter ? 'Replay the entrance on the preview' : 'Pick an entrance first'} className="btn btn-ghost btn-sm">
          Play
        </button>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-xs font-semibold text-ink">Entrance</p>
          <Segments<string> label="Entrance" value={m.enter ?? 'none'} options={[{ value: 'none', label: 'None' }, ...ENTRANCES]} onChange={(v) => set({ enter: v === 'none' ? undefined : (v as PageMotion['enter']) })} />
          {m.enter ? (
            <Checkbox checked={!!m.stagger} onChange={(stagger) => set({ stagger: stagger || undefined })} label="One after another" />
          ) : null}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-semibold text-ink">On hover</p>
          <HoverPicker
            value={m.hover ?? 'lift'}
            onChange={(v) => set({ hover: v === 'lift' ? undefined : (v as PageMotion['hover']) })}
          />
          {m.hover === 'float' ? <p className="text-xs text-muted">Float moves gently all the time, not only on hover.</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Segments<string> label="Ease" value={m.ease ?? 'smooth'} options={[...EASES]} onChange={(v) => set({ ease: v === 'smooth' ? undefined : (v as PageMotion['ease']) })} />
        </div>
        <Slider
          id="lp-motion-int"
          label="Intensity"
          min={INTENSITY.min}
          max={INTENSITY.max}
          step={INTENSITY.step}
          value={m.intensity ?? INTENSITY.def}
          onChange={(intensity) => set({ intensity })}
          text={`${(m.intensity ?? INTENSITY.def).toFixed(2).replace(/\.?0+$/, '')}×`}
        />
        <div className="space-y-2 border-t border-line/60 pt-3">
          <p className="text-xs font-semibold text-ink">Scroll and pointer</p>
          {([
            ['reveal', 'Reveal on scroll', m.enter ? 'Each block plays its entrance as it scrolls into view.' : 'Pick an entrance first.'],
            ['parallax', 'Parallax background', 'A picture, gradient or pattern background drifts slower than the page.'],
            ['magnetic', 'Magnetic buttons', 'Buttons lean toward the mouse.'],
            ['spotlight', 'Cursor light', 'A soft glow in your accent colour follows the mouse.'],
          ] as const).map(([k, label, hint]) => (
            <Checkbox
              key={k}
              checked={!!m[k]}
              disabled={k === 'reveal' && !m.enter}
              onChange={(on) => set({ [k]: on || undefined })}
              label={label}
              hint={hint}
            />
          ))}
        </div>
        <p className="text-xs text-muted">Speed is in Fine-tune. Visitors who ask their device for less motion see none; magnetic and the light need a mouse.</p>
      </div>
    </Card>
  );
}

/** A block's own motion: follow the page, none, or its own entrance and hover. */
function BlockMotionFields({ style, onChange, alwaysOpen = false }: { style: BlockStyle; onChange: (patch: Partial<BlockStyle> | null) => void; alwaysOpen?: boolean }) {
  const st = cleanBlockStyle(style);
  const [openState, setOpen] = useState(!!(st.enter || st.hover));
  const open = alwaysOpen || openState;
  return (
    <div className="mt-5 border-t border-line/60 pt-4">
      {alwaysOpen ? (
        <p className="text-xs font-bold uppercase tracking-wide text-faint">Motion</p>
      ) : (
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-faint hover:text-ink">
        {open ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}Motion
      </button>
      )}
      {open ? (
        <div className="mt-3 space-y-3">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink">Entrance</p>
            <Segments<string> label="Block entrance" value={st.enter ?? 'page'} options={[{ value: 'page', label: 'Page' }, { value: 'none', label: 'None' }, ...ENTRANCES]} onChange={(v) => onChange({ enter: v === 'page' ? undefined : (v as BlockStyle['enter']) })} />
          </div>
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink">On hover</p>
            <HoverPicker
              page
              value={st.hover ?? 'page'}
              onChange={(v) => onChange({ hover: v === 'page' ? undefined : (v as BlockStyle['hover']) })}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The profile header's layout and cover (lib/linkProfile), in the Profile card. */
function ProfileHeaderFields({
  profile,
  coverUrl,
  onPickCover,
  onChange,
}: {
  profile: PageProfile;
  /** The cover's picture (a clip's still frame), once signed. */
  coverUrl?: string;
  onPickCover: () => void;
  onChange: (patch: Partial<PageProfile>) => void;
}) {
  const options: { value: 'stack' | 'side'; label: string }[] = [
    { value: 'stack', label: 'Picture above' },
    { value: 'side', label: 'Picture beside' },
  ];
  const header = profile.header ?? 'stack';
  return (
    <div className="mt-5 space-y-4">
      <div>
        <span className="block text-xs font-semibold text-soft">Cover</span>
        <div className="mt-2 flex items-center gap-3">
          <button
            type="button"
            onClick={onPickCover}
            aria-label={profile.cover ? 'Change cover' : 'Add a cover'}
            className="relative grid aspect-[3/1] w-40 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface"
          >
            {coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={coverUrl} alt="" className="h-full w-full object-cover" />
            ) : (
              <ImagePlus className="h-5 w-5 text-faint" aria-hidden="true" />
            )}
            {profile.cover?.kind === 'video' ? <Film className="absolute bottom-1.5 right-1.5 h-4 w-4 text-white drop-shadow" aria-hidden="true" /> : null}
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <button type="button" onClick={onPickCover} className="btn btn-ghost btn-sm">{profile.cover ? 'Change' : 'Add a picture or clip'}</button>
            {profile.cover ? (
              <button type="button" onClick={() => onChange({ cover: undefined })} className="btn btn-ghost btn-sm">Remove</button>
            ) : null}
          </div>
        </div>
      </div>
      <div>
        <span id="lp-header-label" className="block text-xs font-semibold text-soft">Header</span>
        <div role="radiogroup" aria-labelledby="lp-header-label" className="mt-2 grid grid-cols-2 gap-2">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={header === o.value}
              onClick={() => onChange({ header: o.value === 'side' ? 'side' : undefined })}
              className={`rounded-full px-3 py-2 text-xs font-semibold transition ${header === o.value ? 'bg-ink text-card' : 'bg-surface text-soft hover:text-ink'}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      <SettingRow title="Show profile picture">
        <Switch
          on={profile.avatar !== 'hide'}
          onChange={(on) => onChange({ avatar: on ? undefined : 'hide' })}
          label="Show profile picture"
        />
      </SettingRow>
    </div>
  );
}

/**
 * The verified-owner badge (lib/linkVerify, p193): the switch, and plainly
 * what's missing when the page doesn't qualify yet.
 */
/** Selling needs a paid plan or a trial: say so, with the one-click trial. */
function ShopLock({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="lp-shoplock-t" className="w-full max-w-sm rounded-3xl bg-card p-6 text-center shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-bolt/20 text-2xl" aria-hidden="true">🛍️</span>
        <h2 id="lp-shoplock-t" className="mt-3 font-display text-xl font-extrabold tracking-tight text-ink">Sell on your page</h2>
        <p className="mt-2 text-sm text-muted">Collections and a Shop page of its own come with every paid plan, with lower fees on each sale. Try it free for 7 days, no card needed.</p>
        <Link href="/billing" className="btn btn-bolt mt-5 w-full justify-center">Start 7-day free trial</Link>
        <div className="mt-2 flex justify-center gap-4 text-sm">
          <Link href="/billing" className="font-semibold text-ink underline">See plans</Link>
          <button type="button" onClick={onClose} className="font-semibold text-muted hover:text-ink">Not now</button>
        </div>
      </div>
    </div>,
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}

/**
 * The QR wheel (lib/linkQr): tap links to put them on the ring, in the order
 * tapped; the page's own link is on it (first) unless turned off. Then how it
 * looks (QrLook): the chosen slice's colour, the code's colour, the caption
 * and a logo in the middle of the code.
 */
function QrCard({
  picked,
  look,
  accent,
  blocks,
  name,
  onChange,
}: {
  picked: string[];
  look: QrLook;
  accent: string;
  blocks: LinkBlock[];
  name: (b: LinkBlock) => string;
  onChange: (qr: string[], look: QrLook) => void;
}) {
  const choices = [
    { id: QR_PAGE, label: 'My page', brand: null as string | null },
    ...blocks.filter((b) => QR_KINDS.has(b.kind) && qrUrlOf(b)).map((b) => ({ id: b.id, label: b.kind === 'map' ? b.title?.trim() || `Map: ${b.data?.place ?? ''}` : name(b), brand: b.kind === 'map' ? null : socialOfUrl(b.url) })),
  ];
  const kept = picked.filter((id) => choices.some((c) => c.id === id));
  // What the wheel shows, in order: the page first unless it is off.
  const live = qrOrder(kept, look);
  const setLook = (patch: Partial<QrLook>) => {
    const next: Record<string, unknown> = { ...look, ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    onChange(kept, next as QrLook);
  };
  const toggle = (id: string) => {
    const on = live.includes(id);
    if (id === QR_PAGE) {
      // Off: remember it (the page is on by default). On: back to the default, first.
      if (on) onChange(kept.filter((x) => x !== QR_PAGE), { ...look, page: false });
      else if (live.length < QR_MAX) {
        const rest = { ...look };
        delete rest.page;
        onChange(kept.filter((x) => x !== QR_PAGE), rest);
      }
      return;
    }
    if (on) onChange(kept.filter((x) => x !== id), look);
    else if (live.length < QR_MAX) onChange([...kept, id], look);
  };
  const colorMode = look.color === 'brand' ? 'brand' : look.color ? 'custom' : 'theme';
  return (
    <Card title="QR code">
      <p className="text-xs text-muted">
        The top-right button opens a QR code in a wheel. Each link you pick becomes a slice of the ring; visitors tap a slice to show its code. Your page is on the wheel too, tap it to take it off. Up to {QR_MAX}.
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {choices.map((c) => {
          const at = live.indexOf(c.id);
          const on = at >= 0;
          const full = !on && live.length >= QR_MAX;
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              disabled={full}
              onClick={() => toggle(c.id)}
              className={`inline-flex h-9 max-w-full items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition ${on ? 'bg-accent text-[#1C1A14] shadow-sm' : 'bg-surface text-ink hover:ring-1 hover:ring-line'} ${full ? 'opacity-40' : ''}`}
            >
              {on ? <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[#1C1A14] text-[10px] font-bold text-white">{at + 1}</span> : null}
              {c.brand && BRANDS.has(c.brand) ? <BrandIcon provider={c.brand as BrandProvider} mono className="h-3.5 w-3.5" /> : null}
              <span className="truncate">{c.label}</span>
            </button>
          );
        })}
      </div>
      {choices.length === 1 ? <p className="mt-2 text-xs text-faint">Add links to the page to put them on the wheel.</p> : null}
      {!live.length ? <p className="mt-2 text-xs text-faint">Nothing picked: the QR button is hidden.</p> : null}

      <div className="mt-5 space-y-4">
        <div>
          <p className="mb-1.5 text-xs font-bold text-soft">Style</p>
          <Segments<'wheel' | 'polygon'>
            label="Style"
            value={look.shape === 'polygon' ? 'polygon' : 'wheel'}
            options={[
              { value: 'wheel', label: 'Wheel' },
              { value: 'polygon', label: 'Polygon' },
            ]}
            onChange={(v) => setLook({ shape: v === 'polygon' ? 'polygon' : undefined })}
          />
          {look.shape === 'polygon' ? (
            <p className="mt-1.5 text-xs text-muted">One corner per link: 4 links make a square, 5 a pentagon, 6 a hexagon. Up to 3 links stay a circle.</p>
          ) : null}
        </div>
        <div>
          <p className="mb-1.5 text-xs font-bold text-soft">Chosen slice colour</p>
          <Segments<'theme' | 'brand' | 'custom'>
            label="Chosen slice colour"
            value={colorMode}
            options={[
              { value: 'theme', label: 'Page accent' },
              { value: 'brand', label: 'Brand colour' },
              { value: 'custom', label: 'Custom' },
            ]}
            onChange={(v) => setLook({ color: v === 'brand' ? 'brand' : v === 'custom' ? (/^#[0-9a-f]{6}$/i.test(accent) ? accent : '#25D366') : undefined })}
          />
          {colorMode === 'brand' ? <p className="mt-1.5 text-xs text-muted">WhatsApp turns green, YouTube red, and so on. Plain links keep the page accent.</p> : null}
          {colorMode === 'custom' ? (
            <div className="mt-3">
              <ColorField id="lp-qr-colour" label="Slice colour" value={look.color ?? accent} onChange={(v) => setLook({ color: v })} />
            </div>
          ) : null}
        </div>
        {live.length ? (
          <div>
            <p className="text-xs font-bold text-soft">Each link&apos;s colour</p>
            <p className="mb-2 mt-0.5 text-xs text-muted">Give a link a colour of its own. Links left on Auto follow the setting above.</p>
            <ul className="space-y-1.5">
              {live.map((id) => {
                const c = choices.find((x) => x.id === id);
                if (!c) return null;
                const own = look.colors?.[id];
                const fallback = /^#[0-9a-f]{6}$/i.test(look.color ?? '') ? look.color! : /^#[0-9a-f]{6}$/i.test(accent) ? accent : '#FFC62E';
                const setOwn = (v: string | undefined) => {
                  const next = { ...(look.colors ?? {}) };
                  if (v) next[id] = v.toUpperCase();
                  else delete next[id];
                  setLook({ colors: Object.keys(next).length ? next : undefined });
                };
                return (
                  <li key={id} className="flex items-center gap-2.5 rounded-xl bg-surface py-1.5 pl-3 pr-1.5">
                    {c.brand && BRANDS.has(c.brand) ? <BrandIcon provider={c.brand as BrandProvider} mono className="h-3.5 w-3.5 shrink-0" /> : null}
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink">{c.label}</span>
                    {own ? (
                      <button type="button" onClick={() => setOwn(undefined)} className="shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold text-muted hover:text-ink">
                        Reset
                      </button>
                    ) : (
                      <span className="shrink-0 text-[11px] text-faint">Auto</span>
                    )}
                    <label
                      className={`relative h-8 w-8 shrink-0 cursor-pointer overflow-hidden rounded-lg ${own ? 'ring-1 ring-ink/15' : 'border-2 border-dashed border-line'}`}
                      style={own ? { background: own } : undefined}
                      htmlFor={`lp-qr-c-${id}`}
                      title={own ? `${c.label}: ${own}` : `Pick a colour for ${c.label}`}
                    >
                      <input
                        id={`lp-qr-c-${id}`}
                        type="color"
                        value={own ?? fallback}
                        onChange={(e) => setOwn(e.target.value)}
                        className="absolute inset-0 cursor-pointer opacity-0"
                        aria-label={`Colour for ${c.label}`}
                      />
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <SettingRow title="Colour the code too" hint="The dots take that colour, darkened where needed so phones still scan it.">
          <Switch phone="green" on={!!look.dots} onChange={(on) => setLook({ dots: on ? true : undefined })} label="Colour the code too" />
        </SettingRow>
        <SettingRow title="Logo in the middle" hint="The link's icon in the centre of the code.">
          <Switch phone="green" on={!!look.logo} onChange={(on) => setLook({ logo: on ? true : undefined })} label="Logo in the middle of the code" />
        </SettingRow>
        <div>
          <p className="mb-1.5 text-xs font-bold text-soft">Link name and address</p>
          <Segments<'bottom' | 'top' | 'off'>
            label="Link name and address"
            value={look.caption ?? 'bottom'}
            options={[
              { value: 'top', label: 'Above' },
              { value: 'bottom', label: 'Below' },
              { value: 'off', label: 'Hidden' },
            ]}
            onChange={(v) => setLook({ caption: v === 'bottom' ? undefined : v })}
          />
          {look.caption !== 'off' ? (
            <QrTextField value={look.text ?? ''} onChange={(text) => setLook({ text: text || undefined })} />
          ) : null}
        </div>
      </div>
    </Card>
  );
}

/** The caption's own line (QrLook.text), saved on blur so typing doesn't save every key. */
function QrTextField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <label className="mt-3 block" htmlFor="lp-qr-text">
      <span className="mb-1.5 block text-xs font-bold text-soft">Your own words (optional)</span>
      <input
        id="lp-qr-text"
        value={text}
        maxLength={QR_TEXT_MAX}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== value && onChange(text.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        placeholder="The link's name, e.g. Scan to chat"
        className="h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40"
      />
    </label>
  );
}

function BadgeCard({
  on,
  handle,
  status,
  matched,
  checking,
  onToggle,
  onCheck,
}: {
  on: boolean;
  handle: string;
  /** The plan and the accounts Sosial has checked; null while loading. */
  status: { paid: boolean; accounts: Identity[] } | null;
  /** Those that match this page. */
  matched: Identity[];
  checking: boolean;
  onToggle: (on: boolean) => void;
  onCheck: () => void;
}) {
  const key = (a: Identity) => `${a.provider}:${a.username}`;
  const ok = new Set(matched.map(key));
  const live = on && !!status?.paid && matched.length > 0;
  return (
    <Card title="Verified owner badge">
      <div className="flex items-center justify-between gap-4">
        <span id="lp-badge-label" className="min-w-0">
          <span className="block text-sm font-semibold">Show the badge when you qualify</span>
          <span className="block text-xs text-muted">
            A blue check on your profile picture. Visitors who tap it see which accounts Sosial checked. Only accounts Sosial has checked count, so it can’t be bought or faked.
          </span>
        </span>
        <Switch phone="green" on={on} onChange={onToggle} labelledBy="lp-badge-label" />
      </div>

      <div className="mt-4 rounded-2xl bg-surface p-3 text-sm">
        {status === null ? (
          <p className="text-faint">Checking your accounts…</p>
        ) : !status.paid ? (
          <p>The badge comes with a paid plan. <Link href="/billing" className="font-semibold underline">See plans</Link></p>
        ) : !status.accounts.length ? (
          <p>
            Sosial hasn’t checked any of your accounts yet. Connect Instagram, TikTok, X, YouTube, Threads, Pinterest, Bluesky or a Facebook Page in{' '}
            <Link href="/channels" className="font-semibold underline">Channels</Link>, then check again.
          </p>
        ) : (
          <>
            <ul className="space-y-1.5">
              {status.accounts.map((a) => (
                <li key={key(a)} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">
                    @{a.username} <span className="text-faint">on {PROVIDER_NAMES[a.provider] ?? a.provider}</span>
                  </span>
                  <span className={`shrink-0 text-xs font-semibold ${ok.has(key(a)) ? 'text-[#2E9E5B]' : 'text-faint'}`}>{ok.has(key(a)) ? 'Matches this page' : 'Doesn’t match'}</span>
                </li>
              ))}
            </ul>
            {!matched.length ? (
              <p className="mt-3 text-xs text-muted">
                An account counts when its username is this page’s handle (@{handle}), or when you add that profile to your page as a social icon.
              </p>
            ) : null}
          </>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className={`text-xs ${live ? 'font-semibold text-[#2E9E5B]' : 'text-faint'}`}>
          {live ? `Showing on your page: ${badgeText(matched)}` : on ? 'Not showing yet.' : 'Off.'}
        </p>
        <button type="button" onClick={onCheck} disabled={checking} className="btn btn-ghost btn-sm">
          {checking ? 'Checking…' : 'Check my accounts again'}
        </button>
      </div>
      <p className="mt-2 text-xs text-faint">
        The badge means Sosial confirmed you own the account through its own sign-in. It isn’t an identity check. It goes away by itself if the account is disconnected or the plan ends. TikTok accounts need at least one video to be checked.
      </p>
    </Card>
  );
}

/**
 * Templates (lib/linkTemplates, p195): start from someone's look, or share
 * this page's. Applying is one undoable edit; sharing takes the look only.
 */
function TemplatesCard({
  gallery,
  mine,
  handle,
  sharing,
  onUse,
  onShare,
  onDelete,
}: {
  /** Published templates (null while loading). */
  gallery: LinkTemplate[] | null;
  /** This workspace's own (hidden ones too: an admin hid them). */
  mine: (LinkTemplate & { hidden: boolean })[];
  handle: string;
  sharing: boolean;
  onUse: (t: LinkTemplate) => void;
  onShare: (x: { name: string; description: string; credit: boolean }) => void;
  onDelete: (t: LinkTemplate) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [credit, setCredit] = useState(true);
  return (
    <Card title="Templates">
      <p className="-mt-1 mb-3 text-xs text-muted">Looks other creators shared. Your words, links and pictures stay; only the design changes, and Undo brings yours back.</p>
      {gallery === null ? (
        <p className="text-sm text-faint">Loading templates…</p>
      ) : gallery.length ? (
        <div className="grid grid-cols-3 gap-2.5">
          {gallery.map((t) => (
            <button key={t.id} type="button" onClick={() => onUse(t)} title={t.description || t.name} className="group overflow-hidden rounded-2xl text-left transition hover:-translate-y-0.5">
              <LinkTemplatePreview doc={t.doc} className="rounded-t-2xl" />
              <span className="block bg-surface px-2 py-1.5">
                <span className="block truncate text-xs font-bold text-ink">{t.featured ? '★ ' : ''}{t.name}</span>
                <span className="block truncate text-[11px] text-faint">{t.author_handle ? `by @${t.author_handle}` : `${t.uses} ${t.uses === 1 ? 'use' : 'uses'}`}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-faint">No templates yet. Be the first to share one.</p>
      )}

      <div className="mt-5 border-t border-line/60 pt-4">
        {open ? (
          <div className="space-y-2">
            <p className="text-sm font-semibold">Share this page’s look</p>
            <p className="text-xs text-muted">Shares the design only: colours, fonts, buttons, background and layout. Never your words, links or pictures (a picture background becomes its colour).</p>
            <input id="lp-tpl-name" value={name} onChange={(e) => setName(e.target.value.slice(0, TEMPLATE_MAX.name))} placeholder="Name, e.g. Midnight neon" className="h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40" />
            <input id="lp-tpl-desc" value={description} onChange={(e) => setDescription(e.target.value.slice(0, TEMPLATE_MAX.description))} placeholder="One line about it (optional)" className="h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40" />
            <Checkbox checked={credit} onChange={setCredit} label={<>Credit it to @{handle}</>} />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={sharing || !name.trim()}
                onClick={() => {
                  onShare({ name, description, credit });
                  setName('');
                  setDescription('');
                  setOpen(false);
                }}
                className="btn btn-bolt btn-sm"
              >
                {sharing ? 'Sharing…' : 'Share'}
              </button>
              <button type="button" onClick={() => setOpen(false)} className="btn btn-ghost btn-sm">Cancel</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost btn-sm">Share this page’s look as a template</button>
        )}
        {mine.length ? (
          <div className="mt-4">
            <p className="text-xs font-semibold text-soft">Shared from this workspace</p>
            <ul className="mt-1.5 divide-y divide-line/60">
              {mine.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <span className="shrink-0 text-xs text-faint">{t.hidden ? 'Hidden by Sosial' : `${t.uses} ${t.uses === 1 ? 'use' : 'uses'}`}</span>
                  <button type="button" onClick={() => onDelete(t)} className="shrink-0 text-xs font-semibold text-soft hover:text-ink">Delete</button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/** A ranked list with a bar for each row (sources, countries, devices). */
function BreakdownList({ rows, label, value, empty }: { rows: Breakdown[]; label: (key: string) => string; value: (r: Breakdown) => number; empty: string }) {
  const top = rows.filter((r) => value(r) > 0).slice(0, 8);
  const max = Math.max(1, ...top.map(value));
  const total = rows.reduce((t, r) => t + value(r), 0);
  if (!top.length) return <p className="text-sm text-faint">{empty}</p>;
  return (
    <ul className="space-y-2">
      {top.map((r) => (
        <li key={r.key} className="text-sm">
          <span className="flex items-center gap-3">
            <span className="min-w-0 flex-1 truncate text-ink">{label(r.key)}</span>
            <span className="shrink-0 tabular-nums text-soft">{value(r)}</span>
            <span className="w-10 shrink-0 text-right text-xs tabular-nums text-faint">{Math.round((value(r) / Math.max(1, total)) * 100)}%</span>
          </span>
          <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-surface">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${(value(r) / max) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Analytics tab (lib/linkAnalytics, p196): views, unique visitors per
 * day, clicks and click rate over a chosen window; a day-by-day chart; where
 * visitors come from, their countries and devices; and clicks per button,
 * down to each link of a dropdown and product of a collection.
 */
function AnalyticsPanel({
  analytics,
  range,
  ranges,
  onRange,
  blocks,
  maxDays,
  canUpgrade,
  full,
}: {
  analytics: PageAnalytics | null;
  range: number;
  ranges: number[];
  onRange: (days: number) => void;
  blocks: LinkBlock[];
  /** The plan's history window. */
  maxDays: number;
  canUpgrade: boolean;
  /** Visitors, sources, countries, devices, item clicks, ranges and CSV; otherwise views and clicks only. */
  full: boolean;
}) {
  const a = analytics ?? EMPTY_ANALYTICS;
  const series = fillDays(a.days, range);
  const max = Math.max(1, ...series.map((d) => d.views));
  const t = a.totals;
  const short = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const download = () => {
    const url = URL.createObjectURL(new Blob([analyticsCsv(series)], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `link-page-${range}-days.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const clickable = blocks.filter((b) => BLOCKS[b.kind]?.clicks);
  const itemTitles = (b: LinkBlock): string[] => (b.kind === 'dropdown' ? (b.data?.links ?? []).map((l) => l.title) : b.kind === 'collection' ? (b.data?.items ?? []).map((it) => it.title) : bannerSlides(b).map((sl, i) => sl.title || `Slide ${i + 1}`));
  return (
    <div className="space-y-5">
      {full ? (
      <div className="flex flex-wrap items-center gap-2">
        <span role="radiogroup" aria-label="Time range" className="inline-flex rounded-full bg-card p-1 text-sm font-semibold">
          {ranges.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={range === d} onClick={() => onRange(d)} className={`rounded-full px-3.5 py-1.5 transition ${range === d ? 'bg-ink text-card' : 'text-soft hover:text-ink'}`}>
              {d === 365 ? '1 year' : `${d} days`}
            </button>
          ))}
        </span>
        <button type="button" onClick={download} disabled={!analytics} className="btn btn-ghost btn-sm ml-auto">Download CSV</button>
      </div>
      ) : null}
      {canUpgrade && maxDays < 365 ? (
        <p className="text-xs text-faint">Your plan keeps {maxDays} days. <Link href="/billing" className="underline">Upgrade</Link> for up to a year.</p>
      ) : null}

      <div className={`grid gap-3 ${full ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
        {[
          ['Views', String(t.views), 'Every time the page opened'],
          ...(full ? [['Visitors', String(t.visitors), 'Different people each day, no cookies']] : []),
          ['Clicks', String(t.clicks), 'Taps on your buttons'],
          ['Click rate', ctr(t.views, t.clicks), 'Clicks per view'],
        ].map(([label, value, hint]) => (
          <div key={label} className="rounded-3xl bg-card px-5 py-4" title={hint}>
            <p className="text-xs text-faint">{label}</p>
            <p className="mt-1 font-display text-3xl font-extrabold tabular-nums">{analytics ? value : '…'}</p>
          </div>
        ))}
      </div>

      <Card title={range === 365 ? 'The last year' : `The last ${range} days`}>
        {t.views || t.clicks ? (
          <>
            <div className="flex h-40 items-end gap-px lg:h-56" role="img" aria-label={`Views per day over the last ${range} days`}>
              {series.map((d) => (
                <span key={d.day} className="group relative flex h-full flex-1 flex-col justify-end" title={`${short(d.day)}: ${d.views} views, ${d.visitors} visitors, ${d.clicks} clicks`}>
                  <span className="block w-full rounded-t-[3px] bg-accent transition group-hover:opacity-80" style={{ height: `${d.views ? Math.max(3, (d.views / max) * 100) : 0}%` }} />
                </span>
              ))}
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-faint">
              <span>{short(series[0].day)}</span>
              <span>Today</span>
            </div>
          </>
        ) : (
          <p className="text-sm text-faint">{analytics ? 'No visits in this time. Share your link and the numbers show up here.' : 'Loading…'}</p>
        )}
      </Card>

      {full ? (
      <div className="grid gap-5 sm:grid-cols-2 2xl:grid-cols-4">
        <Card title="Where visitors come from">
          <BreakdownList rows={a.referrers} label={(k) => k} value={(r) => r.views} empty="No sources yet. Visits from apps that hide where they came from (and typed links) don’t show here." />
        </Card>
        <Card title="Countries">
          <BreakdownList rows={a.countries} label={(k) => countryName(k)} value={(r) => r.views} empty="No countries yet." />
        </Card>
        <Card title="Devices">
          <BreakdownList rows={a.devices} label={(k) => (k === 'mobile' ? 'Phone' : k === 'tablet' ? 'Tablet' : 'Computer')} value={(r) => r.views} empty="No devices yet." />
        </Card>
        <Card title="Clicks by country">
          <BreakdownList rows={a.countries} label={(k) => countryName(k)} value={(r) => r.clicks} empty="No clicks yet." />
        </Card>
      </div>
      ) : null}

      <div id="lp-clicks" />
      <Card title="Clicks per button">
        {clickable.length ? (
          <ul className="divide-y divide-line-soft">
            {clickable
              .slice()
              .sort((x, y) => (a.blocks[y.id] ?? 0) - (a.blocks[x.id] ?? 0))
              .map((b) => {
                const titles = full ? itemTitles(b) : [];
                const per = a.items[b.id] ?? {};
                return (
                  <li key={b.id} className="py-2.5 text-sm">
                    <span className="flex items-center gap-3">
                      <span className="min-w-0 flex-1 truncate text-ink">{b.title || b.url || BLOCKS[b.kind].label}</span>
                      <span className="font-semibold tabular-nums text-ink">{a.blocks[b.id] ?? 0}</span>
                    </span>
                    {titles.length ? (
                      <ul className="mt-1.5 space-y-1 border-l-2 border-line pl-3">
                        {titles
                          .map((title, i) => ({ title, i, n: per[i] ?? 0 }))
                          .sort((x, y) => y.n - x.n)
                          .map((it) => (
                            <li key={it.i} className="flex items-center gap-3 text-xs">
                              <span className="min-w-0 flex-1 truncate text-soft">{it.title || `Item ${it.i + 1}`}</span>
                              <span className="tabular-nums text-soft">{it.n}</span>
                            </li>
                          ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
          </ul>
        ) : (
          <p className="text-sm text-faint">Add some links first.</p>
        )}
      </Card>
      {full ? (
        <p className="px-1 text-xs text-faint">
          Counted without cookies and without keeping anyone’s IP address. Visitors are counted per day, so the total adds up each day’s different people. Days run on UTC.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The share preview (p229): what a pasted link to the page shows in WhatsApp,
 * Facebook, X, LinkedIn and Telegram. A picture (1200 x 630 suggested), a
 * title and a description; each falls back to the page's own when empty.
 */
function SharePreviewSettings({
  handle,
  host,
  name,
  about,
  picture,
  fallbackPicture,
  title,
  desc,
  onTitle,
  onDesc,
  onSave,
  onPick,
  onRemovePicture,
}: {
  handle: string;
  host: string;
  name: string;
  about: string;
  picture?: string;
  fallbackPicture?: string;
  title: string;
  desc: string;
  onTitle: (v: string) => void;
  onDesc: (v: string) => void;
  onSave: (patch: { title?: string; desc?: string }) => void;
  onPick: () => void;
  onRemovePicture: () => void;
}) {
  const shownTitle = title.trim() || name;
  const shownDesc = desc.trim() || about;
  return (
    <div className="space-y-3">
      {/* How it looks when shared: the big picture card most apps draw. */}
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <button type="button" onClick={onPick} className="relative block w-full bg-card" style={{ aspectRatio: `${SHARE_SIZE.width} / ${SHARE_SIZE.height}` }} aria-label={picture ? 'Change the share picture' : 'Add a share picture'}>
          {picture ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={picture} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <span className="absolute inset-0 grid place-items-center p-4 text-center">
              {fallbackPicture ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={fallbackPicture} alt="" className="mb-2 h-14 w-14 rounded-full object-cover" />
              ) : null}
              <span className="text-xs font-semibold text-soft">Add a picture · {SHARE_SIZE.width} × {SHARE_SIZE.height} px</span>
            </span>
          )}
        </button>
        <div className="space-y-0.5 px-3.5 py-3">
          <p className="truncate text-[11px] uppercase tracking-wide text-faint">{host}/@{handle}</p>
          <p className="line-clamp-2 text-sm font-bold text-ink">{shownTitle}</p>
          {shownDesc ? <p className="line-clamp-2 text-xs text-soft">{shownDesc}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onPick} className="btn btn-ghost btn-sm">{picture ? 'Change picture' : 'Add picture'}</button>
        {picture ? <button type="button" onClick={onRemovePicture} className="btn btn-ghost btn-sm">Remove</button> : null}
      </div>
      <p className="text-xs text-faint">
        Suggested size: {SHARE_SIZE.width} × {SHARE_SIZE.height} px (1.91:1), JPG or PNG under 5 MB. Keep words and faces in the middle: some apps crop the edges or show a square.
      </p>
      <label className="block rounded-2xl bg-surface px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-share-title">
        <span className="flex items-center justify-between text-xs font-semibold text-soft">
          Title<span className="font-normal text-faint">{title.length}/{SHARE_MAX.title}</span>
        </span>
        <input id="lp-share-title" value={title} onChange={(e) => onTitle(e.target.value.slice(0, SHARE_MAX.title))} onBlur={() => onSave({ title: title.trim() || undefined })} placeholder={name} className="w-full bg-transparent text-sm text-ink focus:outline-none" />
      </label>
      <label className="block rounded-2xl bg-surface px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent" htmlFor="lp-share-desc">
        <span className="flex items-center justify-between text-xs font-semibold text-soft">
          Description<span className="font-normal text-faint">{desc.length}/{SHARE_MAX.desc}</span>
        </span>
        <textarea id="lp-share-desc" value={desc} rows={2} onChange={(e) => onDesc(e.target.value.replace(/\n/g, ' ').slice(0, SHARE_MAX.desc))} onBlur={() => onSave({ desc: desc.trim() || undefined })} placeholder={about || 'A line about what people will find here'} className="w-full resize-none bg-transparent text-sm text-ink focus:outline-none" />
      </label>
      <p className="text-xs text-faint">Apps keep a copy of the preview for a while, so a change can take a day to show where the link was already shared.</p>
    </div>
  );
}
