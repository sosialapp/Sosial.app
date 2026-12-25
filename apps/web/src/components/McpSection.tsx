'use client';

/**
 * MCP section (Team → AI & Developer): what MCP is, the clients that can
 * drive this workspace, the server URL to paste into one, and a permission
 * checklist used when minting a scoped key. Reuses the /api/keys surface, an
 * MCP key IS a workspace API key with scopes; the delete scope is opt-in and
 * off by default (least privilege).
 *
 * Layout is a two-step rail: 1) add the server URL to the client, 2) pick
 * permissions (grouped Read / Write, switches, the risky one in red) and
 * mint the key, which then replaces step 2 until dismissed.
 */
import { copyText } from '@/lib/copyText';
import { useEffect, useState } from 'react';
import {
  Check, Copy, Eye, KeyRound, Link2, PencilLine, ScrollText, ShieldCheck, TriangleAlert,
  type LucideIcon,
} from '@/components/icons';
import { AiMark } from '@/components/SourceMarks';
import SettingsSection from '@/components/SettingsSection';
import { SITE_URL } from '@/lib/instance';

const SERVER_URL = `${SITE_URL}/api/mcp`;

/** AI clients that speak MCP; marks come from SourceMarks' AI_MARKS. */
const CLIENTS: { id: string; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'copilot', label: 'Copilot' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'codex', label: 'Codex' },
  { id: 'muse', label: 'Muse' },
  { id: 'openclaw', label: 'OpenClaw' },
  { id: 'hermes', label: 'Hermes' },
  { id: 'openbot', label: 'OpenBot' },
];

const PERMISSIONS: { scope: string; label: string; hint: string; default: boolean }[] = [
  { scope: 'posts:read', label: 'View posts & schedule', hint: 'Read the queue and calendar', default: true },
  { scope: 'channels:read', label: 'View connected channels', hint: 'See which accounts exist', default: true },
  { scope: 'media:read', label: 'View uploaded media', hint: 'Browse the media library', default: true },
  { scope: 'analytics:read', label: 'View analytics', hint: 'Followers, views and engagement per channel', default: true },
  { scope: 'comments:read', label: 'Read comments on your posts', hint: 'See what people replied', default: true },
  { scope: 'bank:read', label: 'Read your content bank', hint: 'Use your notes, links, posts and media descriptions', default: true },
  { scope: 'bank:write', label: 'Add notes to your content bank', hint: 'Save facts it learns for next time', default: true },
  { scope: 'posts:write', label: 'Create & edit drafts', hint: 'Draft and revise posts', default: true },
  { scope: 'posts:schedule', label: 'Schedule & unschedule posts', hint: 'Queue and pull from the calendar', default: true },
  { scope: 'comments:write', label: 'Reply to comments', hint: 'Answer people as your channel', default: true },
  { scope: 'messages:read', label: 'Read direct messages', hint: 'See DMs people sent your channels', default: true },
  { scope: 'messages:write', label: 'Reply to direct messages', hint: 'Answer DMs as your channel', default: true },
  { scope: 'posts:delete', label: 'Delete posts', hint: 'Permanently remove published posts', default: false },
];

/** Reassurances shown under the server URL, as small chips. */
const GUARANTEES: { icon: LucideIcon; text: string }[] = [
  { icon: ShieldCheck, text: 'Same checks as the app' },
  { icon: TriangleAlert, text: 'Deletes need typed confirmation' },
  { icon: ScrollText, text: 'Every call is logged' },
];

