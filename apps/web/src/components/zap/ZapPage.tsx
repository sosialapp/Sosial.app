'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import ZapRuleTry from '@/components/ZapRuleTry';
import ZapReport from '@/components/zap/ZapReport';
import ZapChat from '@/components/zap/ZapChat';
import ZapCanvas from '@/components/zap/ZapCanvas';
import type { ZapReportRow } from '@/lib/zap/report';
import { channelLabel, providerCanReply, type AutoReplyChannel } from '@/lib/autoReply';
import { actionText, buttonsFor, sortFeed, statusLine, type ZapActionRow } from '@/lib/zap/feed';
import type { ZapStatus } from '@/lib/zap/limits';
import {
  BUSINESS_SUGGESTIONS,
  FAQ_MAX,
  GOALS,
  GOAL_LABELS,
  type ZapLevel,
  type ZapSetup,
  type ZapSkillKey,
} from '@/lib/zap/settings';

/** Networks Zap drafts posts for (apps/worker/src/zapSkills.ts POST_NETWORKS). */
const POST_PROVIDERS = new Set(['facebook', 'linkedin', 'threads', 'bluesky', 'mastodon', 'telegram', 'vk', 'instagram', 'tiktok']);
const CAPTION_LIMITS: Record<string, number> = {
  facebook: 3000, linkedin: 3000, threads: 500, bluesky: 300, mastodon: 500, telegram: 1024, vk: 3000, instagram: 2200, tiktok: 2200,
};
const LEVELS: { value: ZapLevel; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'approve', label: 'Ask me' },
  { value: 'auto', label: 'Autopilot' },
];
const INTENT_LABELS: Record<string, string> = {
  question: 'Question', praise: 'Praise', complaint: 'Complaint', buying: 'Wants to buy', booking: 'Booking',
  support: 'Support', spam: 'Spam', other: 'Other',
};

type Channel = AutoReplyChannel & { status: string };
type Tab = 'chat' | 'activity' | 'flows' | 'report' | 'setup';
const TAB_LABEL: Record<Tab, string> = { chat: 'Ask Zap', activity: 'Activity', flows: 'Flows', report: 'Report', setup: 'Setup' };

