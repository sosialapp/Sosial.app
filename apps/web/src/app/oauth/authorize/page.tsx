import Image from 'next/image';
import { redirect } from 'next/navigation';
import ThemeScope from '@/components/ThemeScope';
import { AiMark, SourceMark } from '@/components/SourceMarks';
import { Check, Lock, ShieldCheck, TriangleAlert, X } from '@/components/icons';
import { getWorkspaceContext } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { memberTeams } from '@/lib/teamAccess';
import { POSTING_MODES, POSTING_MODE_INFO } from '@/lib/postingMode';

export const dynamic = 'force-dynamic';

type Params = Record<string, string | undefined>;

/** Known AI apps show their real logo (components/SourceMarks.tsx) and name;
 *  anything else shows the name it registered with and its first letter.
 *  Order matters: Codex before ChatGPT (both are OpenAI hosts). */
const APPS: { match: RegExp; name: string; mark?: { kind: 'ai' | 'brand'; id: string }; bg?: string; fg?: string }[] = [
  { match: /claude|anthropic/i, name: 'Claude', mark: { kind: 'ai', id: 'claude' } },
  { match: /codex/i, name: 'Codex', mark: { kind: 'ai', id: 'codex' } },
  { match: /chatgpt|openai/i, name: 'ChatGPT', mark: { kind: 'ai', id: 'chatgpt' } },
  { match: /gemini|google/i, name: 'Gemini', mark: { kind: 'ai', id: 'gemini' } },
  { match: /grok|x\.ai|xai/i, name: 'Grok', mark: { kind: 'brand', id: 'grok' } },
  { match: /muse|meta\.ai|meta/i, name: 'Muse', mark: { kind: 'ai', id: 'muse' } },
  { match: /cursor/i, name: 'Cursor', mark: { kind: 'ai', id: 'cursor' } },
  { match: /copilot|github|vscode|visual studio/i, name: 'Copilot', mark: { kind: 'ai', id: 'copilot' } },
  { match: /hermes/i, name: 'Hermes Agent', mark: { kind: 'ai', id: 'hermes' } },
  { match: /openclaw/i, name: 'OpenClaw', mark: { kind: 'ai', id: 'openclaw' } },
  { match: /openbot/i, name: 'OpenBot', mark: { kind: 'ai', id: 'openbot' } },
  { match: /perplexity/i, name: 'Perplexity', bg: '#1F3A3D', fg: '#20B8CD' },
  { match: /windsurf|codeium/i, name: 'Windsurf', bg: '#0B100F', fg: '#58E5BB' },
  { match: /mistral|le chat/i, name: 'Le Chat', bg: '#FA520F', fg: '#FFFFFF' },
];

function appFor(clientName: string, redirectUri: string) {
  let host = '';
  try {
    host = new URL(redirectUri).host;
  } catch {
    host = '';
  }
  const known = APPS.find((a) => a.match.test(clientName)) ?? APPS.find((a) => a.match.test(host));
  const name = known?.name ?? (clientName.trim() || 'This app');
  return {
    name,
    host,
    mark: known?.mark ?? null,
    bg: known?.bg ?? 'var(--color-surface)',
    fg: known?.fg ?? 'var(--color-ink)',
    letter: name.replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase() || '?',
  };
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <ThemeScope>
      <main className="flex min-h-screen items-center justify-center bg-bone px-4 py-10 text-ink">
        <div className="w-full max-w-[440px]">{children}</div>
      </main>
    </ThemeScope>
  );
}

function SosialTile() {
  return (
    <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-line bg-surface shadow-sm">
      <Image src="/bolt.png" alt="Sosial" width={36} height={36} />
    </div>
  );
}

function AppTile({ app }: { app: ReturnType<typeof appFor> }) {
  if (app.mark) {
    const slot = 'flex h-9 w-9 items-center justify-center text-ink [&_svg]:h-full [&_svg]:w-full';
    return (
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-line bg-surface shadow-sm" aria-label={app.name} role="img">
        {app.mark.kind === 'ai' ? <AiMark id={app.mark.id} className={slot} /> : <SourceMark id={app.mark.id} className={slot} />}
      </div>
    );
  }
  return (
    <div
      className="flex h-16 w-16 items-center justify-center rounded-2xl border border-line font-display text-2xl font-extrabold shadow-sm"
      style={{ background: app.bg, color: app.fg }}
      aria-hidden="true"
    >
      {app.letter}
    </div>
  );
}