export default function McpSection({ canManage }: { canManage: boolean }) {
  const [checked, setChecked] = useState<Record<string, boolean>>(
    Object.fromEntries(PERMISSIONS.map((p) => [p.scope, p.default])),
  );
  const [name, setName] = useState('');
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<'url' | 'key' | null>(null);
  // p173: which teams the key can work on.
  const [teams, setTeams] = useState<{ id: string; name: string; role: string; current?: boolean }[]>([]);
  const [teamAccess, setTeamAccess] = useState<'own' | 'all' | 'selected'>('own');
  const [teamIds, setTeamIds] = useState<string[]>([]);

  useEffect(() => {
    if (!canManage) return;
    let live = true;
    fetch('/api/keys', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { teams?: { id: string; name: string; role: string; current?: boolean }[] } | null) => {
        if (live && j?.teams) setTeams(j.teams);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [canManage]);

  if (!canManage) return null;
  const otherTeams = teams.filter((t) => !t.current);
  const current = teams.find((t) => t.current);

  const toggle = (scope: string) => setChecked((c) => ({ ...c, [scope]: !c[scope] }));
  const activeScopes = PERMISSIONS.filter((p) => checked[p.scope]).length;

  const copy = async (text: string, what: 'url' | 'key') => {
    if (await copyText(text)) {
      setErr(null);
      setCopied(what);
      setTimeout(() => setCopied(null), 1600);
    } else {
      setErr('Copy failed, select the text manually.');
    }
  };

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const scopes = PERMISSIONS.filter((p) => checked[p.scope]).map((p) => p.scope);
      if (scopes.length === 0) throw new Error('Pick at least one permission.');
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim() || 'MCP client', scopes, team_access: teamAccess, team_ids: teamIds }),
      });
      const j = (await res.json()) as { key?: string; error?: string };
      if (!res.ok || !j.key) throw new Error(j.error ?? 'Could not create the key.');
      setFreshKey(j.key);
      setName('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not create the key.');
    } finally {
      setBusy(false);
    }
  };

  const reads = PERMISSIONS.filter((p) => p.scope.endsWith(':read'));
  const writes = PERMISSIONS.filter((p) => !p.scope.endsWith(':read'));

  const permRow = (p: (typeof PERMISSIONS)[number]) => {
    const on = !!checked[p.scope];
    const risky = !p.default;
    return (
      <button
        key={p.scope}
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => toggle(p.scope)}
        className="flex w-full items-center gap-4 py-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="text-sm font-semibold leading-tight text-ink">{p.label}</span>
            {risky ? (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-[#FDEBEC] px-1.5 py-px text-[10px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                <TriangleAlert className="h-2.5 w-2.5" aria-hidden="true" />
                Risky
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block text-xs leading-snug text-muted">{p.hint}</span>
        </span>
        {/* Brand switch: accent when on, red for the one destructive scope. */}
        <span
          aria-hidden="true"
          className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors ${
            on ? (risky ? 'bg-[#E5484D]' : 'bg-accent') : 'bg-line'
          }`}
        >
          <span
            className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.3)] transition-transform duration-200 ${
              on ? 'translate-x-[17px]' : 'translate-x-[2px]'
            }`}
          />
        </span>
      </button>
    );
  };

  return (
    <SettingsSection
      title="AI assistant"
      description="Let an assistant draft, schedule and check this workspace's posts. It runs through the same checks as the app."
      aside={
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-faint">MCP · works with</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {CLIENTS.map((c) => (
              <span
                key={c.id}
                title={c.label}
                aria-label={c.label}
                className="grid h-7 w-7 place-items-center rounded-full bg-surface text-ink"
              >
                <AiMark id={c.id} className="h-3.5 w-3.5 [&_svg]:h-full [&_svg]:w-full" />
              </span>
            ))}
          </div>
        </div>
      }
    >
      {/* Two steps on a rail: connect, then authorise. */}
      <ol className="m-0 list-none p-0">
        <li className="relative flex gap-4 pb-8">
          <span className="absolute top-8 bottom-0 left-[13px] w-px bg-line" aria-hidden="true" />
          <StepDot n={1} />
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-[15px] font-extrabold tracking-tight">Add the server to your assistant</h3>
            <p className="mt-0.5 text-xs text-muted">Paste this as the server URL in your AI client&apos;s connector settings.</p>
            <div className="mt-3 flex max-w-xl items-center gap-2 rounded-2xl bg-surface py-1 pr-1 pl-3.5">
              <Link2 className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
              <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">{SERVER_URL}</code>
              <button
                type="button"
                onClick={() => void copy(SERVER_URL, 'url')}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-card px-3 text-xs font-bold text-ink ring-1 ring-line transition hover:bg-paper"
              >
                {copied === 'url' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                {copied === 'url' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
              {GUARANTEES.map((g) => (
                <span key={g.text} className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
                  <g.icon className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
                  {g.text}
                </span>
              ))}
            </div>
          </div>
        </li>

        <li className="relative flex gap-4">
          <StepDot n={2} done={!!freshKey} />
          <div className="min-w-0 flex-1">
            {freshKey ? (
              <>
                <h3 className="font-display text-[15px] font-extrabold tracking-tight">Your key is ready</h3>
                <p className="mt-0.5 text-xs text-muted">
                  Paste it into your assistant as the Bearer token. It&apos;s shown only this once.
                </p>
                <div className="mt-3 max-w-xl rounded-2xl bg-surface p-3.5 ring-1 ring-accent/50">
                  <code className="block break-all font-mono text-[13px] text-ink">{freshKey}</code>
                  <div className="mt-3 flex gap-2">
                    <button type="button" onClick={() => void copy(freshKey, 'key')} className="btn btn-primary btn-sm">
                      {copied === 'key' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                      {copied === 'key' ? 'Copied' : 'Copy key'}
                    </button>
                    <button type="button" onClick={() => setFreshKey(null)} className="btn btn-ghost btn-sm">
                      Done
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-[15px] font-extrabold tracking-tight">Choose what it can do, then create a key</h3>
                  <span className="text-[11px] font-medium tabular-nums text-faint">
                    {activeScopes} of {PERMISSIONS.length} allowed
                  </span>
                </div>
                <div className="mt-3 grid gap-x-10 gap-y-5 lg:grid-cols-2">
                  <div>
                    <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-faint">
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      Read
                    </p>
                    <div className="mt-1 divide-y divide-line-soft">{reads.map(permRow)}</div>
                  </div>
                  <div>
                    <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-faint">
                      <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
                      Write
                    </p>
                    <div className="mt-1 divide-y divide-line-soft">{writes.map(permRow)}</div>
                  </div>
                </div>
                {otherTeams.length > 0 ? (
                  <div className="mt-5 max-w-xl">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-faint">Teams it can work on</p>
                    <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Teams it can work on">
                      {([
                        ['own', `Only ${current?.name ?? 'this team'}`],
                        ['all', `All my teams (${teams.length})`],
                        ['selected', 'Choose teams'],
                      ] as const).map(([v, label]) => (
                        <button
                          key={v}
                          type="button"
                          role="radio"
                          aria-checked={teamAccess === v}
                          onClick={() => setTeamAccess(v)}
                          className={`rounded-full px-3 py-1.5 text-xs font-bold ring-1 transition ${
                            teamAccess === v ? 'bg-ink text-bone ring-ink' : 'bg-card text-ink ring-line hover:bg-surface'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {teamAccess === 'selected' ? (
                      <div className="mt-2.5 grid gap-1.5 sm:grid-cols-2">
                        <label className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2 text-sm text-muted">
                          <input type="checkbox" checked disabled className="h-4 w-4" />
                          <span className="truncate">{current?.name ?? 'This team'}</span>
                        </label>
                        {otherTeams.map((t) => (
                          <label key={t.id} className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface px-3 py-2 text-sm">
                            <input
                              type="checkbox"
                              checked={teamIds.includes(t.id)}
                              onChange={(e) => setTeamIds((ids) => (e.target.checked ? [...ids, t.id] : ids.filter((x) => x !== t.id)))}
                              className="h-4 w-4"
                            />
                            <span className="min-w-0 flex-1 truncate">{t.name}</span>
                            <span className="text-[11px] capitalize text-faint">{t.role}</span>
                          </label>
                        ))}
                      </div>
                    ) : null}
                    <p className="mt-2 text-[11px] text-muted">
                      {teamAccess === 'all'
                        ? 'Includes teams you join later. '
                        : ''}
                      In each team it acts as you, with your role there. The assistant picks a team with list_teams.
                    </p>
                  </div>
                ) : null}
                <div className="mt-5 flex max-w-xl flex-col gap-2 sm:flex-row">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Name it, e.g. Claude on my laptop"
                    maxLength={60}
                    className="field flex-1"
                    aria-label="New MCP client name"
                  />
                  <button type="button" onClick={create} disabled={busy} className="btn btn-primary shrink-0 justify-center">
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    {busy ? 'Creating…' : 'Create MCP key'}
                  </button>
                </div>
              </>
            )}
          </div>
        </li>
      </ol>

      {err ? <p className="mt-4 text-sm font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">{err}</p> : null}
    </SettingsSection>
  );
}

/** Numbered dot on the step rail; a check once the step is done. */
function StepDot({ n, done = false }: { n: number; done?: boolean }) {
  return (
    <span
      className={`relative z-[1] grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-extrabold ring-4 ring-bone ${
        done ? 'bg-accent text-on-accent' : 'bg-ink text-bone'
      }`}
      aria-hidden="true"
    >
      {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : n}
    </span>
  );
}
