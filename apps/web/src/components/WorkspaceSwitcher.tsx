'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown } from '@/components/icons';
import { prefetchSignedUrls, useSignedUrl } from '@/lib/useSignedUrl';
import { useSwitchTransition } from './SwitchTransition';

export interface WorkspaceOption {
  id: string;
  name: string;
  role: string;
  avatar_url?: string | null;
}

/** Avatar dot: team picture when set, initial letter otherwise. */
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

/**
 * Masthead workspace switcher. The dropdown lists every team the user
 * belongs to and, when the owner's effective plan still has room, offers
 * "+ Create team" inline. Switching and creation stick the sosial_ws cookie
 * server-side, then refresh the whole tree. The database WORKSPACE_LIMIT
 * trigger stays the final backstop.
 */
export default function WorkspaceSwitcher({
  current,
  workspaces,
  canCreateTeam = false,
}: {
  current: WorkspaceOption;
  workspaces: WorkspaceOption[];
  /** True when the owner's effective plan still has room for another team. */
  canCreateTeam?: boolean;
}) {
  const router = useRouter();
  const { refresh, cancel } = useSwitchTransition();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // Once the server confirms the new team, the label is authoritative again —
  // clear the optimistic name and re-arm the switcher (busy otherwise stuck on).
  useEffect(() => {
    setBusy(false);
    setPending(null);
  }, [current.id]);

  // Sign every team's picture up front (one batched request) so opening the
  // menu shows the faces instantly rather than flashing initial letters.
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
    if (busy) return;
    if (id === current.id) {
      // Clicking the current team manages it.
      setOpen(false);
      router.push('/team');
      return;
    }
    setBusy(true);
    setPending(workspaces.find((w) => w.id === id)?.name ?? null);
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
      setPending(null);
    }
  };

  const create = async () => {
    if (busy || !name.trim()) return;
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
      setErr(null);
      setName('');
      refresh();
    } catch {
      setErr('Network error, try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={box} className="relative min-w-11 lg:min-w-0 lg:flex-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Current team ${current.name}, open team switcher`}
        className="app-top-btn flex h-9 max-w-[190px] max-lg:w-full lg:max-w-full shrink-0 items-center gap-1.5 rounded-full border border-line bg-card py-1 pl-1.5 pr-2 transition hover:shadow-[0_2px_8px_rgba(28,26,20,0.12)]"
      >
        <TeamDot path={current.avatar_url} name={current.name} size={24} />
        <span className="side-text min-w-0 flex-1 truncate text-sm font-bold">
          {busy && pending ? pending : current.name}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`side-text h-3.5 w-3.5 shrink-0 text-faint transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open ? (
        <ul
          role="listbox"
          className="app-top-pop absolute top-full right-0 z-50 max-sm:right-auto max-sm:-left-10 max-sm:max-w-[calc(100vw-7.5rem)] lg:right-auto lg:left-0 mt-2 w-60 overflow-hidden rounded-2xl border border-line bg-card shadow-[0_16px_50px_rgba(28,26,20,0.25)]"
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
          {canCreateTeam ? (
            <li className="border-t border-line-soft">
              {creating ? (
                <div className="space-y-2 p-3">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void create();
                      if (e.key === 'Escape') {
                        setCreating(false);
                        setErr(null);
                      }
                    }}
                    autoFocus
                    placeholder="Team name"
                    className="field !py-1.5 text-sm"
                    aria-label="New team name"
                  />
                  {err ? <p className="text-[11px] font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]">{err}</p> : null}
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => void create()}
                      disabled={busy || !name.trim()}
                      className="flex-1 rounded-full bg-ink px-2 py-1.5 text-xs font-bold text-white disabled:opacity-50 dark:bg-white dark:text-black"
                    >
                      {busy ? 'Creating...' : 'Create'}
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
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
