'use client';

import { copyText } from '@/lib/copyText';
import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, CircleCheck, Clock, Copy, KeyRound, Plus } from '@/components/icons';
import SettingsSection from '@/components/SettingsSection';
import { POSTING_MODES, POSTING_MODE_INFO, parsePostingMode, type PostingMode } from '@/lib/postingMode';

interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  team_access?: 'own' | 'all' | 'selected';
  team_ids?: string[];
  posting_mode?: PostingMode;
}

/**
 * Workspace API keys (owner/admin only): mint keys for Zapier/Make, show
 * the plaintext once, revoke. The hashes never leave the server. Active keys
 * list first with a used / never-used dot; revoked keys sit faded below.
 */
export default function ApiKeysManager({ canManage }: { canManage: boolean }) {
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [name, setName] = useState('');
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [limit, setLimit] = useState<{ max: number | null; plan: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/keys');
      const j = (await res.json()) as { keys?: ApiKeyRow[]; limit?: number | null; plan?: string; error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not load keys.');
      setKeys(j.keys ?? []);
      setLimit(
        typeof j.limit === 'number' || j.limit === null
          ? { max: j.limit ?? null, plan: j.plan ?? '' }
          : null,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load keys.');
    }
  }, []);

  useEffect(() => {
    if (canManage) void load();
  }, [canManage, load]);

  if (!canManage) return null;

  const create = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim() || 'Zapier' }),
      });
      const j = (await res.json()) as { key?: string; error?: string };
      if (!res.ok || !j.key) throw new Error(j.error ?? 'Could not create the key.');
      setFreshKey(j.key);
      setName('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the key.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (!window.confirm('Revoke this key? Connected automations will stop working.')) return;
    setError(null);
    try {
      const res = await fetch('/api/keys', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const j = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not revoke the key.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not revoke the key.');
    }
  };

  const removeRevoked = async (id: string) => {
    if (!window.confirm('Delete this revoked key permanently? It will be removed from the key list. Usage history stays in your billing ledger.')) return;
    setError(null);
    try {
      const res = await fetch('/api/keys', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const j = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not delete the key.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the key.');
    }
  };

  const setMode = async (id: string, posting_mode: PostingMode) => {
    setError(null);
    setKeys((ks) => ks.map((k) => (k.id === id ? { ...k, posting_mode } : k)));
    try {
      const res = await fetch('/api/keys', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, posting_mode }),
      });
      const j = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not change the posting mode.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the posting mode.');
      await load();
    }
  };

  const copy = async () => {
    if (!freshKey) return;
    if (await copyText(freshKey)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } else {
      setError('Copy failed, select the key manually.');
    }
  };

  const active = keys.filter((k) => !k.revoked_at);
  const revoked = keys.filter((k) => k.revoked_at);

  const ago = (iso: string): string => {
    const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    return d < 30 ? `${d}d ago` : new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  };

  const keyRow = (k: ApiKeyRow) => {
    const off = !!k.revoked_at;
    return (
      <li key={k.id} className={`flex items-center gap-3 py-3 ${off ? 'opacity-55' : ''}`}>
        <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${off ? 'bg-surface text-faint' : 'bg-accent-soft text-ink'}`}>
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-bold">{k.name}</span>
            <code className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-[11px] text-muted">{k.key_prefix}…</code>
            {k.team_access && k.team_access !== 'own' ? (
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-bold text-ink">
                {k.team_access === 'all' ? 'All your teams' : `+${k.team_ids?.length ?? 0} team${(k.team_ids?.length ?? 0) === 1 ? '' : 's'}`}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
            {off ? (
              <Ban className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
            ) : k.last_used_at ? (
              <CircleCheck className="h-3.5 w-3.5 shrink-0 text-[#12914A]" aria-hidden="true" />
            ) : (
              <Clock className="h-3.5 w-3.5 shrink-0 text-[#F2A400]" aria-hidden="true" />
            )}
            {off
              ? `Revoked ${ago(k.revoked_at as string)}`
              : k.last_used_at
                ? `Last used ${ago(k.last_used_at)}`
                : `Never used · created ${ago(k.created_at)}`}
          </span>
        </span>
        {!off ? (
          <select
            value={parsePostingMode(k.posting_mode)}
            onChange={(e) => void setMode(k.id, parsePostingMode(e.target.value))}
            className="field h-8 w-auto shrink-0 py-0 pl-2.5 pr-7 text-xs font-bold"
            aria-label={`How ${k.name} posts`}
            title={POSTING_MODE_INFO[parsePostingMode(k.posting_mode)].body}
          >
            {POSTING_MODES.map((m) => (
              <option key={m} value={m}>
                {POSTING_MODE_INFO[m].label}
              </option>
            ))}
          </select>
        ) : null}
        {!off ? (
          <button
            type="button"
            onClick={() => revoke(k.id)}
            className="inline-flex h-8 shrink-0 items-center rounded-full px-3 text-xs font-bold text-[#9F2F2D] transition hover:bg-[#FDEBEC] dark:text-[#f2a8a8] dark:hover:bg-[#2c1b1b]"
          >
            Revoke
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void removeRevoked(k.id)}
            className="inline-flex h-8 shrink-0 items-center rounded-full px-3 text-xs font-bold text-[#9F2F2D] transition hover:bg-[#FDEBEC] dark:text-[#f2a8a8] dark:hover:bg-[#2c1b1b]"
          >
            Delete
          </button>
        )}
      </li>
    );
  };

  return (
    <SettingsSection
      tour="api-keys"
      title="API keys"
      description="Let AI apps, Zapier, Make or your own code run Sosial for you. For each key, pick Auto (posts on its own), Approve first (you approve in Sosial) or Drafts only. Keep keys secret."
      aside={
        limit ? (
          <p className="text-xs tabular-nums text-muted" data-key-limit>
            {keys.filter((k) => !k.revoked_at).length}{' '}
            {limit.max === null ? 'active · unlimited' : `of ${limit.max} active`}
            {limit.plan ? ` · ${limit.plan}` : ''}
          </p>
        ) : undefined
      }
    >
      {freshKey ? (
        <div className="rounded-2xl bg-surface p-3.5 ring-1 ring-accent/50">
          <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
            <Check className="h-4 w-4" aria-hidden="true" />
            Key created. Copy it now, it won&apos;t be shown again.
          </p>
          <code className="mt-2 block break-all rounded-xl bg-card px-3 py-2 font-mono text-[13px] text-ink ring-1 ring-line">
            {freshKey}
          </code>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={copy} className="btn btn-primary btn-sm">
              {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <button type="button" onClick={() => setFreshKey(null)} className="btn btn-ghost btn-sm">
              Done
            </button>
          </div>
        </div>
      ) : (
        <div className="flex max-w-xl flex-col gap-2 sm:flex-row">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name it, e.g. Zapier"
            maxLength={60}
            className="field flex-1"
            aria-label="New key name"
          />
          <button type="button" onClick={create} disabled={busy} className="btn btn-primary shrink-0 justify-center">
            <Plus className="h-4 w-4" aria-hidden="true" />
            {busy ? 'Creating…' : 'Create key'}
          </button>
        </div>
      )}
      {error ? <p className="mt-3 text-sm font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">{error}</p> : null}

      <div className="mt-6">
        {keys.length === 0 ? (
          <p className="text-sm text-muted">No keys yet. Create one to connect Zapier or Make.</p>
        ) : (
          <>
            <p className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-faint">
              <span>Active · {active.length}</span>
              {revoked.length ? (
                <span className="font-medium normal-case tracking-normal">{revoked.length} revoked</span>
              ) : null}
            </p>
            <ul className="mt-1 divide-y divide-line-soft">
              {active.map(keyRow)}
              {revoked.map(keyRow)}
            </ul>
          </>
        )}
      </div>
    </SettingsSection>
  );
}
