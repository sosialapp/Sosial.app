'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from '@/components/icons';
import { prefetchSignedUrls, useSignedUrl } from '@/lib/useSignedUrl';
import { useSwitchTransition } from './SwitchTransition';
import type { WorkspaceOption } from './WorkspaceSwitcher';

/**
 * Team-page picker: "{name} · {Plan} · N members ⌄". Switching and creating both
 * live behind the chevron menu so the page itself never advertises
 * team-creation. Creating sticks the sosial_ws cookie server-side for the
 * new workspace and refreshes the whole tree.
 */
function TeamDot({ path, name, size }: { path?: string | null; name: string; size: number }) {
  // Signing happens here (not only when the menu opens) so the current team's
  // picture is present on first paint. A missing file still yields a URL, so a
  // dead picture 500s at fetch time; fall back to the initial letter.
  const url = useSignedUrl(path, 'avatars', 3600);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  if (url && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return (
      <img
        src={url}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        onError={() => setFailed(true)}
        className="shrink-0 rounded-full border border-line object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
      className="flex shrink-0 items-center justify-center rounded-full bg-ink font-display font-extrabold text-paper"
    >
      {(name || 'T')[0].toUpperCase()}
    </span>
  );
}
export default function TeamPicker({
  current,
  workspaces,
}: {
  current: WorkspaceOption;
  workspaces: WorkspaceOption[];
}) {
  const { refresh, cancel } = useSwitchTransition();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // The server props are authoritative once the new team lands; clear the
  // optimistic name and re-arm the picker (busy would otherwise stay true).
  useEffect(() => {
    setBusy(false);
  }, [current.id]);

  // Pre-sign every team's picture (one batched request) so the menu shows the
  // faces immediately on open.
  useEffect(() => {
    prefetchSignedUrls(workspaces.map((w) => w.avatar_url));
  }, [workspaces]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) {
        setOpen(false);
        setCreating(false);
        setErr(null);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open ]);

  const pick = async (id: string) => {
    if (id === current.id || busy) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setOpen(false);
    try {
      const res = await fetch('/api/workspace/switch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace_id: id }),
      });
      if (!res.ok) throw new Error('switch failed');
      refresh();
    } catch {
      cancel();
      setBusy(false);
    }
  };

  const create = async () => {    if (busy || !name.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/workspace/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setErr(data.error ?? 'Could not create the team.');
        return;
      }
      setOpen(false);
      setCreating(false);
      setName('');
      refresh();
    } catch {
      setErr('Network error, try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={box} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch team"
        title="Switch team"
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
      >
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open ? (
        <ul
          role="listbox"
          className="absolute top-full left-0 z-50 mt-2 w-60 overflow-hidden rounded-2xl border border-line bg-card shadow-[0_16px_50px_rgba(28,26,20,0.25)]"
        >
          {workspaces.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                role="option"
                aria-selected={w.id === current.id}
                onClick={() => pick(w.id)}
                className={`flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm transition hover:bg-paper ${
                  w.id === current.id ? 'font-extrabold' : ''
                }`}
              >
                <TeamDot path={w.avatar_url} name={w.name} size={26} />
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
                <span className="shrink-0 text-[11px] text-faint capitalize">{w.role}</span>
              </button>
            </li>
          ))}
          <li className="border-t border-line-soft">
            {creating ? (
              <div className="space-y-2 p-3">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') create();
                    if (e.key === 'Escape') setCreating(false);
                  }}
                  autoFocus
                  placeholder="Team name"
                  className="field !py-1.5 text-sm"
                  aria-label="New team name"
                />
                {err ? <p className="text-[11px] font-semibold text-[#9F2F2D]">{err}</p> : null}
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={create}
                    disabled={busy || !name.trim()}
                    className="flex-1 rounded-full bg-ink px-2 py-1.5 text-xs font-bold text-white disabled:opacity-50 dark:bg-white dark:text-black"
                  >
                    {busy ? 'Creating…' : 'Create'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreating(false);
                      setErr(null);
                    }}
                    className="rounded-full bg-paper px-2 py-1.5 text-xs font-bold text-muted"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="w-full px-4 py-2.5 text-left text-sm font-bold text-soft transition hover:bg-paper"
              >
                + Create team
              </button>
            )}
          </li>
        </ul>
      ) : null}
    </div>
  );
}
