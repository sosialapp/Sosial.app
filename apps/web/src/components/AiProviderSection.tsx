'use client';

/**
 * Team → "Your AI key" (p202). An owner or admin plugs in the workspace's own
 * model provider; every AI feature (writers, Studio carousels, content bank
 * descriptions) then runs on that account and stops drawing Sosial credits.
 *
 * The key is tested before it is saved and never comes back to the browser,
 * only a hint like "…a1B2". Removing it returns AI to Sosial's key.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Bot, Check, CircleCheck, KeyRound, Loader2, Trash2 } from '@/components/icons';
import { AiMark } from '@/components/SourceMarks';
import SettingsSection from '@/components/SettingsSection';
import type { AiProviderId, AiProviderInfo } from '@/lib/ai/providers';

interface Current {
  provider: AiProviderId;
  model: string;
  baseUrl: string | null;
  keyHint: string | null;
  enabled: boolean;
  updatedAt: string;
}

/** Brand marks from SourceMarks' AI_MARKS; the rest fall back to a bot. */
const MARK: Partial<Record<AiProviderId, string>> = { openai: 'chatgpt', anthropic: 'claude', gemini: 'gemini' };

function ProviderMark({ id, className = 'h-5 w-5' }: { id: AiProviderId; className?: string }) {
  const mark = MARK[id];
  if (mark) {
    return <AiMark id={mark} className={`flex shrink-0 items-center justify-center [&_svg]:h-full [&_svg]:w-full ${className}`} />;
  }
  return <Bot className={`shrink-0 ${className}`} aria-hidden="true" />;
}