async function post<T>(url: string, body: unknown, method = 'POST'): Promise<T> {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? 'Something went wrong. Try again.');
  return j;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export default function ZapPage({
  canManage,
  initialSetup,
  initialPaused,
  channels,
  status,
  initialActions,
  reports,
  initialTab,
  workspaceId,
  firstName,
  onFlows,
}: {
  canManage: boolean;
  initialSetup: ZapSetup;
  initialPaused: boolean;
  channels: Channel[];
  status: ZapStatus | null;
  initialActions: ZapActionRow[];
  reports: ZapReportRow[];
  initialTab?: Tab;
  workspaceId: string;
  /** for the greeting */
  firstName?: string;
  /** Computers: flows have their own screen (components/flow/ZapHome); this goes back to it. */
  onFlows?: () => void;
}) {
  // The chat is the front door (Phase 7); only owners and admins can talk to Zap.
  // On computers the chat and the flows are one screen, so one tab leads back to it.
  const tabs: Tab[] = !canManage ? ['activity', 'report', 'setup'] : onFlows ? ['flows', 'activity', 'report', 'setup'] : ['chat', 'activity', 'flows', 'report', 'setup'];
  const [tab, setTab] = useState<Tab>(
    initialTab && tabs.includes(initialTab) ? initialTab : !initialSetup.enabled ? 'setup' : canManage ? 'chat' : 'activity',
  );
  const go = (next: Tab) => (next === 'flows' && onFlows ? onFlows() : setTab(next));
  const [actions, setActions] = useState(initialActions);
  const [paused, setPaused] = useState(initialPaused);
  const [enabled, setEnabled] = useState(initialSetup.enabled);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const byId = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const { waiting, recent } = useMemo(() => sortFeed(actions), [actions]);

  const refresh = useCallback(async () => {
    const r = await fetch('/api/zap/actions', { cache: 'no-store' });
    if (!r.ok) return;
    const j = (await r.json().catch(() => null)) as { actions?: ZapActionRow[] } | null;
    if (j?.actions) setActions(j.actions);
  }, []);

  // A second ticker for the Undo countdowns, and a refresh while something is on its way.
  const sending = actions.some((a) => a.status === 'approved');
  useEffect(() => {
    if (!sending) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void refresh(), 10_000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [sending, refresh]);
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const flash = (ok: boolean, text: string) => {
    setNote({ ok, text });
    window.setTimeout(() => setNote((n) => (n?.text === text ? null : n)), 6000);
  };

  const decide = async (id: string, what: 'approve' | 'dismiss' | 'undo', extra: Record<string, unknown> = {}) => {
    try {
      const r = await post<{ ok?: boolean; message?: string; status?: string; skipped?: string[] }>('/api/zap/actions', { id, do: what, ...extra });
      if (r.ok === false && r.message) flash(false, r.message);
      else if (what === 'undo') flash(true, 'Undone.');
      else if (what === 'approve' && r.status === 'approved') flash(true, 'Sending in 15 seconds. You can still undo.');
      else if (what === 'approve' && r.status === 'done') {
        const left = (r.skipped ?? []).length ? ` Left out: ${(r.skipped ?? []).join(', ')}.` : '';
        flash(true, `Done.${left}`);
      }
      window.dispatchEvent(new Event('sosial:zap-changed'));
    } catch (e) {
      flash(false, e instanceof Error ? e.message : 'Something went wrong.');
    }
    await refresh();
    setNow(Date.now());
  };

  const markDeal = async (id: string, on: boolean, amount: number | null, currency: string) => {
    try {
      await post('/api/zap/actions', { id, do: 'deal', on, amount, currency });
      flash(true, on ? 'Marked as a deal. It counts in this week\'s report.' : 'No longer a deal.');
    } catch (e) {
      flash(false, e instanceof Error ? e.message : 'Something went wrong.');
    }
    await refresh();
  };

  const approveAll = async () => {
    try {
      const r = await post<{ sent: number; posts: number; skipped: number; failed: number; error: string | null }>('/api/zap/actions', { do: 'approve_all' });
      const parts = [
        r.sent ? `${r.sent} ${r.sent === 1 ? 'reply' : 'replies'} on the way (spread out, undo still works)` : '',
        r.posts ? `${r.posts} ${r.posts === 1 ? 'post' : 'posts'} scheduled` : '',
        r.skipped ? `${r.skipped} already answered` : '',
        r.failed ? `${r.failed} could not go${r.error ? ` (${r.error})` : ''}` : '',
      ].filter(Boolean);
      flash(r.failed === 0, parts.length ? `${parts.join(', ')}.` : 'Nothing to approve.');
      window.dispatchEvent(new Event('sosial:zap-changed'));
    } catch (e) {
      flash(false, e instanceof Error ? e.message : 'Something went wrong.');
    }
    await refresh();
  };

  const togglePause = async () => {
    try {
      const r = await post<{ paused: boolean }>('/api/zap/actions', { do: 'pause', paused: !paused });
      setPaused(r.paused);
      flash(true, r.paused ? 'Zap is paused. Nothing new is drafted or sent by autopilot.' : 'Zap is running again.');
    } catch (e) {
      flash(false, e instanceof Error ? e.message : 'Something went wrong.');
    }
  };

  const bulk = waiting.filter((a) => a.kind === 'reply' || a.kind === 'dm' || a.kind === 'post').length;
  const state = !enabled ? 'Off' : paused ? 'Paused' : 'On';
  const mode = initialSetup.autonomy.conversations['*'] ?? 'approve';

  // The chat is just a greeting and a prompt box; everything else hides behind
  // one small menu under it.
  if (tab === 'chat') {
    const others = tabs.filter((t) => t !== 'chat');
    return (
      <main className="mx-auto max-w-7xl py-4">
        {note ? (
          <p role="status" className={`fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-2xl px-4 py-3 text-sm font-semibold shadow-lg ${note.ok ? 'bg-[#E3F4EA] text-[#1F6B43]' : 'bg-[#FBE9E7] text-[#9F2F2D]'}`}>
            {note.text}
          </p>
        ) : null}
        <ZapChat
          name={firstName}
          onActionsChanged={() => void refresh()}
          footer={
            <>
              <details className="relative">
                <summary className="flex cursor-pointer list-none items-center gap-1 font-semibold text-soft hover:text-ink">
                  Zap <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                </summary>
                <div className="absolute left-0 z-20 mt-1 w-44 rounded-2xl border border-line bg-card p-1 shadow-lg">
                  {others.map((t) => (
                    <button key={t} type="button" onClick={() => go(t)} className="block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-paper">
                      {t === 'activity' && waiting.length ? `Activity (${waiting.length})` : TAB_LABEL[t]}
                    </button>
                  ))}
                </div>
              </details>
              <span className="ml-auto" />
              {waiting.length ? (
                <button type="button" onClick={() => setTab('activity')} className="font-semibold text-soft hover:text-ink">
                  {waiting.length} waiting
                </button>
              ) : null}
              {enabled ? (
                <button type="button" onClick={() => setTab('setup')} title="What Zap may do alone" className="font-semibold text-soft hover:text-ink">
                  {paused ? 'Paused' : mode === 'auto' ? 'Autopilot' : 'Asks first'}
                </button>
              ) : (
                <button type="button" onClick={() => setTab('setup')} className="font-semibold text-soft hover:text-ink">
                  Off · Set up
                </button>
              )}
            </>
          }
          renderAction={(a, after) => {
            const live = actions.find((x) => x.id === a.id) ?? a;
            return (
              <ActionCard
                a={live}
                channel={live.channel_id ? byId.get(live.channel_id) : undefined}
                canManage={canManage}
                now={now}
                onDecide={async (id, what, extra) => {
                  await decide(id, what, extra);
                  await after();
                }}
              />
            );
          }}
          canvas={(focus, close) => (
            <div className="space-y-2">
              <div className="flex items-center">
                <h2 className="text-lg font-extrabold">Flows</h2>
                <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={close}>Close</button>
              </div>
              <ZapCanvas
                workspaceId={workspaceId}
                actions={actions}
                zapLevel={initialSetup.autonomy.conversations['*'] ?? 'approve'}
                canManage={canManage}
                focus={focus}
                onDecide={(id, what) => decide(id, what)}
              />
            </div>
          )}
        />
      </main>
    );
  }

  return (
    <main className={`mx-auto py-6 lg:mx-0 lg:pt-8 ${tab === 'flows' ? 'max-w-7xl lg:max-w-none' : 'max-w-4xl'}`}>
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="page-title font-display text-3xl font-extrabold tracking-tight">Zap</h1>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${
            state === 'On' ? 'bg-[#E3F4EA] text-[#1F6B43]' : state === 'Paused' ? 'bg-[#FFF1D6] text-[#8A5A00]' : 'bg-paper text-muted'
          }`}
        >
          {state}
        </span>
        <span className="text-xs font-semibold text-muted">Beta</span>
        {canManage && enabled ? (
          <button type="button" onClick={togglePause} className="btn btn-ghost btn-sm ml-auto">
            {paused ? 'Resume Zap' : 'Pause all'}
          </button>
        ) : null}
      </header>
      <p className="mt-1 text-sm text-muted">
        Your AI social media manager. It answers comments and messages in your own voice and plans posts. You decide what it may do alone.
      </p>
      {status ? <Usage status={status} /> : null}

      <nav className="mt-5 flex gap-2 lg:gap-1" aria-label="Zap sections" data-tour="zap-more">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => go(t)}
            className={`rounded-full px-4 py-2 text-sm font-bold lg:px-3.5 ${tab === t ? 'bg-ink text-paper lg:bg-card lg:text-ink' : 'bg-paper text-soft hover:text-ink lg:bg-transparent lg:text-muted'}`}
            aria-pressed={tab === t}
          >
            {t === 'activity' && waiting.length ? `Activity (${waiting.length})` : TAB_LABEL[t === 'flows' && onFlows ? 'chat' : t]}
          </button>
        ))}
      </nav>

      {note ? (
        <p role="status" className={`mt-4 rounded-2xl px-4 py-3 text-sm font-semibold ${note.ok ? 'bg-[#E3F4EA] text-[#1F6B43]' : 'bg-[#FBE9E7] text-[#9F2F2D]'}`}>
          {note.text}
        </p>
      ) : null}

      {tab === 'flows' ? (
        <section className="mt-5">
          <ZapCanvas
            workspaceId={workspaceId}
            actions={actions}
            zapLevel={initialSetup.autonomy.conversations['*'] ?? 'approve'}
            canManage={canManage}
            onDecide={(id, what) => decide(id, what)}
          />
        </section>
      ) : tab === 'activity' ? (
        <section className="mt-5 space-y-6">
          {!enabled ? (
            <div className="rounded-3xl border border-line bg-card p-5 text-sm">
              <p className="font-bold">Zap is off.</p>
              <p className="mt-1 text-muted">Tell Zap about your business and switch it on in Setup.</p>
              <button type="button" className="btn btn-primary btn-sm mt-3" onClick={() => setTab('setup')}>
                Open setup
              </button>
            </div>
          ) : null}

          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-extrabold">Waiting for you</h2>
              {canManage && bulk > 1 ? (
                <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={approveAll}>
                  Approve all ({bulk})
                </button>
              ) : null}
            </div>
            {waiting.length === 0 ? (
              <p className="mt-2 text-sm text-muted">Nothing waiting. New drafts show up here, and you get a push when something needs you.</p>
            ) : (
              <div className="mt-3 space-y-3">
                {waiting.map((a) => (
                  <ActionCard key={a.id} a={a} channel={a.channel_id ? byId.get(a.channel_id) : undefined} canManage={canManage} now={now} onDecide={decide} />
                ))}
              </div>
            )}
          </div>

          <div>
            <h2 className="text-lg font-extrabold">Last 7 days</h2>
            {recent.length === 0 ? (
              <p className="mt-2 text-sm text-muted">Nothing yet.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {recent.map((a) => (
                  <ActionCard key={a.id} a={a} channel={a.channel_id ? byId.get(a.channel_id) : undefined} canManage={canManage} now={now} onDecide={decide} onDeal={markDeal} compact />
                ))}
              </div>
            )}
          </div>
        </section>
      ) : tab === 'report' ? (
        <ZapReport reports={reports} />
      ) : (
        <SetupForm
          trial={status?.trial === true}
          initial={initialSetup}
          channels={channels}
          canManage={canManage}
          onSaved={(s) => {
            setEnabled(s.enabled);
            flash(true, s.enabled ? 'Saved. Zap is on.' : 'Saved. Zap is off.');
          }}
          onError={(m) => flash(false, m)}
        />
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ usage --- */

function Usage({ status }: { status: ZapStatus }) {
  const rows: { label: string; used: number; limit: number | null }[] = [
    { label: 'Replies', used: status.used.replies, limit: status.limits.replies },
    { label: 'Conversations', used: status.used.conversations, limit: status.limits.conversations },
    { label: 'Posts', used: status.used.posts, limit: status.limits.posts },
  ];
  return (
    <div className="mt-4 grid grid-cols-3 gap-2">
      {rows.map((r) => (
        <div key={r.label} className="rounded-2xl border border-line bg-card px-3 py-2">
          <p className="text-xs font-semibold text-muted">{r.label} this month</p>
          <p className="text-sm font-extrabold">
            {r.used.toLocaleString()} <span className="font-semibold text-muted">/ {r.limit === null ? 'unlimited' : r.limit.toLocaleString()}</span>
          </p>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------- cards --- */

export function ActionCard({
  a,
  channel,
  canManage,
  now,
  onDecide,
  onDeal,
  compact,
}: {
  a: ZapActionRow;
  channel?: Channel;
  canManage: boolean;
  now: number;
  onDecide: (id: string, what: 'approve' | 'dismiss' | 'undo', extra?: Record<string, unknown>) => Promise<void>;
  onDeal?: (id: string, on: boolean, amount: number | null, currency: string) => Promise<void>;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(a.kind === 'handover' && a.status === 'proposed');
  const [draft, setDraft] = useState(actionText(a));
  const p = a.payload ?? {};
  const captions = (p.captions && typeof p.captions === 'object' ? p.captions : {}) as Record<string, string>;
  const [caps, setCaps] = useState<Record<string, string>>(captions);
  const planned = str(p.scheduled_at);
  const [when, setWhen] = useState(() => (planned ? toLocalInput(planned) : ''));
  const buttons = canManage ? buttonsFor(a, now) : [];
  const where = channel ? channelLabel(channel) : str(p.platform) || 'A channel that was removed';

  const run = async (what: 'approve' | 'dismiss' | 'undo', extra: Record<string, unknown> = {}) => {
    if (what === 'undo' && a.kind === 'post' && !window.confirm('Delete this post? If it is already live, Sosial also deletes it from the networks that allow it.')) return;
    setBusy(true);
    await onDecide(a.id, what, extra);
    setBusy(false);
    setEditing(false);
  };

  const approve = () => {
    if (a.kind === 'post') {
      const changed = Object.fromEntries(Object.entries(caps).filter(([k, v]) => v !== captions[k]));
      const extra: Record<string, unknown> = {};
      if (Object.keys(changed).length) extra.captions = changed;
      if (when && when !== toLocalInput(planned)) extra.when = new Date(when).toISOString();
      return run('approve', extra);
    }
    return run('approve', draft.trim() !== actionText(a).trim() || a.kind === 'handover' ? { text: draft } : {});
  };

  const title =
    a.kind === 'post'
      ? `Post${str(p.topic) ? `: ${str(p.topic)}` : ''}`
      : a.kind === 'rule'
        ? `Auto-reply rule: ${str((p.rule as Record<string, unknown> | undefined)?.name)}`
        : a.kind === 'handover'
          ? `${a.target_kind === 'message' ? 'Message' : 'Comment'} from ${str(p.author_name) || 'someone'} needs you`
          : `${a.kind === 'dm' ? 'Message' : 'Comment'} from ${str(p.author_name) || 'someone'}`;

  return (
    <article className={`rounded-3xl border border-line bg-card ${compact ? 'p-4' : 'p-5'}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <p className="text-sm font-extrabold">{title}</p>
        <p className="text-xs text-muted">{a.kind === 'post' ? whenText(planned) : where}</p>
        {a.intent && a.kind !== 'post' && a.kind !== 'rule' ? (
          <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] font-bold text-soft">{INTENT_LABELS[a.intent] ?? a.intent}</span>
        ) : null}
        <span className="ml-auto text-xs font-semibold text-muted">{statusLine(a, now)}</span>
      </div>

      {a.kind === 'reply' || a.kind === 'dm' || a.kind === 'handover' ? (
        <>
          {str(p.target_preview) ? (
            <blockquote className="mt-3 rounded-2xl bg-paper px-4 py-3 text-sm text-soft">{str(p.target_preview)}</blockquote>
          ) : null}
          {a.kind === 'handover' && a.reason ? <p className="mt-2 text-xs font-semibold text-[#8A5A00]">Why: {a.reason}</p> : null}
          {editing ? (
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder={a.kind === 'handover' ? 'Write your reply. Zap learns from it.' : undefined}
              className="mt-3 w-full rounded-xl border border-line bg-paper p-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          ) : actionText(a) ? (
            <p className="mt-3 text-sm">
              <span className="font-bold">Zap: </span>
              {actionText(a)}
            </p>
          ) : null}
          {a.kind !== 'handover' && a.reason && a.status === 'proposed' ? <p className="mt-1 text-xs text-muted">{a.reason}</p> : null}
        </>
      ) : null}

      {a.kind === 'post' ? (
        <div className="mt-3 space-y-2">
          {Object.entries(editing ? caps : (p.captions as Record<string, string> | undefined) ?? {}).map(([provider, caption]) => (
            <div key={provider} className="rounded-2xl bg-paper px-4 py-3">
              <p className="text-xs font-bold capitalize text-muted">{provider}</p>
              {editing ? (
                <>
                  <textarea
                    value={caption}
                    onChange={(e) => setCaps((c) => ({ ...c, [provider]: e.target.value }))}
                    rows={3}
                    className="mt-1 w-full rounded-xl border border-line bg-card p-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
                  />
                  <p className={`text-right text-[11px] ${caption.length > (CAPTION_LIMITS[provider] ?? 3000) ? 'font-bold text-[#9F2F2D]' : 'text-muted'}`}>
                    {caption.length} / {CAPTION_LIMITS[provider] ?? 3000}
                  </p>
                </>
              ) : (
                <p className="mt-1 whitespace-pre-line text-sm">{caption}</p>
              )}
            </div>
          ))}
          {str(p.media_id) ? <p className="text-xs text-muted">With a photo or video from your content bank.</p> : null}
          {editing ? (
            <label className="block text-xs font-bold text-muted">
              Post at
              <input
                type="datetime-local"
                value={when}
                onChange={(e) => setWhen(e.target.value)}
                className="ml-2 rounded-xl border border-line bg-paper px-2 py-1 text-sm text-ink"
              />
            </label>
          ) : null}
          {a.reason && a.status === 'proposed' ? <p className="text-xs text-muted">Why this: {a.reason}</p> : null}
        </div>
      ) : null}

      {a.kind === 'rule' ? <RuleSummary rule={(p.rule ?? {}) as Record<string, unknown>} label={str(p.channel_label)} /> : null}

      {buttons.length ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {buttons.includes('approve') ? (
            <button type="button" disabled={busy} className="btn btn-primary btn-sm" onClick={approve}>
              {a.kind === 'post' ? 'Schedule' : a.kind === 'rule' ? 'Save as test rule' : editing ? 'Send' : 'Approve'}
            </button>
          ) : null}
          {buttons.includes('write') ? (
            <button type="button" disabled={busy || !draft.trim()} className="btn btn-primary btn-sm" onClick={approve}>
              Send
            </button>
          ) : null}
          {buttons.includes('edit') && !editing ? (
            <button type="button" disabled={busy} className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>
              Edit
            </button>
          ) : null}
          {editing && a.kind !== 'handover' ? (
            <button
              type="button"
              disabled={busy}
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setEditing(false);
                setDraft(actionText(a));
                setCaps(captions);
                setWhen(planned ? toLocalInput(planned) : '');
              }}
            >
              Cancel
            </button>
          ) : null}
          {buttons.includes('dismiss') ? (
            <button type="button" disabled={busy} className="btn btn-ghost btn-sm" onClick={() => run('dismiss')}>
              Dismiss
            </button>
          ) : null}
          {buttons.includes('undo') ? (
            <button type="button" disabled={busy} className="btn btn-ghost btn-sm" onClick={() => run('undo')}>
              Undo
            </button>
          ) : null}
          {a.kind === 'handover' || ((a.kind === 'reply' || a.kind === 'dm') && a.status === 'proposed') ? (
            <Link href={a.target_kind === 'message' ? '/community?tab=messages' : '/community'} className="btn btn-ghost btn-sm">
              Open inbox
            </Link>
          ) : null}
        </div>
      ) : null}
      {onDeal && (a.kind === 'reply' || a.kind === 'dm' || a.kind === 'handover') && a.status === 'done' ? (
        <DealControl a={a} canManage={canManage} onDeal={onDeal} />
      ) : null}
      {a.kind === 'post' && a.status === 'done' && str(a.result?.post_id) ? (
        <p className="mt-2 text-xs text-muted">
          In your <Link href="/calendar" className="font-bold underline">calendar</Link>.
        </p>
      ) : null}
    </article>
  );
}

