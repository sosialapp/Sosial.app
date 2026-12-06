'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from '@/components/icons';
import { BRAND_MARKS, LOCAL_ICON } from '@/components/SourceMarks';
import { createClient } from '@/lib/supabase/client';
import {
  cloudConnected, loginCloud, getValidCloudToken, invokeStock, disconnectCloud, ensureCloudSynced, disconnectCloudEverywhere, fetchProgressBlob, type CloudProvider,
  listDriveFiles, downloadDriveFile, type CloudDriveFile,
  listOneDriveFiles, downloadOneDriveFile, type CloudOneDriveItem,
  createPhotosSession, photosSessionDone, listPickedPhotos, downloadPickedPhoto, pickerThumbUrl, type CloudPhoto,
  listDropboxFolder, searchDropbox, downloadDropboxFile, type CloudDropboxEntry,
  listCanvaDesigns, downloadCanvaDesigns, type CloudCanvaDesign,
} from '@/lib/cloudSources';

export interface StockItem {
  id: string;
  kind: 'image' | 'video';
  thumb: string;
  full: string;
  author: string;
  authorUrl: string;
  source: 'unsplash';
}

type Source = 'drive' | 'gphotos' | 'dropbox' | 'canva' | 'unsplash' | 'onedrive';

const SOURCES = [
  { id: 'dropbox', label: 'Dropbox', icon: 'dropbox' },
  { id: 'canva', label: 'Canva', icon: 'canva' },
  { id: 'unsplash', label: 'Unsplash', icon: 'unsplash' },
  { id: 'onedrive', label: 'OneDrive', icon: 'onedrive' },
] as const;

// Google media (Drive + Photos) is pending Google OAuth verification, the
// restricted scopes cannot be granted until CASA completes. Greyed "Soon"
// until then; connect code stays intact for instant re-enable.
const SOON = [
  { label: 'Google Drive', icon: 'drive' },
  { label: 'Google Photos', icon: 'gphotos' },
];

const PANEL_H = 480;

/**
 * Add-media dropdown for the web composer (shared by composer + idea editors
 * via PostBox), anchored under the media button through a portal. Stock via
 * edge search fns; Drive/Photos/Dropbox via popup OAuth, tokens stay in
 * localStorage (this browser only). Downloads resolve to Files for onAddFiles;
 * Unsplash items also return a credit line.
 */