/** App tile, a dotted link, the Sosial tile. */
function Pair({ app }: { app?: ReturnType<typeof appFor> }) {
  return (
    <div className="mb-6 flex items-center justify-center gap-3">
      {app ? <AppTile app={app} /> : <div className="h-16 w-16 rounded-2xl border border-dashed border-line" />}
      <div className="flex items-center gap-1.5" aria-hidden="true">
        <span className="h-1 w-1 rounded-full bg-line" />
        <span className="h-1 w-1 rounded-full bg-line" />
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-on-accent">
          <Check className="h-4 w-4" />
        </span>
        <span className="h-1 w-1 rounded-full bg-line" />
        <span className="h-1 w-1 rounded-full bg-line" />
      </div>
      <SosialTile />
    </div>
  );
}

function ErrorCard({ title, body }: { title: string; body: string }) {
  return (
    <Shell>
      <Pair />
      <div className="card p-6 text-center">
        <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[#9F2F2D]/15 text-[#C24A47]">
          <TriangleAlert className="h-5 w-5" />
        </span>
        <h1 className="font-display text-xl font-extrabold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
      </div>
    </Shell>
  );
}

const CAN = [
  'See your posts, channels and stats',
  'Write, edit, schedule, publish and delete posts',
  'Read comments and DMs and reply as your channels',
  'Use your media library, designs and content bank',
];
const CANNOT = [
  'See your password or billing details',
];

/** OAuth consent for the MCP connector (Claude, ChatGPT and other AI apps).
 *  Never redirects to a URI the client did not register: bad requests render
 *  an error here instead. */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams;
  const clientId = q.client_id ?? '';
  const redirectUri = q.redirect_uri ?? '';
  const challenge = q.code_challenge ?? '';

  const { data: client } = await supabaseAdmin()
    .from('oauth_clients')
    .select('client_name, redirect_uris')
    .eq('client_id', clientId)
    .maybeSingle();
  const c = client as { client_name: string; redirect_uris: string[] } | null;
  if (!c || !c.redirect_uris.includes(redirectUri)) {
    return (
      <ErrorCard
        title="This connection link doesn't work"
        body="It may be old or incomplete. Go back to your AI app and start connecting Sosial again."
      />
    );
  }
  if (q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return (
      <ErrorCard
        title="This connection link doesn't work"
        body="The request is missing a security check (PKCE S256). Go back to your AI app and start again."
      />
    );
  }

  const here = `/oauth/authorize?${new URLSearchParams(q as Record<string, string>).toString()}`;
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect(`/login?next=${encodeURIComponent(here)}`);
  const canGrant = ctx.workspace.role === 'owner' || ctx.workspace.role === 'admin';
  const app = appFor(c.client_name, redirectUri);
  const email = ctx.user.email ?? '';
  // Other teams this person is in: they can let the app work on those too.
  const otherTeams = canGrant
    ? (await memberTeams(supabaseAdmin(), ctx.user.id)).filter((t) => t.id !== ctx.workspace.id).sort((a, b) => a.name.localeCompare(b.name))
    : [];

  return (
    <Shell>
      <Pair app={app} />
      <div className="card overflow-hidden">
        <div className="p-6 pb-5 text-center">
          <p className="eyebrow mb-2">Connect to Sosial</p>
          <h1 className="font-display text-[22px] font-extrabold leading-tight tracking-tight">
            {app.name} wants to use your Sosial {otherTeams.length ? 'teams' : 'workspace'}
          </h1>
        </div>

        {/* Who is granting, and which workspace. */}
        <div className="mx-6 flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent font-display text-sm font-extrabold text-on-accent">
            {(ctx.workspace.name || email).charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{ctx.workspace.name}</p>
            <p className="truncate text-xs text-muted">{email}</p>
          </div>
          <form method="post" action="/auth/signout">
            <input type="hidden" name="next" value={here} />
            <button type="submit" className="shrink-0 text-xs font-semibold text-muted underline underline-offset-2 hover:text-ink">
              Switch account
            </button>
          </form>
        </div>

        <div className="grid gap-5 p-6 sm:grid-cols-2">
          <div>
            <p className="mb-2.5 text-xs font-bold uppercase tracking-wider text-muted">It will be able to</p>
            <ul className="space-y-2.5">
              {CAN.map((t) => (
                <li key={t} className="flex items-start gap-2.5 text-sm leading-snug">
                  <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#3F9A4A]/15 text-[#3F9A4A]">
                    <Check className="h-3 w-3" />
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-2.5 text-xs font-bold uppercase tracking-wider text-muted">It won&apos;t be able to</p>
            <ul className="space-y-2.5">
              {CANNOT.map((t) => (
                <li key={t} className="flex items-start gap-2.5 text-sm leading-snug text-muted">
                  <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface text-muted">
                    <X className="h-3 w-3" />
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {canGrant && otherTeams.length > 0 ? (
          <fieldset
            form="grant"
            className="mx-6 mb-6 rounded-xl border border-line p-4 [&:has(input[value=selected]:checked)_.picks]:grid"
          >
            <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted">Teams it can work on</legend>
            <div className="space-y-2 text-sm">
              {[
                { v: 'own', label: `Only ${ctx.workspace.name}` },
                { v: 'all', label: `All my teams (${otherTeams.length + 1}), including ones I join later` },
                { v: 'selected', label: 'Choose teams' },
              ].map((o) => (
                <label key={o.v} className="flex cursor-pointer items-center gap-2.5">
                  <input form="grant" type="radio" name="team_access" value={o.v} defaultChecked={o.v === 'own'} className="h-4 w-4" />
                  {o.label}
                </label>
              ))}
            </div>
            <div className="picks mt-3 hidden gap-2 border-t border-line pt-3 pl-6 text-sm">
              <label className="flex items-center gap-2.5 text-muted">
                <input type="checkbox" checked disabled className="h-4 w-4" />
                {ctx.workspace.name} (this team)
              </label>
              {otherTeams.map((t) => (
                <label key={t.id} className="flex cursor-pointer items-center gap-2.5">
                  <input form="grant" type="checkbox" name="team_ids" value={t.id} className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <span className="text-xs capitalize text-faint">{t.role}</span>
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted">
              In each team it acts as you, with your role there. Leave a team and it loses access to it.
            </p>
          </fieldset>
        ) : null}

        {canGrant ? (
          <fieldset form="grant" className="mx-6 mb-6 rounded-xl border border-line p-4">
            <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted">How {app.name} posts</legend>
            <div className="space-y-2.5">
              {POSTING_MODES.map((m) => (
                <label key={m} className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <input form="grant" type="radio" name="posting_mode" value={m} defaultChecked={m === 'auto'} className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    <span className="font-semibold">{POSTING_MODE_INFO[m].label}</span>
                    <span className="block text-xs leading-relaxed text-muted">{POSTING_MODE_INFO[m].body}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted">Change it any time under Team, API keys.</p>
          </fieldset>
        ) : null}

        <div className="border-t border-line p-6 pt-5">
          {canGrant ? (
            <form id="grant" method="post" action="/api/mcp-oauth/authorize" className="flex flex-col-reverse gap-2.5 sm:flex-row">
              <input type="hidden" name="client_id" value={clientId} />
              <input type="hidden" name="redirect_uri" value={redirectUri} />
              <input type="hidden" name="state" value={q.state ?? ''} />
              <input type="hidden" name="code_challenge" value={challenge} />
              <input type="hidden" name="code_challenge_method" value="S256" />
              <button type="submit" name="decision" value="deny" className="btn btn-ghost sm:flex-1">
                Cancel
              </button>
              <button type="submit" name="decision" value="allow" className="btn btn-primary sm:flex-[1.4]">
                Allow {app.name}
              </button>
            </form>
          ) : (
            <div className="flex items-start gap-3 rounded-xl bg-accent/15 px-4 py-3 text-sm leading-relaxed">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Only owners and admins of <strong>{ctx.workspace.name}</strong> can connect AI apps. Ask one of them to
                connect it.
              </span>
            </div>
          )}
          {app.host && (
            <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted">
              <ShieldCheck className="h-3.5 w-3.5" />
              You&apos;ll go back to <span className="font-semibold text-ink">{app.host}</span>
            </p>
          )}
        </div>
      </div>
      <p className="mt-4 px-2 text-center text-xs leading-relaxed text-muted">
        Disconnect any time under Team → API keys. Sosial never shares your password with {app.name}.
      </p>
    </Shell>
  );
}