/** A conversation Zap answered turned into a sale or booking: count it. */
function DealControl({
  a,
  canManage,
  onDeal,
}: {
  a: ZapActionRow;
  canManage: boolean;
  onDeal: (id: string, on: boolean, amount: number | null, currency: string) => Promise<void>;
}) {
  const deal = (a.result?.deal ?? null) as { amount?: number; currency?: string } | null;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState(() => (typeof window !== 'undefined' && window.localStorage.getItem('zap-deal-currency')) || 'USD');
  const [busy, setBusy] = useState(false);
  const go = async (on: boolean) => {
    setBusy(true);
    const n = amount.trim() === '' ? null : Number(amount.replace(/,/g, ''));
    if (on && n !== null) window.localStorage.setItem('zap-deal-currency', currency);
    await onDeal(a.id, on, on ? n : null, currency);
    setBusy(false);
    setOpen(false);
  };
  if (deal) {
    return (
      <p className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-[#E3F4EA] px-2 py-0.5 font-bold text-[#1F6B43]">
          Deal{typeof deal.amount === 'number' ? `: ${String(deal.currency ?? '')} ${deal.amount.toLocaleString()}` : ''}
        </span>
        {canManage ? (
          <button type="button" disabled={busy} className="font-bold text-muted hover:text-ink" onClick={() => go(false)}>
            Not a deal
          </button>
        ) : null}
      </p>
    );
  }
  if (!canManage) return null;
  if (!open) {
    return (
      <button type="button" className="mt-2 text-xs font-bold text-muted hover:text-ink" onClick={() => setOpen(true)}>
        Did this become a sale or booking? Mark as deal
      </button>
    );
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <input
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        inputMode="decimal"
        placeholder="Amount (optional)"
        className="w-36 rounded-xl border border-line bg-paper px-2 py-1 text-sm text-ink"
      />
      <input
        value={currency}
        onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))}
        aria-label="Currency"
        className="w-16 rounded-xl border border-line bg-paper px-2 py-1 text-sm uppercase text-ink"
      />
      <button type="button" disabled={busy} className="btn btn-primary btn-sm" onClick={() => go(true)}>
        Mark as deal
      </button>
      <button type="button" disabled={busy} className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  );
}