export default function MediaSourcesDialog({
  open,
  getAnchor,
  onClose,
  onAttach,
  onPickLocal,
}: {
  open: boolean;
  /** Live anchor, called on every scroll/resize so the panel sticks to the button. */
  getAnchor: () => { left: number; topEdge: number; bottom: number } | null;
  onClose: () => void;
  onAttach: (files: File[], credit?: string) => void;
  onPickLocal?: () => void;
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<'photo' | 'video'>('photo');
  const [items, setItems] = useState<StockItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState<{ id: string; progress: number | null } | null>(null);
  const track = (id: string) => (pct: number) => setDownloading((d) => (d?.id === id ? { id, progress: pct } : d));
  const [err, setErr] = useState<string | null>(null);
  // Cloud
  const [authed, setAuthed] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [folders, setFolders] = useState<{ id: string; name: string }[]>([]);
  const [folderStack, setFolderStack] = useState<{ id: string; name: string }[]>([]);
  const [driveFiles, setDriveFiles] = useState<CloudDriveFile[]>([]);
  const [photos, setPhotos] = useState<CloudPhoto[]>([]);
  const [picking, setPicking] = useState(false);
  const [dbxFolders, setDbxFolders] = useState<CloudDropboxEntry[]>([]);
  const [dbxStack, setDbxStack] = useState<{ name: string; path: string }[]>([]);
  const [dbxFiles, setDbxFiles] = useState<CloudDropboxEntry[]>([]);
  // OneDrive
  const [odFiles, setOdFiles] = useState<CloudOneDriveItem[]>([]);
  const [odStack, setOdStack] = useState<{ id: string; name: string }[]>([]);
  // Multi-select: per-tile circles, then one Attach.
  const [selMap, setSelMap] = useState<
    Record<string, { source: 'dropbox' | 'onedrive' | 'drive'; file: CloudDropboxEntry | CloudOneDriveItem | CloudDriveFile }>
  >({});
  const selCount = Object.keys(selMap).length;
  // Canva
  const [canvaDesigns, setCanvaDesigns] = useState<CloudCanvaDesign[]>([]);
  const [canvaKind, setCanvaKind] = useState<'image' | 'video'>('image');
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  // Follow mode: re-anchor the panel to the button on any page scroll or
  // resize so it never floats away. rAF-throttled; panel-internal scrolls
  // are contained (overscroll) and don't move the anchor anyway.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    let queued = false;
    const onMove = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        setTick((t) => t + 1);
      });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open, onClose]);

  if (!open || !mounted) return null;

  const reset = () => {
    setItems([]);
    setQuery('');
    setErr(null);
    setPhotos([]);
    setPicking(false);
    setFolders([]);
    setFolderStack([]);
    setDbxFolders([]);
    setDbxFiles([]);
    setDbxStack([]);
    setOdFiles([]);
    setOdStack([]);
    setCanvaDesigns([]);
    setAuthed(false);
    setSelMap({});
  };

  const loadDriveInto = async (folderId?: string, q?: string) => {
    const r = await listDriveFiles(folderId, q);
    setDriveFiles(r.files);
    if (!q) setFolders(r.folders);
  };

  const loadDropboxInto = async (path?: string, q?: string) => {
    if (q) {
      setDbxFiles(await searchDropbox(q));
      setDbxFolders([]);
      return;
    }
    const r = await listDropboxFolder(path);
    setDbxFolders(r.folders);
    setDbxFiles(r.files);
  };

  const loadOneDriveInto = async (folderId?: string, q?: string) => {
    const r = await listOneDriveFiles(folderId, q);
    setOdFiles(r.files);
    if (!q) setFolders(r.folders);
  };

  const loadCloud = async (id: Source, q?: string) => {
    // Photos opens Google's picker widget from a button, no in-dialog browser.
    if (id === 'gphotos') return;
    setBusy(true);
    setErr(null);
    try {
      if (id === 'drive') {
        await loadDriveInto(folderStack.length ? folderStack[folderStack.length - 1].id : undefined, q);
      } else if (id === 'dropbox') {
        await loadDropboxInto(dbxStack.length ? dbxStack[dbxStack.length - 1].path : undefined, q);
      } else if (id === 'onedrive') {
        await loadOneDriveInto(odStack.length ? odStack[odStack.length - 1].id : undefined, q);
      } else if (id === 'canva') {
        const r = await listCanvaDesigns(q);
        setCanvaDesigns(r.designs);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'That source refused, try again.');
    } finally {
      setBusy(false);
    }
  };

  const openSource = async (id: Source) => {
    reset();
    setSource(id);
    if (id === 'unsplash') { setType('photo'); }
    if (id === 'drive' || id === 'gphotos' || id === 'dropbox' || id === 'canva' || id === 'onedrive') {
      const provider: CloudProvider =
        id === 'dropbox' ? 'dropbox' : id === 'canva' ? 'canva' : id === 'onedrive' ? 'onedrive' : 'google';
      // Local first, then the user's cloud connection (connect-once-anywhere).
      if (!cloudConnected(provider)) {
        const synced = await ensureCloudSynced(provider).catch(() => false);
        if (!synced) return;
      }
      setAuthed(true);
      void loadCloud(id);
    }
  };

  const disconnectSource = () => {
    if (!source || !isCloud) return;
    const provider: CloudProvider =
      source === 'dropbox' ? 'dropbox' : source === 'canva' ? 'canva' : source === 'onedrive' ? 'onedrive' : 'google';
    if (!window.confirm(`Disconnect ${label}? This forgets the login here and in the cloud. Your files stay untouched.`)) return;
    void disconnectCloudEverywhere(provider);
    setAuthed(false);
    reset();
  };

  const connect = async () => {
    if (!source || connecting) return;
    const provider: CloudProvider =
      source === 'dropbox' ? 'dropbox' : source === 'canva' ? 'canva' : source === 'onedrive' ? 'onedrive' : 'google';
    setConnecting(true);
    setErr(null);
    try {
      const ok = await loginCloud(provider);
      if (!ok) {
        setErr('Sign-in was cancelled.');
        return;
      }
      await getValidCloudToken(provider);
      setAuthed(true);
      await loadCloud(source);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not connect.');
    } finally {
      setConnecting(false);
    }
  };

  const selKey = (s: string, id: string) => `${s}:${id}`;
  const isSel = (s: string, id: string) => !!selMap[selKey(s, id)];

  const toggleSel = (
    s: 'dropbox' | 'onedrive' | 'drive',
    id: string,
    file: CloudDropboxEntry | CloudOneDriveItem | CloudDriveFile,
  ) => {
    setErr(null);
    setSelMap((m) => {
      const k = selKey(s, id);
      if (m[k]) {
        const n = { ...m };
        delete n[k];
        return n;
      }
      return { ...m, [k]: { source: s, file } };
    });
  };

  /** Download every selected file, attach what succeeds, stay open on partial failure. */
  const attachSelected = async () => {
    const keys = Object.keys(selMap);
    if (downloading || keys.length === 0) return;
    setDownloading({ id: '__batch__', progress: null });
    setErr(null);
    const files: File[] = [];
    const failedKeys: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const entry = selMap[keys[i]];
      try {
        const onP = (pct: number) =>
          setDownloading((d) =>
            d && d.id === '__batch__'
              ? { id: '__batch__', progress: Math.round(((i + pct / 100) / keys.length) * 100) }
              : d,
          );
        if (entry.source === 'dropbox') files.push(await downloadDropboxFile(entry.file as CloudDropboxEntry, onP));
        else if (entry.source === 'onedrive') files.push(await downloadOneDriveFile(entry.file as CloudOneDriveItem, onP));
        else files.push(await downloadDriveFile(entry.file as CloudDriveFile, onP));
      } catch {
        failedKeys.push(keys[i]);
      }
    }
    setDownloading(null);
    if (files.length > 0) onAttach(files);
    if (failedKeys.length === 0) {
      setSelMap({});
      onClose();
    } else {
      // Keep the failures selected for retry.
      setSelMap((m) => Object.fromEntries(failedKeys.map((k) => [k, m[k]]).filter(([, v]) => !!v)));
      setErr(
        files.length === 0
          ? 'Could not attach those files.'
          : `${failedKeys.length} of ${keys.length} failed — attached the rest, retry or pick others.`,
      );
    }
  };

  /** Attach/Clear footer, pinned to the panel bottom so it never scrolls away. */
  const selFooter = () =>
    selCount === 0 ? null : (
      <div className="flex shrink-0 items-center gap-2 border-t border-line-soft bg-card px-3 py-2.5">
        <button
          type="button"
          onClick={() => void attachSelected()}
          disabled={downloading !== null}
          className="flex-1 rounded-full bg-ink px-4 py-2 text-xs font-bold text-paper transition disabled:opacity-40"
        >
          {downloading?.id === '__batch__' && typeof downloading.progress === 'number'
            ? `Attaching ${downloading.progress}%`
            : `Attach (${selCount})`}
        </button>
        <button
          type="button"
          onClick={() => setSelMap({})}
          className="rounded-full px-3 py-2 text-xs font-bold text-muted transition hover:text-ink"
        >
          Clear
        </button>
      </div>
    );

  const searchStock = async () => {
    if (source !== 'unsplash' || !query.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const data = await invokeStock('unsplash-search', {
        query: query.trim(),
        type,
        per_page: 12,
      });
      const list = (Array.isArray((data as any)?.items) ? (data as any).items : []) as StockItem[];
      setItems(list.map((x) => ({ ...x, source: 'unsplash' as const })));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Search failed.');
    } finally {
      setBusy(false);
    }
  };

  const search = () => {
    if (!source || busy) return;
    if (source === 'drive' || source === 'gphotos' || source === 'dropbox' || source === 'canva' || source === 'onedrive') {
      void loadCloud(source, query.trim() || undefined);
      return;
    }
    void searchStock();
  };

  const pickStock = async (item: StockItem) => {
    if (downloading) return;
    setDownloading({ id: item.id, progress: null });
    try {
      const blob = await fetchProgressBlob(item.full, {}, track(item.id)).catch(() => null);
      if (!blob) throw new Error('Download failed, try another one.');
      const isVideo = item.kind === 'video';
      const file = new File([blob], `${item.source}-${item.id}.${isVideo ? 'mp4' : 'jpg'}`, { type: isVideo ? 'video/mp4' : 'image/jpeg' });
      const credit = item.source === 'unsplash' ? `Photo by ${item.author} on Unsplash (${item.authorUrl})` : undefined;
      // Unsplash production requirement: a download event fires when a photo
      // is used. Fire-and-forget, the attach never waits on it.
      void invokeStock('unsplash-download', { id: item.id }).catch(() => {});
      onAttach([file], credit);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setDownloading(null);
    }
  };

  const pickOneDrive = async (f: CloudOneDriveItem) => {
    if (downloading) return;
    setDownloading({ id: f.id, progress: null });
    try {
      onAttach([await downloadOneDriveFile(f, track(f.id))]);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setDownloading(null);
    }
  };

  const pickDrive = async (f: CloudDriveFile) => {
    if (downloading) return;
    setDownloading({ id: f.id, progress: null });
    try {
      onAttach([await downloadDriveFile(f, track(f.id))]);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setDownloading(null);
    }
  };

  const pickPhoto = async (p: CloudPhoto) => {
    if (downloading) return;
    setDownloading({ id: p.id, progress: null });
    try {
      onAttach([await downloadPickedPhoto(p)]);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setDownloading(null);
    }
  };

  /** Photos picker session: popup Google UI → poll → show what was picked. */
  const openPhotosPicker = async () => {
    if (picking) return;
    setPicking(true);
    setErr(null);
    try {
      const session = await createPhotosSession();
      const pop = window.open(session.pickerUri, 'sosial-photos', 'width=640,height=720');
      if (!pop) throw new Error('Allow popups for this site, then try again.');
      console.log('[photos] session', session.id, 'popup opened');
      const deadline = Date.now() + 8 * 60 * 1000;
      let done = false;
      let lastPollErr: string | null = null;
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          done = await photosSessionDone(session.id);
          console.log('[photos] poll', session.id.slice(0, 8), done ? 'SET' : 'not set');
          if (done) break;
          lastPollErr = null;
        } catch (e) {
          lastPollErr = e instanceof Error ? e.message : 'Poll failed.';
          console.warn('[photos] poll error:', lastPollErr);
        }
        if (Date.now() > deadline) break;
      }
      try {
        pop.close();
      } catch {}
      // Grace: Done sometimes lands a beat after the popup closes.
      if (!done) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          done = await photosSessionDone(session.id);
          console.log('[photos] grace poll', done ? 'SET' : 'not set');
        } catch (e) {
          lastPollErr = e instanceof Error ? e.message : 'Poll failed.';
        }
      }
      if (!done) {
        if (lastPollErr) throw new Error(lastPollErr);
        setErr('Nothing was picked, open the picker and choose at least one photo.');
        return;
      }
      const picked = await listPickedPhotos(session.id);
      console.log('[photos] picked', picked.length, 'items');
      if (!picked.length) {
        setErr('Nothing was picked, try again.');
        return;
      }
      // Auto-attach: fetch each picked item once through the proxy (Picker
      // URLs are single-use) and land the Files straight in the composer.
      // Proxy streams carry no total, so the batch shows indeterminate text.
      setDownloading({ id: '__batch__', progress: null });
      try {
        const files: File[] = [];
        for (const p of picked) {
          try {
            files.push(await downloadPickedPhoto(p));
          } catch {
            /* one bad item must not sink the batch */
          }
        }
        if (!files.length) {
          setErr('Could not fetch the picked photos, try again.');
          return;
        }
        onAttach(files);
        onClose();
      } finally {
        setDownloading(null);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Photos picker failed to open.');
    } finally {
      setPicking(false);
    }
  };

  const pickDropbox = async (f: CloudDropboxEntry) => {
    if (downloading) return;
    setDownloading({ id: f.path, progress: null });
    try {
      onAttach([await downloadDropboxFile(f, track(f.path))]);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setDownloading(null);
    }
  };

  const pickCanva = async (d: CloudCanvaDesign) => {
    if (downloading) return;
    setDownloading({ id: d.id, progress: null });
    try {
      onAttach(await downloadCanvaDesigns(d, canvaKind, track(d.id)));
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setDownloading(null);
    }
  };

  const isCloud = source === 'drive' || source === 'gphotos' || source === 'dropbox' || source === 'canva' || source === 'onedrive';
  const label = SOURCES.find((s) => s.id === source)?.label ?? '';
  const placeholder =
    source === 'drive' ? 'Search Drive…' : source === 'gphotos' ? 'Search Photos…' : source === 'dropbox' ? 'Search Dropbox…' : source === 'onedrive' ? 'Search OneDrive…' : source === 'canva' ? 'Search designs…' : 'Search stock…';

  const cellFor = (cellId: string, thumb: string | undefined, name: string, kind: 'image' | 'video', onPick: () => void, selected = false, onToggle?: () => void) => (
    <button
      key={cellId}
      type="button"
      onClick={onPick}
      className={`group relative overflow-hidden rounded-xl border text-left ${
        selected ? 'border-ink ring-2 ring-ink/60' : 'border-line'
      } bg-paper-dim`}
    >
      {thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumb} alt={name} loading="lazy" className="aspect-square w-full object-cover" />
      ) : (
        <span className="flex aspect-square w-full items-center justify-center text-2xl text-faint">🖼</span>
      )}
      {onToggle ? (
        <span
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${name}`}
          onClick={(e) => { e.stopPropagation(); onToggle(); }}
          className={`absolute top-1.5 right-1.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-2 transition ${
            selected
              ? 'border-ink bg-ink text-paper'
              : 'border-white/90 bg-black/35 text-transparent hover:bg-black/55'
          }`}
        >
          {selected ? <Check className="h-3.5 w-3.5" strokeWidth={3.5} aria-hidden="true" /> : null}
        </span>
      ) : null}
      {kind === 'video' ? (
        <span className="absolute top-1.5 left-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-white">▶</span>
      ) : null}
      {downloading?.id === cellId ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/45 px-2 text-white">
          {downloading.progress === null ? (
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
          ) : (
            <>
              <span className="text-xs font-extrabold tabular-nums">{downloading.progress}%</span>
              <span className="h-1 w-full overflow-hidden rounded-full bg-white/25" aria-hidden="true">
                <span
                  className="block h-full rounded-full bg-white transition-[width]"
                  style={{ width: `${downloading.progress}%` }}
                />
              </span>
            </>
          )}
        </span>
      ) : null}
      <span className="block truncate px-1.5 py-1 text-[10px] text-muted">{name}</span>
    </button>
  );

  const menuRow = (icon: React.ReactNode, title: string, onClick?: () => void, disabled?: boolean) =>
    disabled ? (
      <div className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 opacity-45">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
        <span className="min-w-0 flex-1 text-xs font-bold">{title}</span>
        <span className="rounded-full border border-line px-1.5 py-px text-[9px] font-bold text-faint">Soon</span>
      </div>
    ) : (
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition hover:bg-paper-dim"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-ink [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
        <span className="min-w-0 flex-1 text-xs font-bold">{title}</span>
        <span aria-hidden="true" className="text-xs text-faint">›</span>
      </button>
    );

  // Anchored dropdown through a portal, ancestors with transforms would
  // trap position:fixed. Re-read the live anchor every render (tick bumps on
  // scroll/resize) so the panel sticks to the button. Flips above when the
  // viewport runs out below, clamped to the window edges. The source list is
  // a compact menu; each source's browser gets the wide panel.
  void tick;
  const panelW = source ? 560 : 320;
  const a = getAnchor();
  const left = Math.max(8, Math.min(a?.left ?? 8, window.innerWidth - panelW - 8));
  const below = a?.bottom ? a.bottom + 8 : (a?.topEdge ?? 0) + 8;
  const flip = below + PANEL_H > window.innerHeight && (a?.bottom ?? 0) > window.innerHeight / 2;
  // Phones: the panel would be wider than the screen, so it's a bottom sheet.
  const sheet = window.innerWidth < 640;

  return createPortal(
    <>
      <div className="fixed inset-0 z-[90]" onClick={onClose} aria-hidden="true" />
      <div
        role="menu"
        aria-label="Add media"
        className={`fixed z-[100] flex flex-col overflow-hidden border border-line bg-card shadow-[0_12px_40px_-12px_rgba(0,0,0,0.35)] ${
          sheet
            ? 'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-3xl pb-[env(safe-area-inset-bottom)]'
            : `max-h-[min(480px,70vh)] rounded-2xl ${source ? 'w-[560px]' : 'w-[320px]'}`
        }`}
        style={sheet ? undefined : flip ? { left, bottom: window.innerHeight - (a?.bottom ?? 0) + 8 } : { left, top: below }}
      >
        {source ? (
          <div className="flex shrink-0 items-center justify-between border-b border-line-soft">
            <button
              type="button"
              onClick={() => { setSource(null); reset(); }}
              className="flex items-center gap-1 px-3 py-2 text-left text-xs font-bold text-accent-ink hover:bg-paper-dim"
            >
              ‹ {label}
            </button>
            {isCloud && authed ? (
              <button
                type="button"
                onClick={disconnectSource}
                className="px-3 py-2 text-xs font-bold text-muted hover:text-ink"
              >
                Disconnect
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {!source ? (
          <div>
            {onPickLocal ? menuRow(LOCAL_ICON, 'This device', () => { onClose(); onPickLocal(); }) : null}
            {SOURCES.map((s) => menuRow(BRAND_MARKS[s.icon], s.label, () => openSource(s.id)))}
            <div className="mx-1 my-1 h-px bg-line-soft" aria-hidden="true" />
            {SOON.map((s) => menuRow(BRAND_MARKS[s.icon], s.label, undefined, true))}
          </div>
        ) : (
          <div>
            {isCloud && !authed ? (
              <div className="py-6 text-center">
                <p className="text-sm font-bold">
                  {source === 'drive'
                    ? 'Connect Google Drive to browse your files.'
                    : source === 'onedrive'
                      ? 'Connect OneDrive to browse your files.'
                      : source === 'dropbox'
                        ? 'Connect Dropbox to browse your files.'
                        : source === 'canva'
                          ? 'Connect Canva to browse your designs.'
                          : 'Connect Google Photos to browse your library.'}
                </p>
                <p className="mt-1 text-xs text-muted">Read-only access · tokens stay in this browser.</p>
                <button
                  type="button"
                  onClick={() => void connect()}
                  disabled={connecting}
                  className="btn btn-primary mx-auto mt-4 !text-sm"
                >
                  {connecting ? 'Connecting…' : source === 'dropbox' ? 'Connect Dropbox' : source === 'canva' ? 'Connect Canva' : source === 'onedrive' ? 'Connect OneDrive' : 'Connect Google'}
                </button>
                {err ? <p className="mt-2 text-xs font-bold text-[#9F2F2D]">{err}</p> : null}
              </div>
            ) : (
              <>
                {source !== 'drive' && source !== 'gphotos' ? (
                <div className="flex gap-1.5">
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') search(); }}
                    placeholder={placeholder}
                    aria-label={placeholder}
                    className="field min-w-0 flex-1 !py-1.5 !text-sm"
                  />
                  <button type="button" onClick={search} disabled={busy} className="btn btn-primary !px-3 !py-1.5 !text-sm">
                    {busy ? '…' : 'Go'}
                  </button>
                </div>
                ) : null}
                {source === 'canva' ? (
                  <div className="mt-2 flex gap-1.5">
                    {(['photo', 'video'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => (source === 'canva' ? setCanvaKind(t === 'photo' ? 'image' : 'video') : setType(t))}
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                          (source === 'canva' ? canvaKind === (t === 'photo' ? 'image' : 'video') : type === t)
                            ? 'border-ink bg-ink text-paper'
                            : 'border-line text-muted hover:text-ink'
                        }`}
                      >
                        {t === 'photo' ? 'Photos' : 'Videos'}
                      </button>
                    ))}
                  </div>
                ) : null}
                {source === 'unsplash' ? (
                  <>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(['photo', 'video'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => { setType(t); setItems([]); }}
                          className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                            type === t ? 'border-ink bg-ink text-paper' : 'border-line text-muted hover:text-ink'
                          }`}
                        >
                          {t === 'photo' ? 'Photos' : 'Videos'}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11px] text-muted">Photographer credit is added to your caption automatically.</p>
                  </>
                ) : null}
                {err ? <p className="mt-1.5 text-xs font-bold text-[#9F2F2D]">{err}</p> : null}

                {source === 'drive' ? (
                  <>
                    <div className="mt-2 grid grid-cols-3 gap-1.5">
                      {driveFiles.map((f) => cellFor(f.id, f.thumb, f.name, f.kind, selCount > 0 ? () => toggleSel('drive', f.id, f) : () => void pickDrive(f), isSel('drive', f.id), () => toggleSel('drive', f.id, f)))}
                    </div>
                    {!busy && driveFiles.length === 0 ? (
                      <p className="mt-3 text-center text-xs text-faint">{query ? 'No matches in this folder.' : 'No images or videos here yet.'}</p>
                    ) : null}
                  </>
                ) : null}

                {source === 'dropbox' && dbxFolders.length > 0 && !query.trim() ? (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {dbxStack.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const next = dbxStack.slice(0, -1);
                          setDbxStack(next);
                          setQuery('');
                          void loadDropboxInto(next.length ? next[next.length - 1].path : undefined);
                        }}
                        className="rounded-full border border-line px-2.5 py-1 text-xs font-bold hover:bg-paper-dim"
                      >
                        ↑ Up
                      </button>
                    ) : null}
                    {dbxFolders.map((f) => (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() => {
                          setDbxStack([...dbxStack, { name: f.name, path: f.path }]);
                          setQuery('');
                          void loadDropboxInto(f.path);
                        }}
                        className="max-w-[160px] truncate rounded-full border border-line px-2.5 py-1 text-xs font-bold hover:bg-paper-dim"
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>
                ) : null}

                {source === 'onedrive' && folders.length > 0 && !query.trim() ? (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {odStack.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const next = odStack.slice(0, -1);
                          setOdStack(next);
                          setQuery('');
                          void loadOneDriveInto(next.length ? next[next.length - 1].id : undefined);
                        }}
                        className="rounded-full border border-line px-2.5 py-1 text-xs font-bold hover:bg-paper-dim"
                      >
                        ↑ Up
                      </button>
                    ) : null}
                    {folders.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          setOdStack([...odStack, { id: f.id, name: f.name }]);
                          setQuery('');
                          void loadOneDriveInto(f.id);
                        }}
                        className="max-w-[160px] truncate rounded-full border border-line px-2.5 py-1 text-xs font-bold hover:bg-paper-dim"
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>
                ) : null}

                {source === 'drive' || source === 'gphotos' ? null : (
                <>
                <div className="mt-2 grid grid-cols-3 gap-1.5">
                  {source === 'dropbox'
                    ? dbxFiles.map((f) => cellFor(f.path, f.thumb, f.name, f.kind === 'folder' ? 'image' : f.kind, selCount > 0 ? () => toggleSel('dropbox', f.path, f) : () => void pickDropbox(f), isSel('dropbox', f.path), () => toggleSel('dropbox', f.path, f)))
                    : source === 'onedrive'
                      ? odFiles.map((f) => cellFor(f.id, f.thumb, f.name, f.kind, selCount > 0 ? () => toggleSel('onedrive', f.id, f) : () => void pickOneDrive(f), isSel('onedrive', f.id), () => toggleSel('onedrive', f.id, f)))
                      : source === 'canva'
                        ? canvaDesigns.map((d) => cellFor(d.id, d.thumb, d.pages && d.pages > 1 ? `${d.title} · ${d.pages} pages` : d.title, canvaKind, () => void pickCanva(d)))
                        : items.map((item) => cellFor(item.id, item.thumb, item.author, item.kind, () => void pickStock(item)))}
                </div>
                </>
                )}
                {source === 'gphotos' ? (
                  <div className="py-4 text-center">
                    <p className="text-sm font-bold">Pick from Google Photos</p>
                    <p className="mx-auto mt-1 max-w-[260px] text-xs text-muted">
                      Google shows its own picker, what you choose attaches here automatically.
                    </p>
                    <button
                      type="button"
                      onClick={() => void openPhotosPicker()}
                      disabled={picking || downloading?.id === '__batch__'}
                      className="btn btn-primary mx-auto mt-3 !text-sm"
                    >
                      {downloading?.id === '__batch__'
                        ? `Attaching your photos…${downloading.progress === null ? '' : ` ${downloading.progress}%`}`
                        : picking
                          ? 'Waiting for Google…'
                          : 'Open Google Picker'}
                    </button>
                    {err ? <p className="mt-2 text-xs font-bold text-[#9F2F2D]">{err}</p> : null}
                  </div>
                ) : null}
                {!busy && source === 'dropbox' && dbxFiles.length === 0 ? (
                  <p className="mt-3 text-center text-xs text-faint">{query ? 'No matches in your Dropbox.' : 'No images or videos in this folder.'}</p>
                ) : null}
                {!busy && source === 'canva' && canvaDesigns.length === 0 ? (
                  <p className="mt-3 text-center text-xs text-faint">{query ? 'No matching designs.' : 'Your newest designs will appear here.'}</p>
                ) : null}
                {!busy && source === 'canva' && canvaDesigns.length > 0 ? (
                  <p className="mt-3 text-center text-xs text-faint">A multi-page design imports every page as its own media.</p>
                ) : null}
                {!busy && !isCloud && items.length === 0 ? (
                  <p className="mt-3 text-center text-xs text-faint">Search above to browse stock.</p>
                ) : null}
              </>
            )}
          </div>
        )}
        {source === 'dropbox' || source === 'onedrive' || source === 'drive' ? selFooter() : null}
        </div>
      </div>
    </>,
    // Portal inside the dashboard's theme scope so .theme-dark variables
    // apply; document.body would strand the panel outside dark mode.
    document.querySelector('[data-theme-root]') ?? document.body,
  );
}
