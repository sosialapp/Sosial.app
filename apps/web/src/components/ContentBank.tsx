'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ChevronDown, Download, FileText, Film, Folder, FolderPlus, ImagePlus, Loader2, Pencil, Plus, RefreshCw, Search, Sparkles, Star, Trash2, X,
} from '@/components/icons';
import { uploadMedia } from '@/lib/mediaUpload';
import { bankFileKind, formatBytes, readTextFile, shrinkImage } from '@/lib/contentBankMedia';
import {
  BANK_BODY_MAX, BANK_NAME_MAX, BANK_TITLE_MAX, FOLDER_DEPTH_MAX,
  addMediaItem, createBank, createFolder, deleteBank, deleteBankItem, deleteFolder, folderAndBelow, folderPath,
  importCandidates, importPosts, learnNow, listFolders, listItems, moveItem, recentMedia, renameBank, renameFolder, saveItem,
  setAutolearn, setPinned, signPaths,
  type Bank, type BankFolder, type BankItem, type ImportCandidate, type LibraryMedia,
} from '@/lib/contentBank';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';

/** Caption templates from the Templates tab (kept for the CreateHub prop; not shown here). */
export interface BankTemplateSource {
  id: string;
  name: string;
  title: string;
  body: string;
}

type Saving = 'post' | 'text' | 'media' | null;
type Group = 'post' | 'text' | 'media';

/** Every item kind shown as one of three simple types. */
function groupOf(it: BankItem): Group {
  if (it.kind === 'media') return 'media';
  if (it.kind === 'post' || it.kind === 'template') return 'post';
  return 'text';
}

/**
 * Content bank: things the AI should know when it writes, saved three ways —
 * a post you like, a piece of text, or media. Folders (chips) and banks (a
 * dropdown) keep it organised. The server and agent side (search, Markdown,
 * MCP) is unchanged; the database enforces the per-plan caps (public.plan_limits).
 */