export default function AiProviderSection({ canManage }: { canManage: boolean }) {
  const [providers, setProviders] = useState<AiProviderInfo[]>([]);
  const [current, setCurrent] = useState<Current | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<AiProviderId>('openai');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/ai-provider', { cache: 'no-store' });
      const j = (await res.json()) as { current?: Current | null; providers?: AiProviderInfo[]; error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not load the AI settings.');
      setProviders(j.providers ?? []);
      setCurrent(j.current ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the AI settings.');
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (canManage) void load();
  }, [canManage, load]);

  if (!canManage) return null;

  const info = providers.find((p) => p.id === provider);
  const keepsSavedKey = !!current?.keyHint && current.provider === provider;

  const startEdit = () => {
    const p = current?.provider ?? 'openai';
    setProvider(p);
    setModel(current?.model ?? providers.find((x) => x.id === p)?.defaultModel ?? '');
    setBaseUrl(current?.baseUrl ?? '');
    setApiKey('');
    setError(null);
    setSaved(false);
    setEditing(true);
  };

  const pick = (id: AiProviderId) => {
    setProvider(id);
    setModel(id === current?.provider ? current.model : providers.find((x) => x.id === id)?.defaultModel ?? '');
    setApiKey('');
    setError(null);
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      const res = await fetch('/api/ai-provider', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider, model: model.trim(), apiKey: apiKey.trim() || undefined, baseUrl: baseUrl.trim() || undefined }),
      });
      const j = (await res.json()) as { current?: Current | null; error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not save the AI key.');
      setCurrent(j.current ?? null);
      setApiKey('');
      setEditing(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 2400);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the AI key.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm('Remove your AI key? AI features go back to using Sosial credits.')) return;
    setBusy('remove');
    setError(null);
    try {
      const res = await fetch('/api/ai-provider', { method: 'DELETE' });
      const j = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? 'Could not remove the AI key.');
      setCurrent(null);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove the AI key.');
    } finally {
      setBusy(null);
    }
  };

  const currentLabel = current ? providers.find((p) => p.id === current.provider)?.label ?? current.provider : '';

  return (
    <SettingsSection
      title="Your AI key"
      description="Run AI writing on your own OpenAI, Claude, Gemini or OpenRouter account. It then uses no Sosial credits."
      aside={
        current ? (
          <p className="flex items-center gap-1.5 text-xs font-bold text-[#12914A]" data-ai-provider-status>
            <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Using your key
          </p>
        ) : loaded ? (
          <p className="text-xs text-muted" data-ai-provider-status>Using Sosial credits</p>
        ) : undefined
      }
    >
      {!loaded ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…
        </p>
      ) : editing ? (
        <div className="max-w-xl">
          <p className="text-[11px] font-bold uppercase tracking-wide text-faint">Provider</p>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="AI provider">
            {providers.map((p) => {
              const on = p.id === provider;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={p.label}
                  onClick={() => pick(p.id)}
                  className={`flex min-h-11 items-center gap-2 rounded-xl px-3 text-left text-sm font-bold transition ${
                    on ? 'bg-accent-soft text-ink ring-2 ring-accent' : 'bg-surface text-ink ring-1 ring-line hover:ring-accent/60'
                  }`}
                >
                  <ProviderMark id={p.id} className="h-4 w-4" />
                  <span className="truncate">{p.label}</span>
                </button>
              );
            })}
          </div>

          {info?.note ? <p className="mt-2 text-xs text-muted">{info.note}</p> : null}

          {info?.needsBaseUrl ? (
            <label className="mt-5 block">
              <span className="text-[11px] font-bold uppercase tracking-wide text-faint">Base URL</span>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://localhost:11434/v1"
                className="field mt-1.5 w-full font-mono text-[13px]"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          ) : null}

          <label className="mt-5 block">
            <span className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wide text-faint">API key</span>
              {info?.keyUrl ? (
                <a
                  href={info.keyUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-0.5 text-xs font-bold text-muted hover:text-ink"
                >
                  Get your {info.label} key
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : null}
            </span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={keepsSavedKey ? `Leave empty to keep ${current?.keyHint}` : info?.keyPlaceholder ?? ''}
              className="field mt-1.5 w-full font-mono text-[13px]"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <label className="mt-5 block">
            <span className="text-[11px] font-bold uppercase tracking-wide text-faint">Model</span>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={info?.defaultModel}
              list="ai-provider-models"
              className="field mt-1.5 w-full font-mono text-[13px]"
              autoComplete="off"
              spellCheck={false}
            />
            <datalist id="ai-provider-models">
              {(info?.models ?? []).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>

          {error ? <p className="mt-4 text-sm font-bold text-[#9F2F2D] dark:text-[#f2a8a8]" role="alert">{error}</p> : null}

          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" onClick={save} disabled={busy !== null} className="btn btn-primary btn-sm">
              {busy === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {busy === 'save' ? 'Testing…' : 'Test and save'}
            </button>
            <button type="button" onClick={() => setEditing(false)} disabled={busy !== null} className="btn btn-ghost btn-sm">
              Cancel
            </button>
          </div>
          <p className="mt-3 text-xs text-muted">
            We send one short test message first. The key is stored encrypted and is never shown again.
          </p>
        </div>
      ) : current ? (
        <div className="max-w-xl">
          <div className="flex items-center gap-3 rounded-2xl bg-surface p-3.5 ring-1 ring-line">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-card ring-1 ring-line">
              <ProviderMark id={current.provider} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold">{currentLabel}</span>
              <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                <code className="rounded-md bg-card px-1.5 py-0.5 font-mono text-[11px]">{current.model}</code>
                {current.keyHint ? (
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3 w-3" aria-hidden="true" />
                    {current.keyHint}
                  </span>
                ) : null}
                {current.baseUrl ? <span className="truncate font-mono text-[11px]">{current.baseUrl}</span> : null}
              </span>
            </span>
            {saved ? (
              <span className="hidden items-center gap-1 text-xs font-bold text-[#12914A] sm:inline-flex">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Saved
              </span>
            ) : null}
          </div>
          {error ? <p className="mt-3 text-sm font-bold text-[#9F2F2D] dark:text-[#f2a8a8]" role="alert">{error}</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={startEdit} disabled={busy !== null} className="btn btn-ghost btn-sm">
              Change
            </button>
            <button
              type="button"
              onClick={remove}
              disabled={busy !== null}
              className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold text-[#9F2F2D] transition hover:bg-[#FDEBEC] dark:text-[#f2a8a8] dark:hover:bg-[#2c1b1b]"
            >
              {busy === 'remove' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="max-w-xl">
          <p className="text-sm text-muted">
            AI features use Sosial credits from your plan. Add your own key to use your provider instead, with no credit limit from us.
          </p>
          {error ? <p className="mt-3 text-sm font-bold text-[#9F2F2D] dark:text-[#f2a8a8]" role="alert">{error}</p> : null}
          <button type="button" onClick={startEdit} className="btn btn-primary btn-sm mt-4">
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            Add your AI key
          </button>
        </div>
      )}
    </SettingsSection>
  );
}