function RuleSummary({ rule, label }: { rule: Record<string, unknown>; label: string }) {
  const keywords = Array.isArray(rule.keywords) ? (rule.keywords as string[]) : [];
  return (
    <div className="mt-3 rounded-2xl bg-paper px-4 py-3 text-sm">
      <p className="text-xs text-muted">
        {label} · when it contains: {keywords.join(', ')}
      </p>
      <p className="mt-1">Reply: {str(rule.reply_text)}</p>
      {rule.comment_action === 'both' && str(rule.dm_text) ? <p className="mt-1">Then DM: {str(rule.dm_text)}</p> : null}
      <p className="mt-1 text-xs text-muted">Starts as a dry run: switch it live in Automation when it looks right.</p>
    </div>
  );
}

/* ------------------------------------------------------------------- setup --- */

function SetupForm({
  initial,
  channels,
  canManage,
  trial = false,
  onSaved,
  onError,
}: {
  trial?: boolean;
  initial: ZapSetup;
  channels: Channel[];
  canManage: boolean;
  onSaved: (s: ZapSetup) => void;
  onError: (m: string) => void;
}) {
  const [s, setS] = useState<ZapSetup>(initial);
  const [saving, setSaving] = useState(false);
  const [banned, setBanned] = useState(initial.guardrails.banned_words.join(', '));
  const live = channels.filter((c) => c.status === 'connected');
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
    } catch {
      return [];
    }
  }, []);

  const role = (patch: Partial<ZapSetup['role']>) => setS((x) => ({ ...x, role: { ...x.role, ...patch } }));
  const level = (skill: ZapSkillKey, key: string, v: ZapLevel | '') =>
    setS((x) => {
      const next = { ...x.autonomy[skill] };
      if (v === '') delete next[key];
      else next[key] = v;
      return { ...x, autonomy: { ...x.autonomy, [skill]: next } };
    });

  const payload = (): ZapSetup => ({
    ...s,
    guardrails: { ...s.guardrails, banned_words: banned.split(/[,\n]/).map((w) => w.trim()).filter(Boolean) },
  });

  const save = async (nextEnabled = s.enabled) => {
    setSaving(true);
    try {
      const r = await post<{ setup: ZapSetup }>('/api/zap/settings', { ...payload(), enabled: nextEnabled }, 'PUT');
      setS(r.setup);
      setBanned(r.setup.guardrails.banned_words.join(', '));
      onSaved(r.setup);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canManage;
  const input = 'w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60';

  return (
    <section className="mt-5 space-y-5">
      {!canManage ? <p className="text-sm text-muted">Only owners and admins can change Zap.</p> : null}

      <div className="rounded-3xl border border-line bg-card p-5">
        <div className="flex items-center gap-3">
          <div>
            <h2 className="text-base font-extrabold">Zap is {s.enabled ? 'on' : 'off'}</h2>
            <p className="text-xs text-muted">When it is on, Zap drafts replies and posts. What it may send alone is set per channel below.</p>
          </div>
          <button type="button" disabled={disabled || saving} className={`btn btn-sm ml-auto ${s.enabled ? 'btn-ghost' : 'btn-primary'}`} onClick={() => save(!s.enabled)}>
            {s.enabled ? 'Switch off' : 'Switch on'}
          </button>
        </div>
      </div>

      <div className="rounded-3xl border border-line bg-card p-5 space-y-3">
        <h2 className="text-base font-extrabold">Your business</h2>
        <label className="block text-xs font-bold text-muted">
          What kind of business
          <input list="zap-business" value={s.role.business_type} maxLength={100} disabled={disabled} onChange={(e) => role({ business_type: e.target.value })} className={`${input} mt-1`} placeholder="School or tuition centre" />
          <datalist id="zap-business">
            {BUSINESS_SUGGESTIONS.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </label>
        <label className="block text-xs font-bold text-muted">
          About it (what you offer, who it is for, opening hours, where)
          <textarea value={s.role.about} maxLength={1500} rows={4} disabled={disabled} onChange={(e) => role({ about: e.target.value })} className={`${input} mt-1`} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={s.role.sells} disabled={disabled} onChange={(e) => role({ sells: e.target.checked })} className="mt-1" />
          <span>
            <span className="font-bold">Help close sales</span>
            <span className="block text-xs text-muted">When someone asks about buying or booking, Zap helps them take the next step. Other conversations stay friendly and never salesy.</span>
          </span>
        </label>
        <label className="block text-xs font-bold text-muted">
          Tone notes (optional)
          <input value={s.role.tone} maxLength={300} disabled={disabled} onChange={(e) => role({ tone: e.target.value })} className={`${input} mt-1`} placeholder="Warm and short, no emojis" />
        </label>
        <label className="block text-xs font-bold text-muted">
          Timezone (for post times)
          <input list="zap-zones" value={s.role.timezone} maxLength={64} disabled={disabled} onChange={(e) => role({ timezone: e.target.value })} className={`${input} mt-1`} placeholder="Leave empty to use the one your posts use" />
          <datalist id="zap-zones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
      </div>

      <div className="rounded-3xl border border-line bg-card p-5">
        <h2 className="text-base font-extrabold">Questions people ask</h2>
        <p className="text-xs text-muted">Zap answers with these. Prices and links count only when they are written here, on your link page or in your content bank.</p>
        <div className="mt-3 space-y-3">
          {s.role.faq.map((f, i) => (
            <div key={i} className="rounded-2xl bg-paper p-3">
              <input value={f.q} maxLength={200} disabled={disabled} placeholder="Question" onChange={(e) => role({ faq: s.role.faq.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)) })} className={input} />
              <textarea value={f.a} maxLength={500} rows={2} disabled={disabled} placeholder="Answer" onChange={(e) => role({ faq: s.role.faq.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)) })} className={`${input} mt-2`} />
              {!disabled ? (
                <button type="button" className="mt-1 text-xs font-bold text-muted hover:text-ink" onClick={() => role({ faq: s.role.faq.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              ) : null}
            </div>
          ))}
        </div>
        {!disabled && s.role.faq.length < FAQ_MAX ? (
          <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={() => role({ faq: [...s.role.faq, { q: '', a: '' }] })}>
            Add a question
          </button>
        ) : null}
      </div>

      <div className="rounded-3xl border border-line bg-card p-5 space-y-3">
        <h2 className="text-base font-extrabold">Goal</h2>
        <div className="flex flex-wrap gap-3">
          <label className="text-xs font-bold text-muted">
            Main goal
            <select value={s.goals.main} disabled={disabled} onChange={(e) => setS((x) => ({ ...x, goals: { ...x.goals, main: e.target.value as ZapSetup['goals']['main'] } }))} className={`${input} mt-1`}>
              {GOALS.map((g) => (
                <option key={g} value={g}>
                  {GOAL_LABELS[g]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold text-muted">
            Posts a week
            <select value={s.goals.posts_per_week} disabled={disabled} onChange={(e) => setS((x) => ({ ...x, goals: { ...x.goals, posts_per_week: Number(e.target.value) } }))} className={`${input} mt-1`}>
              {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? 'None' : n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={s.goals.report_email}
            disabled={disabled}
            onChange={(e) => setS((x) => ({ ...x, goals: { ...x.goals, report_email: e.target.checked } }))}
            className="mt-1"
          />
          <span>
            <span className="font-bold">Email the weekly report</span>
            <span className="block text-xs text-muted">Every Monday to the owner and admins: what Zap did, deals, views and what it will change next week. Also in the Report tab.</span>
          </span>
        </label>
      </div>

      <div className="rounded-3xl border border-line bg-card p-5">
        <h2 className="text-base font-extrabold">What Zap may do</h2>
        {trial ? (
          <p className="mt-2 rounded-2xl bg-[#FFF6DB] px-3 py-2 text-xs font-semibold text-[#8A5A00]">
            During your free trial Zap asks before it sends anything: Autopilot starts after your first payment. You can set it now.
          </p>
        ) : null}
        <p className="text-xs text-muted">
          Ask me: Zap drafts and you approve with one tap. Autopilot: Zap sends on its own after 1 to 4 minutes, and you can undo until then.
          Questions it can&apos;t answer from your facts, complaints and anything about money always wait for you.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-2 pr-3 font-bold">Channel</th>
                <th className="py-2 pr-3 font-bold">Replies and messages</th>
                <th className="py-2 font-bold">Posts</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-line">
                <td className="py-2 pr-3 font-bold">Every channel (default)</td>
                {(['conversations', 'posting'] as const).map((skill) => (
                  <td key={skill} className="py-2 pr-3">
                    <LevelSelect value={s.autonomy[skill]['*'] ?? 'approve'} disabled={disabled} onChange={(v) => level(skill, '*', v || 'approve')} />
                  </td>
                ))}
              </tr>
              {live.map((c) => {
                const replies = c.provider !== 'x' && (providerCanReply('comment', c.provider) || providerCanReply('message', c.provider));
                const posts = POST_PROVIDERS.has(c.provider);
                if (!replies && !posts) return null;
                return (
                  <tr key={c.id} className="border-t border-line">
                    <td className="py-2 pr-3">{channelLabel(c)}</td>
                    <td className="py-2 pr-3">
                      {replies ? (
                        <LevelSelect value={s.autonomy.conversations[c.id] ?? ''} disabled={disabled} withDefault onChange={(v) => level('conversations', c.id, v)} />
                      ) : (
                        <span className="text-xs text-muted">Not available</span>
                      )}
                    </td>
                    <td className="py-2">
                      {posts ? (
                        <LevelSelect value={s.autonomy.posting[c.id] ?? ''} disabled={disabled} withDefault onChange={(v) => level('posting', c.id, v)} />
                      ) : (
                        <span className="text-xs text-muted">Not available</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">X is not included yet.</p>
      </div>

      <div className="rounded-3xl border border-line bg-card p-5 space-y-3">
        <h2 className="text-base font-extrabold">Guardrails</h2>
        <label className="block text-xs font-bold text-muted">
          Words Zap must never use (comma separated)
          <textarea value={banned} rows={2} disabled={disabled} onChange={(e) => setBanned(e.target.value)} className={`${input} mt-1`} placeholder="cheap, guarantee" />
        </label>
        <div className="flex flex-wrap gap-3">
          <label className="text-xs font-bold text-muted">
            Replies to one person a day
            <input type="number" min={1} max={10} value={s.guardrails.max_per_person_daily} disabled={disabled} onChange={(e) => setS((x) => ({ ...x, guardrails: { ...x.guardrails, max_per_person_daily: Number(e.target.value) } }))} className={`${input} mt-1 w-28`} />
          </label>
          <label className="text-xs font-bold text-muted">
            Autopilot sends a day
            <input type="number" min={0} max={500} value={s.guardrails.auto_daily} disabled={disabled} onChange={(e) => setS((x) => ({ ...x, guardrails: { ...x.guardrails, auto_daily: Number(e.target.value) } }))} className={`${input} mt-1 w-28`} />
          </label>
        </div>
      </div>

      {canManage ? (
        <div className="flex gap-2">
          <button type="button" disabled={saving} className="btn btn-primary" onClick={() => save()}>
            {saving ? 'Saving...' : 'Save setup'}
          </button>
        </div>
      ) : null}

      {canManage ? <TryIt setup={payload} /> : null}
      {canManage ? <ZapRuleTry /> : null}
    </section>
  );
}

function LevelSelect({ value, onChange, disabled, withDefault }: { value: ZapLevel | ''; onChange: (v: ZapLevel | '') => void; disabled?: boolean; withDefault?: boolean }) {
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as ZapLevel | '')}
      className="rounded-xl border border-line bg-paper px-2 py-1 text-sm text-ink disabled:opacity-60"
    >
      {withDefault ? <option value="">Default</option> : null}
      {LEVELS.map((l) => (
        <option key={l.value} value={l.value}>
          {l.label}
        </option>
      ))}
    </select>
  );
}

function TryIt({ setup }: { setup: () => ZapSetup }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'comment' | 'message'>('comment');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ action: string; reply: string; reason: string; intent: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    setOut(null);
    try {
      setOut(await post('/api/zap/try', { text, kind, setup: setup() }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-3xl border border-line bg-card p-5">
      <h2 className="text-base font-extrabold">Try it</h2>
      <p className="text-xs text-muted">Write what a customer might send. Zap answers with the setup above (saved or not) and your learned voice. Nothing is sent.</p>
      <div className="mt-3 flex gap-2">
        <select value={kind} onChange={(e) => setKind(e.target.value as 'comment' | 'message')} className="rounded-xl border border-line bg-paper px-2 py-1 text-sm text-ink">
          <option value="comment">A comment</option>
          <option value="message">A direct message</option>
        </select>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        maxLength={1000}
        placeholder="Hi, how much are the classes?"
        className="mt-2 w-full rounded-xl border border-line bg-paper p-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
      />
      <button type="button" disabled={busy || text.trim().length < 2} onClick={run} className="btn btn-primary btn-sm mt-2">
        {busy ? 'Asking Zap...' : 'Ask Zap'}
      </button>
      {err ? <p className="mt-3 text-sm font-semibold text-[#9F2F2D]">{err}</p> : null}
      {out ? (
        <div className="mt-3 rounded-2xl bg-paper px-4 py-3 text-sm">
          {out.action === 'reply' ? (
            <p>
              <span className="font-bold">Zap: </span>
              {out.reply}
            </p>
          ) : out.action === 'handover' ? (
            <p>
              <span className="font-bold">Zap would hand this to you.</span> {out.reason}
            </p>
          ) : (
            <p>
              <span className="font-bold">Zap would leave this one.</span> {out.reason}
            </p>
          )}
          <p className="mt-1 text-xs text-muted">Reads as: {INTENT_LABELS[out.intent] ?? out.intent}</p>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ times --- */

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function whenText(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
  } catch {
    return d.toLocaleString();
  }
}