export default function ContentBank({
  workspaceId,
  initialBanks,
  initialBankId,
  initialFolders,
  initialItems,
  initialItemCount,
  itemLimit,
  bankLimit,
  learnWeekly,
}: {
  workspaceId: string;
  initialBanks: Bank[];
  initialBankId: string | null;
  initialFolders: BankFolder[];
  initialItems: BankItem[];
  initialItemCount: number;
  itemLimit: number | null;
  bankLimit: number | null;
  learnWeekly: number;
  templates?: BankTemplateSource[];
}) {
  const t = useMessages();
  const [banks, setBanks] = useState<Bank[]>(initialBanks);
  const [bankId, setBankId] = useState<string | null>(initialBankId);
  const [folders, setFolders] = useState<BankFolder[]>(initialFolders);
  const [items, setItems] = useState<BankItem[]>(initialItems);
  const [total, setTotal] = useState(initialItemCount);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const bank = banks.find((b) => b.id === bankId) ?? null;
  const full = itemLimit != null && total >= itemLimit;
  const sb = async () => (await import('@/lib/supabase/client')).createClient();

  async function act(fn: () => Promise<void>) {
    setErr(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('bankErr'));
    } finally {
      setBusy(false);
    }
  }
  const added = (list: BankItem[]) => {
    setItems((l) => [...list, ...l]);
    setTotal((x) => x + list.length);
  };

  /* ------------------------------------------------------------ banks */
  const [bankMenu, setBankMenu] = useState(false);
  const [bankName, setBankName] = useState<{ mode: 'new' | 'rename'; value: string } | null>(null);
  const openBank = (id: string) =>
    act(async () => {
      const c = await sb();
      const [f, i] = await Promise.all([listFolders(c, workspaceId, id), listItems(c, workspaceId, id)]);
      setBankId(id);
      setFolders(f);
      setItems(i);
      setFolderId(null);
      setQuery('');
      setBankMenu(false);
    });
  const saveBankName = () =>
    act(async () => {
      if (!bankName || !bankName.value.trim()) throw new Error(t('bankNeedName'));
      if (bankName.mode === 'new') {
        const b = await createBank(await sb(), workspaceId, bankName.value, bankLimit);
        setBanks((l) => [...l, b]);
        setBankId(b.id);
        setFolders([]);
        setItems([]);
        setFolderId(null);
      } else if (bank) {
        await renameBank(await sb(), workspaceId, bank.id, bankName.value);
        setBanks((l) => l.map((b) => (b.id === bank.id ? { ...b, name: bankName.value.trim() } : b)));
      }
      setBankName(null);
    });
  const removeBank = () => {
    if (!bank || bank.is_default) return;
    const n = items.filter((i) => i.kind !== 'brand').length;
    if (!window.confirm(fill(t('bankConfirmDeleteBank'), { name: bank.name, n }))) return;
    void act(async () => {
      await deleteBank(await sb(), workspaceId, bank.id);
      setTotal((x) => Math.max(0, x - n));
      const rest = banks.filter((b) => b.id !== bank.id);
      const next = rest.find((b) => b.is_default) ?? rest[0];
      // Switch to the next bank in the same render, so the deleted one never
      // leaves the page without a bank while its contents load.
      setBanks(rest);
      if (!next) return;
      setBankId(next.id);
      setFolders([]);
      setItems([]);
      setFolderId(null);
      setQuery('');
      const c = await sb();
      const [f, i] = await Promise.all([listFolders(c, workspaceId, next.id), listItems(c, workspaceId, next.id)]);
      setFolders(f);
      setItems(i);
    });
  };

  /* -------------------------------------------------------- auto-learn */
  // Weekly the job learns from the workspace's best posts; the newest five
  // stay pinned so they are always in the prompt. The Style card is the
  // distilled version of the same five.
  const [learning, setLearning] = useState(false);
  const learnCap = Math.min(learnWeekly, bank?.autolearn_cap ?? learnWeekly);
  const toggleLearn = () =>
    act(async () => {
      if (!bank) return;
      const next = !bank.autolearn;
      await setAutolearn(await sb(), workspaceId, bank.id, { autolearn: next });
      setBanks((l) => l.map((b) => (b.id === bank.id ? { ...b, autolearn: next } : b)));
    });
  const saveLearnCap = (n: number) =>
    act(async () => {
      if (!bank) return;
      await setAutolearn(await sb(), workspaceId, bank.id, { autolearn_cap: n });
      setBanks((l) => l.map((b) => (b.id === bank.id ? { ...b, autolearn_cap: n } : b)));
    });
  const runLearn = () =>
    act(async () => {
      if (!bank) return;
      setLearning(true);
      try {
        const c = await sb();
        const r = await learnNow(c, workspaceId, bank.id);
        const [f, i] = await Promise.all([listFolders(c, workspaceId, bank.id), listItems(c, workspaceId, bank.id)]);
        setFolders(f);
        setItems(i);
        setBanks((l) => l.map((b) => (b.id === bank.id
          ? { ...b, autolearn_last_run_at: new Date().toISOString(), autolearn_folder_id: r.folder_id, autolearn_card_id: r.card?.id ?? b.autolearn_card_id }
          : b)));
        setNotice(r.added ? fill(t('bankLearnAdded'), { n: r.added }) : (r.note ?? t('bankLearnNothing')));
      } finally {
        setLearning(false);
      }
    });

  /* ---------------------------------------------------------- folders */
  const children = (parent: string | null) => folders.filter((f) => f.parent_id === parent);
  const path = folderPath(folders, folderId);
  const current = folders.find((f) => f.id === folderId) ?? null;
  const [folderName, setFolderName] = useState<{ mode: 'new' | 'rename'; value: string } | null>(null);
  const saveFolderName = () =>
    act(async () => {
      if (!bankId || !folderName || !folderName.value.trim()) throw new Error(t('bankNeedName'));
      if (folderName.mode === 'new') {
        const f = await createFolder(await sb(), workspaceId, bankId, folderId, folderName.value);
        setFolders((l) => [...l, f].sort((a, b) => a.name.localeCompare(b.name)));
      } else if (current) {
        await renameFolder(await sb(), workspaceId, current.id, folderName.value);
        setFolders((l) => l.map((f) => (f.id === current.id ? { ...f, name: folderName.value.trim() } : f)));
      }
      setFolderName(null);
    });
  const removeFolder = () => {
    if (!current) return;
    const below = folderAndBelow(folders, current.id);
    const n = items.filter((i) => i.folder_id && below.has(i.folder_id)).length;
    if (!window.confirm(fill(t('bankConfirmDeleteFolder'), { name: current.name, n }))) return;
    void act(async () => {
      await deleteFolder(await sb(), workspaceId, current.id);
      setFolders((l) => l.filter((x) => !below.has(x.id)));
      setItems((l) => l.map((i) => (i.folder_id && below.has(i.folder_id) ? { ...i, folder_id: null } : i)));
      setFolderId(current.parent_id);
    });
  };

  /* ------------------------------------------------------------- save */
  const [saving, setSaving] = useState<Saving>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [always, setAlways] = useState(false);
  const closeSave = () => {
    setSaving(null);
    setTitle('');
    setBody('');
    setAlways(false);
    setCandidates(null);
    setLibrary(null);
  };

  const saveText = () =>
    act(async () => {
      if (!bankId) return;
      if (!body.trim()) throw new Error(t('bankNeedText'));
      added([await saveItem(await sb(), workspaceId, itemLimit, {
        bank_id: bankId, folder_id: folderId, kind: 'note', title, body, use_for: 'facts', pinned: always,
      })]);
      closeSave();
    });
  const savePost = () =>
    act(async () => {
      if (!bankId) return;
      if (!body.trim()) throw new Error(t('bankNeedPost'));
      const firstLine = body.trim().split('\n')[0].slice(0, 80);
      added([await saveItem(await sb(), workspaceId, itemLimit, {
        bank_id: bankId, folder_id: folderId, kind: 'post', title: firstLine, body, use_for: 'style',
      })]);
      closeSave();
    });

  // Pick from published posts.
  const [candidates, setCandidates] = useState<ImportCandidate[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const findPosts = () =>
    act(async () => {
      const list = await importCandidates(await sb(), workspaceId);
      setCandidates(list);
      setPicked([]);
    });
  const importPicked = () =>
    act(async () => {
      if (!bankId) return;
      if (!picked.length) throw new Error(t('bankPickPosts'));
      added(await importPosts(await sb(), workspaceId, picked, { bank_id: bankId, folder_id: folderId }));
      closeSave();
    });

  // Media: upload (images shrunk first) or pick from the library; the AI describes each one.
  const fileRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [library, setLibrary] = useState<LibraryMedia[] | null>(null);
  const [libPicked, setLibPicked] = useState<string[]>([]);
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const signMissing = async (paths: (string | null | undefined)[]) => {
    const need = paths.filter((p): p is string => !!p && !thumbs.has(p));
    if (!need.length) return;
    const got = await signPaths(await sb(), need).catch(() => new Map<string, string>());
    if (got.size) setThumbs((m) => new Map([...m, ...got]));
  };
  useEffect(() => {
    void signMissing(items.map((i) => i.media?.thumb_path));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  const addMediaIds = async (list: { id: string; media: LibraryMedia | null }[]) => {
    if (!bankId) return;
    const c = await sb();
    const notes: string[] = [];
    for (let i = 0; i < list.length; i++) {
      setProgress(fill(t('bankDescribingN'), { i: i + 1, n: list.length }));
      const res = await addMediaItem(c, workspaceId, { media_id: list[i].id, notes: body, bank_id: bankId, folder_id: folderId });
      added([{ ...res.item, media: list[i].media ?? res.item.media ?? null }]);
      if (res.note) notes.push(res.note);
    }
    if (notes.length) setNotice([...new Set(notes)].join(' '));
  };
  const onFiles = (files: FileList | null) => {
    const list = files ? Array.from(files) : [];
    if (fileRef.current) fileRef.current.value = '';
    if (!list.length || !bankId) return;
    void act(async () => {
      setNotice(null);
      const c = await sb();
      const uploaded: { id: string; media: LibraryMedia | null }[] = [];
      let savedBytes = 0;
      const skipped: string[] = [];
      try {
        for (let i = 0; i < list.length; i++) {
          let file = list[i];
          const kind = bankFileKind(file);
          if (kind === 'unsupported') {
            skipped.push(file.name);
            continue;
          }
          if (kind === 'text') {
            added([await saveItem(c, workspaceId, itemLimit, {
              bank_id: bankId, folder_id: folderId, title: file.name, body: await readTextFile(file, BANK_BODY_MAX), use_for: 'facts',
            })]);
            continue;
          }
          if (kind === 'image') {
            const s = await shrinkImage(file);
            file = s.file;
            savedBytes += s.saved;
          }
          const up = await uploadMedia(c, workspaceId, file, kind, (f) =>
            setProgress(fill(t('bankUploadingPct'), { i: i + 1, n: list.length, pct: Math.round(f * 100) })),
          );
          uploaded.push({
            id: up.mediaId,
            media: {
              id: up.mediaId, kind, thumb_path: up.thumbPath, storage_path: up.storagePath, storage_backend: 'r2',
              original_filename: file.name, byte_size: file.size, created_at: new Date().toISOString(),
            },
          });
        }
        await addMediaIds(uploaded);
        const parts: string[] = [];
        if (savedBytes > 0) parts.push(fill(t('bankSavedBytes'), { size: formatBytes(savedBytes) }));
        if (skipped.length) parts.push(fill(t('bankSkippedFiles'), { names: skipped.join(', ') }));
        if (parts.length) setNotice((n) => [n, ...parts].filter(Boolean).join(' '));
        closeSave();
      } finally {
        setProgress(null);
      }
    });
  };
  const openLibrary = () =>
    act(async () => {
      const list = await recentMedia(await sb(), workspaceId);
      setLibrary(list);
      setLibPicked([]);
      void signMissing(list.map((m) => m.thumb_path));
    });
  const inBankMedia = new Set(items.map((i) => i.media_id).filter(Boolean));
  const addFromLibrary = () =>
    act(async () => {
      if (!libPicked.length) throw new Error(t('bankPickMedia'));
      try {
        await addMediaIds(libPicked.map((id) => ({ id, media: library?.find((m) => m.id === id) ?? null })));
        closeSave();
      } finally {
        setProgress(null);
      }
    });

  /* ------------------------------------------------------------- list */
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () => items.filter((i) => (q ? `${i.title}\n${i.body}`.toLowerCase().includes(q) : i.folder_id === folderId)),
    [items, folderId, q],
  );
  const [editing, setEditing] = useState<{ id: string; title: string; body: string; folder_id: string | null } | null>(null);
  const saveEdit = (it: BankItem) =>
    act(async () => {
      if (!editing) return;
      const c = await sb();
      const saved = await saveItem(c, workspaceId, itemLimit, { id: it.id, bank_id: it.bank_id, title: editing.title, body: editing.body, use_for: it.use_for });
      if (editing.folder_id !== it.folder_id) await moveItem(c, workspaceId, it.id, editing.folder_id);
      setItems((l) => l.map((x) => (x.id === it.id ? { ...saved, media: x.media, folder_id: editing.folder_id } : x)));
      setEditing(null);
    });
  const togglePin = (it: BankItem) =>
    act(async () => {
      await setPinned(await sb(), workspaceId, it.id, !it.pinned);
      setItems((l) => l.map((x) => (x.id === it.id ? { ...x, pinned: !it.pinned } : x)));
    });
  const remove = (it: BankItem) => {
    if (!window.confirm(fill(t('bankConfirmDelete'), { title: it.title || t('bankUntitled') }))) return;
    void act(async () => {
      await deleteBankItem(await sb(), workspaceId, it.id);
      setItems((l) => l.filter((x) => x.id !== it.id));
      if (it.kind !== 'brand') setTotal((x) => Math.max(0, x - 1));
    });
  };
  const folderOptions = useMemo(() => {
    const out: { id: string | null; label: string }[] = [{ id: null, label: bank?.name ?? t('bankTopLevel') }];
    const walk = (parent: string | null, depth: number) => {
      for (const f of folders.filter((x) => x.parent_id === parent).sort((a, b) => a.name.localeCompare(b.name))) {
        out.push({ id: f.id, label: `${'  '.repeat(depth + 1)}${f.name}` });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [folders, bank, t]);

  const SAVE_BUTTONS: { key: Exclude<Saving, null>; label: string; hint: string; icon: ReactNode }[] = [
    { key: 'post', label: t('bankSavePost'), hint: t('bankSavePostHint'), icon: <Star className="h-5 w-5" aria-hidden="true" /> },
    { key: 'text', label: t('bankSaveText'), hint: t('bankSaveTextHint'), icon: <FileText className="h-5 w-5" aria-hidden="true" /> },
    { key: 'media', label: t('bankSaveMedia'), hint: t('bankSaveMediaHint'), icon: <ImagePlus className="h-5 w-5" aria-hidden="true" /> },
  ];

  if (!bank) return <p className="mt-4 text-sm text-muted">{t('bankLoadFailed')}</p>;

  return (
    <div className="mt-4 w-full space-y-4 pb-16">
      <p className="text-sm text-muted">{t('bankIntro')}</p>
      {/* One toolbar: bank + count on the left, search + export on the right */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <button
            type="button"
            onClick={() => setBankMenu((v) => !v)}
            aria-expanded={bankMenu}
            className="flex h-9 items-center gap-1.5 rounded-full bg-card px-4 text-sm font-semibold text-ink transition hover:bg-surface"
          >
            {bank.name}
            <ChevronDown className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
          </button>
          {bankMenu ? (
            <div className="absolute left-0 top-full z-20 mt-1 w-60 rounded-xl bg-card p-1 shadow-[0_18px_50px_-16px_rgba(0,0,0,0.5)]">
              {banks.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => (b.id === bankId ? setBankMenu(false) : void openBank(b.id))}
                  className={`flex w-full items-center rounded-lg px-3 py-2 text-left text-sm hover:bg-surface ${b.id === bankId ? 'font-bold text-ink' : 'text-soft'}`}
                >
                  {b.name}
                </button>
              ))}
              <div className="my-1 border-t border-line-soft" />
              <button type="button" onClick={() => { setBankMenu(false); setBankName({ mode: 'new', value: '' }); }} disabled={bankLimit != null && banks.length >= bankLimit} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-soft hover:bg-surface disabled:opacity-50">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t('bankNewBank')}
              </button>
              {bankLimit != null && banks.length >= bankLimit ? (
                <p className="px-3 pb-1 text-xs text-faint">
                  {fill(t('bankBanksFull'), { max: bankLimit })} <Link href="/billing" className="underline">{t('bankUpgrade')}</Link>
                </p>
              ) : null}
              <button type="button" onClick={() => { setBankMenu(false); setBankName({ mode: 'rename', value: bank.name }); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-soft hover:bg-surface">
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t('bankRenameBank')}
              </button>
              {bank.is_default ? null : (
                <button type="button" onClick={() => { setBankMenu(false); removeBank(); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-soft hover:bg-surface">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t('bankDeleteBank')}
                </button>
              )}
            </div>
          ) : null}
        </div>
        <span className="px-1 text-xs text-faint tabular-nums">
          {itemLimit == null ? fill(t('bankCountUnlimited'), { n: total }) : fill(t('bankCount'), { n: total, max: itemLimit })}
        </span>
        <div className="ml-auto flex w-full items-center gap-2 sm:w-auto">
          <label className="relative block min-w-0 flex-1 sm:w-64 sm:flex-none" htmlFor="bank-search">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
            <input
              id="bank-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('bankSearchPh')}
              className="h-9 w-full rounded-full bg-card pl-8 pr-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          </label>
          <a
            href={`/api/bank/export?bank_id=${bank.id}${folderId ? `&folder_id=${folderId}` : ''}`}
            download
            title={t('bankExportHint')}
            aria-label={t('bankExport')}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-card px-4 text-sm font-semibold text-soft transition hover:bg-surface hover:text-ink"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">{t('bankExport')}</span>
          </a>
        </div>
      </div>
      {bankName ? (
        <NameRow
          value={bankName.value}
          placeholder={t('bankNewBankPh')}
          onChange={(v) => setBankName({ ...bankName, value: v.slice(0, BANK_NAME_MAX) })}
          onSave={() => void saveBankName()}
          onCancel={() => setBankName(null)}
          saveLabel={bankName.mode === 'new' ? t('bankCreate') : t('bankSave')}
          cancelLabel={t('bankCancel')}
          busy={busy}
        />
      ) : null}

      {err ? (
        <p role="alert" className="rounded-xl border border-[#E8B4B1] bg-[#FDF1F0] px-3 py-2 text-sm font-semibold text-[#9F2F2D] dark:border-[#6B2C2A] dark:bg-[#2A1514] dark:text-[#F2A8A8]">{err}</p>
      ) : null}
      {notice ? (
        <p role="status" className="flex items-start gap-2 rounded-xl bg-surface px-3 py-2 text-sm text-soft">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label={t('bankDismiss')} className="text-faint hover:text-ink"><X className="h-4 w-4" aria-hidden="true" /></button>
        </p>
      ) : null}

      {/* Weekly auto-learn (p213): best posts become style examples. */}
      <div className="card flex flex-col gap-3 p-4 lg:flex-row lg:items-center" data-tour="bank-learn">
        <span className="hidden h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink sm:grid">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
            {t('bankLearnTitle')}
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${bank.autolearn ? 'bg-accent-soft text-accent-ink' : 'bg-surface text-faint'}`}>
              {bank.autolearn ? t('bankLearnOn') : t('bankLearnOff')}
            </span>
          </p>
          <p className="mt-0.5 text-xs text-muted">{fill(t('bankLearnHint'), { n: learnCap })}</p>
          <p className="mt-0.5 text-xs text-faint">
            {bank.autolearn_last_run_at
              ? fill(t('bankLearnLast'), { when: new Date(bank.autolearn_last_run_at).toLocaleDateString() })
              : t('bankLearnNever')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-soft">
            <span className="sr-only">{t('bankLearnCap')}</span>
            <select
              value={learnCap}
              onChange={(e) => void saveLearnCap(Number(e.target.value))}
              disabled={busy}
              className="field h-8 w-14 px-2 text-xs"
            >
              {Array.from({ length: learnWeekly }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
            {t('bankLearnPerWeek')}
          </label>
          <button
            type="button"
            role="switch"
            aria-checked={!!bank.autolearn}
            onClick={() => void toggleLearn()}
            disabled={busy}
            className={`inline-flex h-8 items-center rounded-full border px-3 text-xs font-semibold transition ${
              bank.autolearn
                ? 'border-accent/40 bg-accent-soft text-accent-ink'
                : 'border-line bg-surface text-soft hover:text-ink'
            }`}
          >
            {bank.autolearn ? t('bankLearnStop') : t('bankLearnStart')}
          </button>
          <button
            type="button"
            onClick={() => void runLearn()}
            disabled={busy || learning}
            className="btn btn-ghost btn-sm inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${learning ? 'animate-spin' : ''}`} aria-hidden="true" />
            {learning ? t('bankLearnRunning') : t('bankLearnRun')}
          </button>
        </div>
      </div>

      {/* Three ways to save */}
      {full ? (
        <p className="rounded-2xl bg-card px-4 py-3 text-sm text-muted">
          {fill(t('bankFull'), { max: itemLimit ?? 0 })} <Link href="/billing" className="font-semibold text-ink underline underline-offset-2">{t('bankUpgrade')}</Link>
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-tour="bank-save">
          {SAVE_BUTTONS.map((b) => (
            <button
              key={b.key}
              type="button"
              onClick={() => (saving === b.key ? closeSave() : (closeSave(), setSaving(b.key)))}
              aria-pressed={saving === b.key}
              className={`flex min-w-0 items-center gap-3 rounded-2xl bg-card px-4 py-3.5 text-left transition hover:bg-surface ${saving === b.key ? 'ring-2 ring-accent' : ''}`}
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink">{b.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-ink">{b.label}</span>
                <span className="block truncate text-xs text-muted">{b.hint}</span>
              </span>
              <Plus className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      {saving === 'text' ? (
        <div className="card space-y-3 p-4">
          <input id="bank-text-title" value={title} onChange={(e) => setTitle(e.target.value.slice(0, BANK_TITLE_MAX))} placeholder={t('bankTitlePh')} className="field w-full text-sm" />
          <textarea id="bank-text-body" autoFocus value={body} onChange={(e) => setBody(e.target.value.slice(0, BANK_BODY_MAX))} rows={5} placeholder={t('bankTextPh')} className="field w-full text-sm" />
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-soft">
              <input id="bank-text-always" type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
              {t('bankAlwaysUse')}
            </label>
            <span className="ml-auto flex gap-2">
              <button type="button" onClick={closeSave} className="btn btn-ghost btn-sm">{t('bankCancel')}</button>
              <button type="button" onClick={() => void saveText()} disabled={busy} className="btn btn-bolt btn-sm">{t('bankSave')}</button>
            </span>
          </div>
        </div>
      ) : saving === 'post' ? (
        <div className="card space-y-3 p-4">
          <textarea id="bank-post-body" autoFocus value={body} onChange={(e) => setBody(e.target.value.slice(0, BANK_BODY_MAX))} rows={5} placeholder={t('bankPostPh')} className="field w-full text-sm" />
          <div className="flex flex-wrap items-center gap-2">
            {candidates === null ? (
              <button type="button" onClick={() => void findPosts()} disabled={busy} className="text-sm font-semibold text-soft underline-offset-2 hover:text-ink hover:underline">
                {t('bankPickPublished')}
              </button>
            ) : null}
            <span className="ml-auto flex gap-2">
              <button type="button" onClick={closeSave} className="btn btn-ghost btn-sm">{t('bankCancel')}</button>
              <button type="button" onClick={() => void savePost()} disabled={busy || !body.trim()} className="btn btn-bolt btn-sm">{t('bankSave')}</button>
            </span>
          </div>
          {candidates ? (
            candidates.length === 0 ? (
              <p className="text-sm text-soft">{t('bankNoPosts')}</p>
            ) : (
              <div className="space-y-2">
                <ul className="max-h-80 divide-y divide-line-soft overflow-y-auto rounded-xl bg-surface">
                  {candidates.map((p) => {
                    const on = picked.includes(p.post_target_id);
                    return (
                      <li key={p.post_target_id}>
                        <label className="flex cursor-pointer gap-3 px-3 py-2.5 text-sm">
                          <input type="checkbox" checked={on} onChange={() => setPicked((l) => (on ? l.filter((x) => x !== p.post_target_id) : [...l, p.post_target_id]))} className="mt-1" />
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 text-ink">{p.caption}</span>
                            <span className="mt-0.5 block text-xs text-faint tabular-nums">{fill(t('bankEngagement'), { likes: p.likes, comments: p.comments, shares: p.shares })}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" onClick={() => void importPicked()} disabled={busy || !picked.length} className="btn btn-bolt btn-sm">
                  {fill(t('bankSaveN'), { n: picked.length })}
                </button>
              </div>
            )
          ) : null}
        </div>
      ) : saving === 'media' ? (
        <div className="card space-y-3 p-4">
          <input ref={fileRef} id="bank-media-files" type="file" multiple accept="image/*,video/*,.txt,.md,.markdown,.csv,.json" className="sr-only" onChange={(e) => onFiles(e.target.files)} />
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (!busy) onFiles(e.dataTransfer.files); }}
            className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line px-4 py-8 text-center"
          >
            <p className="text-sm font-semibold text-ink">{t('bankDropFiles')}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="btn btn-bolt btn-sm">{t('bankUpload')}</button>
              <button type="button" onClick={() => void openLibrary()} disabled={busy} className="btn btn-ghost btn-sm">{t('bankFromMedia')}</button>
            </div>
            <p className="text-xs text-faint">{t('bankMediaNote')}</p>
          </div>
          {progress ? (
            <p className="flex items-center gap-2 text-sm font-semibold text-soft" aria-live="polite">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{progress}
            </p>
          ) : null}
          {library ? (
            library.length === 0 ? (
              <p className="text-sm text-soft">{t('bankNoMedia')}</p>
            ) : (
              <>
                <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6">
                  {library.map((m) => {
                    const on = libPicked.includes(m.id);
                    const already = inBankMedia.has(m.id);
                    const src = m.thumb_path ? thumbs.get(m.thumb_path) : undefined;
                    return (
                      <li key={m.id}>
                        <button
                          type="button"
                          disabled={already}
                          aria-pressed={on}
                          title={already ? t('bankAlreadyIn') : (m.original_filename ?? '')}
                          onClick={() => setLibPicked((l) => (on ? l.filter((x) => x !== m.id) : [...l, m.id]))}
                          className={`relative block aspect-square w-full max-w-full overflow-hidden rounded-lg border-2 bg-surface transition disabled:opacity-40 ${on ? 'border-accent' : 'border-transparent hover:border-line'}`}
                        >
                          {src ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={src} alt={m.original_filename ?? ''} className="h-full w-full object-cover" />
                          ) : (
                            <span className="grid h-full w-full place-items-center text-faint">
                              {m.kind === 'video' ? <Film className="h-5 w-5" aria-hidden="true" /> : <ImagePlus className="h-5 w-5" aria-hidden="true" />}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" onClick={() => void addFromLibrary()} disabled={busy || !libPicked.length} className="btn btn-bolt btn-sm">
                  {fill(t('bankSaveN'), { n: libPicked.length })}
                </button>
              </>
            )
          ) : null}
          <div className="flex justify-end">
            <button type="button" onClick={closeSave} className="btn btn-ghost btn-sm">{t('bankCancel')}</button>
          </div>
        </div>
      ) : null}

      {/* Folders as chips */}
      <div className="flex flex-wrap items-center gap-1.5" data-tour="bank-folders">
        {folderId ? (
          <>
            <button type="button" onClick={() => setFolderId(null)} className="text-sm font-semibold text-soft hover:text-ink">{bank.name}</button>
            {path.map((name, i) => (
              <span key={i} className="text-sm text-faint">/ <span className={i === path.length - 1 ? 'font-bold text-ink' : ''}>{name}</span></span>
            ))}
            <button type="button" onClick={() => current && setFolderName({ mode: 'rename', value: current.name })} aria-label={t('bankRenameFolder')} title={t('bankRenameFolder')} className="ml-1 grid h-7 w-7 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink">
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button type="button" onClick={removeFolder} aria-label={t('bankDeleteFolder')} title={t('bankDeleteFolder')} className="grid h-7 w-7 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink">
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span className="basis-full" />
          </>
        ) : null}
        {children(folderId).map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => { setFolderId(f.id); setQuery(''); }}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-card px-4 text-sm font-semibold text-soft transition hover:bg-surface hover:text-ink"
          >
            <Folder className="h-3.5 w-3.5" aria-hidden="true" />{f.name}
            {f.id === bank.autolearn_folder_id ? (
              <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-accent-ink">
                {t('bankLearnBadge')}
              </span>
            ) : null}
          </button>
        ))}
        {path.length < FOLDER_DEPTH_MAX ? (
          <button
            type="button"
            onClick={() => setFolderName({ mode: 'new', value: '' })}
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-faint transition hover:bg-card hover:text-ink"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />{t('bankNewFolder')}
          </button>
        ) : null}
      </div>
      {folderName ? (
        <NameRow
          value={folderName.value}
          placeholder={t('bankFolderPh')}
          onChange={(v) => setFolderName({ ...folderName, value: v.slice(0, BANK_NAME_MAX) })}
          onSave={() => void saveFolderName()}
          onCancel={() => setFolderName(null)}
          saveLabel={folderName.mode === 'new' ? t('bankCreate') : t('bankSave')}
          cancelLabel={t('bankCancel')}
          busy={busy}
        />
      ) : null}

      {/* What's saved here */}
      {shown.length === 0 ? (
        <div className="rounded-2xl bg-card px-4 py-14 text-center">
          <p className="text-sm font-semibold text-ink">{q ? t('bankNoResults') : t('bankEmpty')}</p>
          {q ? null : <p className="mx-auto mt-1 max-w-sm text-xs text-muted">{t('bankEmptyHelp')}</p>}
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((it) => {
            const g = groupOf(it);
            const thumb = it.media?.thumb_path ? thumbs.get(it.media.thumb_path) : undefined;
            const isEditing = editing?.id === it.id;
            return (
              <li key={it.id} id={`item-${it.id}`} className="min-w-0 scroll-mt-24 rounded-2xl bg-card p-3 target:ring-2 target:ring-accent">
                {isEditing && editing ? (
                  <div className="space-y-2">
                    <input value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value.slice(0, BANK_TITLE_MAX) })} className="field w-full text-sm" aria-label={t('bankTitlePh')} />
                    <textarea value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value.slice(0, BANK_BODY_MAX) })} rows={5} className="field w-full text-sm" aria-label={t('bankTextPh')} />
                    <label className="block text-xs font-semibold text-faint" htmlFor={`bank-move-${it.id}`}>
                      {t('bankFolder')}
                      <select id={`bank-move-${it.id}`} value={editing.folder_id ?? ''} onChange={(e) => setEditing({ ...editing, folder_id: e.target.value || null })} className="field mt-1 !py-1.5 !text-sm">
                        {folderOptions.map((o) => <option key={o.id ?? 'top'} value={o.id ?? ''}>{o.label}</option>)}
                      </select>
                    </label>
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setEditing(null)} className="btn btn-ghost btn-sm">{t('bankCancel')}</button>
                      <button type="button" onClick={() => void saveEdit(it)} disabled={busy} className="btn btn-bolt btn-sm">{t('bankSave')}</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-3">
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={thumb} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface text-soft">
                        {g === 'media' ? (it.media?.kind === 'video' ? <Film className="h-4 w-4" aria-hidden="true" /> : <ImagePlus className="h-4 w-4" aria-hidden="true" />)
                          : g === 'post' ? <Star className="h-4 w-4" aria-hidden="true" /> : <FileText className="h-4 w-4" aria-hidden="true" />}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-ink">{it.kind === 'brand' ? t('bankBrandProfile') : it.title || t('bankUntitled')}</p>
                      <p className="mt-0.5 line-clamp-2 text-sm text-muted">{it.body}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-faint">
                        <span>{t(g === 'post' ? 'bankTypePost' : g === 'media' ? 'bankTypeMedia' : 'bankTypeText')}</span>
                        {it.pinned || it.kind === 'brand' ? <span className="rounded-full bg-accent-soft px-1.5 font-semibold text-accent-ink">{t('bankPinned')}</span> : null}
                        {q && it.folder_id ? <span>· {folderPath(folders, it.folder_id).join(' / ')}</span> : null}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-center gap-0.5">
                      {it.kind === 'brand' ? null : (
                        <button type="button" onClick={() => void togglePin(it)} aria-pressed={it.pinned} aria-label={it.pinned ? t('bankUnpin') : t('bankPin')} title={it.pinned ? t('bankUnpin') : t('bankPin')} className={`grid h-7 w-7 place-items-center rounded-full hover:bg-surface ${it.pinned ? 'text-accent-ink' : 'text-faint hover:text-ink'}`}>
                          <Star className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                      <button type="button" onClick={() => setEditing({ id: it.id, title: it.title, body: it.body, folder_id: it.folder_id })} aria-label={t('bankEdit')} title={t('bankEdit')} className="grid h-7 w-7 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink">
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button type="button" onClick={() => remove(it)} aria-label={t('bankDelete')} title={t('bankDelete')} className="grid h-7 w-7 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink">
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Inline "name it" row for new or renamed banks and folders. */
function NameRow(p: {
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
  saveLabel: string;
  cancelLabel: string;
  busy: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <input
        id="bank-name-input"
        autoFocus
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') p.onSave(); if (e.key === 'Escape') p.onCancel(); }}
        placeholder={p.placeholder}
        className="field min-w-0 flex-1 text-sm"
      />
      <button type="button" onClick={p.onSave} disabled={p.busy} className="btn btn-bolt btn-sm">{p.saveLabel}</button>
      <button type="button" onClick={p.onCancel} className="btn btn-ghost btn-sm">{p.cancelLabel}</button>
    </div>
  );
}
