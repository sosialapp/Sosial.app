'use client';

/**
 * Auto-reply rule editor + activity log (p115).
 *
 * The worker owns matching and sending; this screen only writes rules and
 * explains what happened. The “Test” panel runs the exact same pure matcher
 * as apps/worker/src/autoReply.ts, so what it says here is what the worker
 * will do (subject to age/caps/cooldowns at delivery time).
 */

import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronRight,
  Clock,
  CornerDownRight,
  FlaskConical,
  Hand,
  LoaderCircle,
  Mail,
  MessageCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import SegmentedPills from '@/components/ui/segmented-pills';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import ChannelAvatar from '@/components/ChannelAvatar';
import { channelAvatar } from '@/lib/channelAvatar';
import {
  AUTO_REPLY_LIMITS,
  FREE_AUTO_REPLY,
  MAX_EXTRA_RESPONSES,
  autoReplyTier,
  channelLabel,
  matchesKeywords,
  providerCanReply,
  renderTemplate,
  replyLimit,
  validateRuleInput,
  DEFAULT_RULE,
  MATCH_MODES,
  type AutoReplyChannel,
  type AutoReplyEventRow,
  type AutoReplyRule,
  type AutoReplyScope,
  type CommentAction,
  type MatchMode,
  type AutoReplySettings,
  type RuleInput,
  type RuleValues,
} from '@/lib/autoReply';
import { useT } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { automationMessages } from '@/lib/i18n/automations';

interface Props {
  plan: string;
  /** Effective team-wide daily cap, with any admin Custom limits applied. null = unlimited. */
  autoReplyDailyCap?: number | null;
  canEdit: boolean;
  initialSettings: AutoReplySettings;
  initialRules: AutoReplyRule[];
  initialChannels: AutoReplyChannel[];
  initialEvents: AutoReplyEventRow[];
}

type Draft = Omit<RuleValues, 'keywords' | 'escalate_keywords'> & {
  keywordsText: string;
  escalateText: string;
};

/** The only three jobs a rule can do: answer DMs, answer comments in public,
 *  or answer a comment in public and then DM the commenter. */
type RuleTarget = 'messages' | 'comments' | 'comments_dm';

function targetOf(rule: { scope?: AutoReplyScope | null; comment_action?: CommentAction | null }): RuleTarget {
  if (rule.scope === 'messages') return 'messages';
  return rule.comment_action === 'both' ? 'comments_dm' : 'comments';
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function toDraft(rule: AutoReplyRule | null): Draft {
  const source = rule ?? { ...DEFAULT_RULE, keywords: [], escalate_keywords: [] };
  const { keywords, escalate_keywords, ...rest } = source as RuleValues;
  const target = targetOf(rest);
  return {
    ...rest,
    scope: target === 'messages' ? 'messages' : 'comments',
    comment_action: target === 'comments_dm' ? 'both' : 'reply',
    keywordsText: (keywords ?? []).join(', '),
    escalateText: (escalate_keywords ?? []).join(', '),
  };
}

function draftInput(draft: Draft): RuleInput {
  const { keywordsText, escalateText, ...rest } = draft;
  return { ...rest, keywords: splitList(keywordsText), escalate_keywords: splitList(escalateText) };
}

function statusTone(status: AutoReplyEventRow['status']): 'success' | 'danger' | 'outline' | 'accent' {
  if (status === 'sent') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'queued') return 'accent';
  return 'outline';
}

function stamp(value: string | null): string {
  if (!value) return '—';
  return value.slice(0, 16).replace('T', ' ');
}

export default function AutomationsManager({
  plan,
  autoReplyDailyCap,
  canEdit,
  initialSettings,
  initialRules,
  initialChannels,
  initialEvents,
}: Props) {
  const t = useT(automationMessages);
  const paid = plan !== 'free';
  const limits = AUTO_REPLY_LIMITS[autoReplyTier(plan)];
  const minDelay = limits.minDelaySeconds;
  const dailyReplies = autoReplyDailyCap === undefined ? limits.dailyReplies : autoReplyDailyCap;

  const [settings, setSettings] = useState(initialSettings);
  const [rules, setRules] = useState(initialRules);
  const [events, setEvents] = useState(initialEvents);
  const atFreeLimit = !paid && rules.length >= FREE_AUTO_REPLY.rules;
  const [selected, setSelected] = useState<string | 'new'>(initialRules[0]?.id ?? 'new');
  const [draft, setDraft] = useState<Draft>(() => toDraft(initialRules[0] ?? null));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The editor is a sheet over the rules table; closed until a rule is picked. */
  const [sheetOpen, setSheetOpen] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);

  const [testBody, setTestBody] = useState(() => t('demoBody'));
  const [testName, setTestName] = useState('Ana');
  const [testChannel, setTestChannel] = useState(initialChannels[0]?.id ?? '');

  const current = selected === 'new' ? null : rules.find((r) => r.id === selected) ?? null;

  const target = targetOf(draft);
  const scopeChannels = useMemo(
    () =>
      initialChannels.filter((ch) => {
        if (ch.status !== 'connected') return false;
        // Comment + DM needs a channel that can both reply to the comment and
        // send a private message to the commenter.
        if (target === 'messages') return providerCanReply('message', ch.provider);
        if (!providerCanReply('comment', ch.provider)) return false;
        return target !== 'comments_dm' || providerCanReply('message', ch.provider);
      }),
    [initialChannels, target],
  );

  const draftProviders = useMemo(() => {
    const picked = draft.channel_id
      ? scopeChannels.filter((ch) => ch.id === draft.channel_id)
      : scopeChannels;
    const list = (picked.length ? picked : scopeChannels).map((ch) => ch.provider);
    return list.length ? list : ['instagram'];
  }, [draft.channel_id, scopeChannels]);

  const responseLimit = Math.min(
    ...draftProviders.map((p) => replyLimit(target === 'messages' ? 'message' : 'comment', p)),
  );

  const dmLimit = Math.min(2000, ...draftProviders.map((p) => replyLimit('message', p)));

  const keywordList = splitList(draft.keywordsText);
  const escalateList = splitList(draft.escalateText);
  const testProvider = initialChannels.find((ch) => ch.id === testChannel)?.provider ?? draftProviders[0];
  const testMatch = matchesKeywords(
    testBody,
    keywordList,
    draft.match_mode,
    draft.keyword_mode,
  );
  const testEscalated = matchesKeywords(testBody, escalateList, 'word', 'any');
  const testReply = renderTemplate(draft.reply_text, {
    name: testName,
    handle: testName,
    platform: testProvider,
    body: testBody,
  });
  const testOverLimit = testReply.length > responseLimit;

  const selectRule = (rule: AutoReplyRule) => {
    setSelected(rule.id);
    setDraft(toDraft(rule));
    setDirty(false);
    setErr(null);
    setNotice(null);
    setSheetOpen(true);
  };

  const startNew = () => {
    setSelected('new');
    setDraft(toDraft(null));
    setDirty(false);
    setErr(null);
    setNotice(null);
    setSheetOpen(true);
  };

  const closeSheet = useCallback(() => {
    if (dirty && !window.confirm(t('discardAsk'))) return;
    setSheetOpen(false);
    setDirty(false);
    setErr(null);
  }, [dirty, t]);

  // Esc folds the editor away.
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSheet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen, closeSheet]);

  // Bring the editor into view when it opens (it can open far down a long table).
  useEffect(() => {
    if (sheetOpen) editorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [sheetOpen, selected]);

  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setDirty(true);
    setNotice(null);
  };

  const save = useCallback(async () => {
    // Every rule belongs to one channel now; legacy All-channels rules must pick one before saving.
    if (!draft.channel_id || !scopeChannels.some((ch) => ch.id === draft.channel_id)) {
      setErr(scopeChannels.length ? 'Pick a channel for this rule.' : 'Connect a channel that supports this first.');
      return;
    }
    const parsed = validateRuleInput(draftInput(draft));
    if (!parsed.ok) {
      setErr(parsed.error);
      return;
    }
    parsed.value.delay_seconds = Math.max(parsed.value.delay_seconds, minDelay);
    if (parsed.value.dm_delay_seconds != null) {
      parsed.value.dm_delay_seconds = Math.max(parsed.value.dm_delay_seconds, minDelay);
    }
    setBusy(true);
    setErr(null);
    setNotice(null);
    try {
      const creating = selected === 'new';
      const res = await fetch('/api/automations', {
        method: creating ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(creating ? parsed.value : { ...parsed.value, id: selected }),
      });
      const json = (await res.json()) as { rule?: AutoReplyRule; error?: string };
      if (!res.ok || !json.rule) {
        setErr(json.error ?? t('errSave'));
        return;
      }
      const saved = json.rule;
      setRules((list) => {
        const next = list.filter((r) => r.id !== saved.id);
        return [...next, saved].sort((a, b) => b.priority - a.priority);
      });
      setSelected(saved.id);
      setDraft(toDraft(saved));
      setDirty(false);
      setSheetOpen(false);
      const testing = saved.dry_run || settings.dry_run;
      const live = saved.enabled && !settings.paused;
      setNotice(t(!creating ? 'noticeSaved' : testing ? 'noticeCreated' : live ? 'noticeCreatedLive' : 'noticeSaved'));
    } catch {
      setErr(t('errServer'));
    } finally {
      setBusy(false);
    }
  }, [draft, selected, t, minDelay, scopeChannels, settings]);

  const toggle = async (rule: AutoReplyRule, key: 'enabled' | 'dry_run') => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/automations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rule.id, patch: true, [key]: !rule[key] }),
      });
      const json = (await res.json()) as { rule?: AutoReplyRule; error?: string };
      if (!res.ok || !json.rule) {
        setErr(json.error ?? t('errUpdate'));
        return;
      }
      setRules((list) => list.map((r) => (r.id === json.rule!.id ? json.rule! : r)));
      if (selected === json.rule.id) setDraft(toDraft(json.rule));
    } catch {
      setErr(t('errServer'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (rule: AutoReplyRule) => {
    if (!window.confirm(fill(t('confirmDelete'), { name: rule.name }))) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/automations', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rule.id }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(json.error ?? t('errDelete'));
        return;
      }
      const next = rules.filter((r) => r.id !== rule.id);
      setRules(next);
      if (selected === rule.id) {
        setSelected(next[0]?.id ?? 'new');
        setDraft(toDraft(next[0] ?? null));
        setDirty(false);
        setSheetOpen(false);
      }
    } catch {
      setErr(t('errServer'));
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async (patchSettings: Partial<Pick<AutoReplySettings, 'paused' | 'dry_run'>>) => {
    setBusy(true);
    setErr(null);
    setNotice(null);
    try {
      const res = await fetch('/api/automations/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchSettings),
      });
      const json = (await res.json()) as { settings?: AutoReplySettings; error?: string };
      if (!res.ok || !json.settings) {
        setErr(json.error ?? t('errSwitches'));
        return;
      }
      setSettings(json.settings);
      setNotice(json.settings.paused ? t('noticePaused') : t('noticeActive'));
    } catch {
      setErr(t('errServer'));
    } finally {
      setBusy(false);
    }
  };

  const refreshEvents = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/automations/events?limit=60');
      const json = (await res.json()) as { events?: AutoReplyEventRow[] };
      if (res.ok) setEvents(json.events ?? []);
    } catch {
      /* keep the last list */
    } finally {
      setBusy(false);
    }
  };

  const ruleName = (id: string | null) => rules.find((r) => r.id === id)?.name ?? t('deletedRule');
  const channelById = (id: string | null) =>
    initialChannels.find((c) => c.status === 'connected' && c.id === id) ?? null;

  /** Newest sent reply per rule, from the recent activity already loaded. */
  const lastSent = useMemo(() => {
    const out = new Map<string, string>();
    for (const e of events) {
      if (e.status !== 'sent' || !e.rule_id) continue;
      const at = e.sent_at ?? e.created_at;
      const prev = out.get(e.rule_id);
      if (!prev || at > prev) out.set(e.rule_id, at);
    }
    return out;
  }, [events]);

  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const counts = useMemo(() => {
    const c = { sent: 0, queued: 0, skipped: 0, failed: 0 };
    for (const e of events) {
      if (e.status === 'sent') c.sent += 1;
      else if (e.status === 'queued') c.queued += 1;
      else if (e.status === 'failed') c.failed += 1;
      else c.skipped += 1;
    }
    return c;
  }, [events]);
  const visibleEvents = events.filter((e) =>
    eventFilter === 'all'
      ? true
      : eventFilter === 'skipped'
        ? e.status === 'skipped' || e.status === 'canceled'
        : e.status === eventFilter,
  );

  const applyTemplate = (tpl: (typeof TEMPLATES)[number]) => {
    setSelected('new');
    setDraft({ ...toDraft(null), name: t(tpl.name), keywordsText: t(tpl.keywords), reply_text: t(tpl.reply), scope: tpl.scope });
    setDirty(true);
    setErr(null);
    setNotice(null);
    setSheetOpen(true);
  };

  const insertVariable = (token: string, field: 'reply_text' | 'dm_text' = 'reply_text') => {
    const text = draft[field] ?? '';
    patch(field, `${text}${text && !/\s$/.test(text) ? ' ' : ''}${token}`);
  };
  // Comment + DM: a public reply and a separate DM, each with its own timing.
  const splitDm = target === 'comments_dm';

  /**
   * The rule editor opens in place, under the rule's own row (or at the top of
   * the table for a new rule): form on the left, the live test chat beside it.
   * No overlay, so the table and activity stay where they were.
   */
  const editor = (
    <div ref={editorRef} role="region" aria-label={selected === 'new' ? t('newRule') : t('editRule')} className="scroll-mt-24 border-y border-line bg-paper/50 text-left">
            <header className="flex items-center gap-2 border-b border-line-soft px-5 py-3.5">
              <input
                autoFocus={selected === 'new'}
                className="min-w-0 flex-1 bg-transparent font-display text-xl font-extrabold tracking-tight outline-none placeholder:text-muted/50"
                value={draft.name}
                disabled={!canEdit}
                placeholder={t('namePh')}
                aria-label={t('ruleName')}
                onChange={(e) => patch('name', e.target.value)}
              />
              {dirty ? <Badge variant="accent">{t('unsaved')}</Badge> : null}
              {selected === 'new' ? <Badge variant="outline">{t('badgeNew')}</Badge> : null}
              <Button variant="ghost" className="!h-8 !w-8 !p-0" aria-label={t('close')} onClick={closeSheet}>
                <X className="h-4 w-4" />
              </Button>
            </header>

            <div className="grid lg:grid-cols-[minmax(0,1fr)_360px]">
              <div className="min-w-0 space-y-6 px-5 py-5">
              {/* 1 · trigger */}
              <Field label={t('step1')} hint={t('step1Hint')}>
                <SegmentedPills
                  ariaLabel={t('where')}
                  className="w-fit"
                  trackClassName="!h-8"
                  value={target}
                  onChange={(v) => {
                    if (!canEdit) return;
                    const next = v as RuleTarget;
                    setDraft((d) => {
                      const scope: AutoReplyScope = next === 'messages' ? 'messages' : 'comments';
                      const comment_action: CommentAction = next === 'comments_dm' ? 'both' : 'reply';
                      const ch = initialChannels.find((c) => c.id === d.channel_id);
                      const keep =
                        !!ch &&
                        ch.status === 'connected' &&
                        (next === 'messages'
                          ? providerCanReply('message', ch.provider)
                          : providerCanReply('comment', ch.provider) &&
                            (next !== 'comments_dm' || providerCanReply('message', ch.provider)));
                      return { ...d, scope, comment_action, channel_id: keep ? d.channel_id : null };
                    });
                    setDirty(true);
                    setNotice(null);
                  }}
                  options={(['messages', 'comments', 'comments_dm'] as RuleTarget[]).map((kind) => ({
                    value: kind,
                    disabled: !canEdit,
                    label: (
                      <span className="flex items-center gap-1.5">
                        {kind === 'messages' ? <Mail className="h-3.5 w-3.5" /> : <MessageCircle className="h-3.5 w-3.5" />}
                        {kind === 'comments' ? t('scopeComments') : kind === 'comments_dm' ? t('scopeCommentsDm') : t('scopeMessages')}
                      </span>
                    ),
                  }))}
                />
                <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={t('channel')}>
                  {scopeChannels.map((ch) => (
                    <ChannelChip key={ch.id} active={draft.channel_id === ch.id} disabled={!canEdit} onClick={() => patch('channel_id', ch.id)}>
                      <ChannelAvatar provider={ch.provider} avatar={channelAvatar(ch.metadata)} size={26} />
                      <span className="flex min-w-0 flex-col items-start text-left leading-tight">
                        <span className="max-w-[180px] truncate text-xs font-semibold">{ch.display_name || ch.handle || channelLabel(ch)}</span>
                        {ch.display_name && ch.handle ? (
                          <span className="max-w-[180px] truncate text-[10px] font-medium opacity-70">{ch.handle}</span>
                        ) : null}
                      </span>
                    </ChannelChip>
                  ))}
                </div>
                {scopeChannels.length === 0 ? (
                  <p className="mt-2 text-xs text-muted">
                    {target === 'messages' ? t('noChannelsDms') : target === 'comments_dm' ? t('noChannelsCommentsDm') : t('noChannelsComments')}{' '}
                    <Link href="/channels" className="font-bold underline">{t('connectOne')}</Link>
                  </p>
                ) : null}
              </Field>

              {/* 2 · keywords */}
              <Field label={t('triggerWords')} hint={t('step2Hint')}>
                <input
                  className="field"
                  value={draft.keywordsText}
                  disabled={!canEdit}
                  placeholder={t('keywordsPh')}
                  aria-label={t('triggerWords')}
                  onChange={(e) => patch('keywordsText', e.target.value)}
                />
                {keywordList.length ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {keywordList.map((k, i) => (
                      <span key={`${k}-${i}`} className="rounded-full bg-accent-soft px-2.5 py-1 text-xs font-bold text-accent-ink">
                        {k}
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <SegmentedPills
                    ariaLabel={t('allOrAny')}
                    size="sm"
                    trackClassName="!h-8"
                    value={draft.keyword_mode}
                    onChange={(v) => canEdit && patch('keyword_mode', v)}
                    options={[
                      { value: 'any' as const, label: t('anyWord'), disabled: !canEdit },
                      { value: 'all' as const, label: t('allWords'), disabled: !canEdit },
                    ]}
                  />
                  <SegmentedPills
                    ariaLabel={t('matching')}
                    size="sm"
                    trackClassName="!h-8"
                    value={draft.match_mode}
                    onChange={(v) => canEdit && patch('match_mode', v)}
                    options={MATCH_MODES.map((m) => ({ value: m.value, label: t(MATCH_LABEL[m.value]), title: t(`${MATCH_LABEL[m.value]}Hint`), disabled: !canEdit }))}
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-muted">{t(`${MATCH_LABEL[draft.match_mode]}Hint`)}</p>
              </Field>

              {/* 3 · reply */}
              <Field label={t('step3')} hint={t('step3Hint')}>
                {splitDm && (
                  <div className="mb-3">
                    <p className="mb-1.5 text-xs font-bold">{t('publicReplyLabel')}</p>
                    <p className="text-[11px] text-muted">{t('commentsDmHint')}</p>
                  </div>
                )}
                <div className="space-y-2">
                  {[draft.reply_text, ...(draft.reply_variants ?? [])].map((text, i) => (
                    <ResponseEditor
                      key={i}
                      label={String(i + 1)}
                      value={text}
                      disabled={!canEdit}
                      placeholder={t('responsePh')}
                      limit={responseLimit}
                      onChange={(value) => {
                        if (i === 0) patch('reply_text', value);
                        else patch('reply_variants', (draft.reply_variants ?? []).map((r, j) => (j === i - 1 ? value : r)));
                      }}
                      {...(i > 0 && canEdit ? { onRemove: () => patch('reply_variants', (draft.reply_variants ?? []).filter((_, j) => j !== i - 1)) } : {})}
                    />
                  ))}
                </div>
                {canEdit && (draft.reply_variants ?? []).length < MAX_EXTRA_RESPONSES && (
                  <button
                    type="button"
                    onClick={() => patch('reply_variants', [...(draft.reply_variants ?? []), ''])}
                    className="mt-2 inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-xs font-bold transition hover:border-ink"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('addResponse')}
                  </button>
                )}
                <p className="mt-1.5 text-[11px] text-muted">{t('responsesHint')}</p>
                <label className="mt-3 flex w-fit items-center gap-2 text-xs text-muted">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('waitPre')}
                  <input
                    type="number"
                    min={minDelay}
                    max={3600}
                    className="field !h-8 !w-24 !px-2 !py-0 !text-center !text-xs tabular-nums"
                    value={Math.max(draft.delay_seconds, minDelay)}
                    disabled={!canEdit}
                    onChange={(e) => patch('delay_seconds', Math.max(minDelay, Number(e.target.value)))}
                  />
                  {t('waitPost')}
                </label>
                {splitDm && (
                  <div className="mt-5">
                    <p className="mb-1.5 text-xs font-bold">{t('dmLabel')}</p>
                    <div className="space-y-2">
                      {[draft.dm_text ?? '', ...(draft.dm_variants ?? [])].map((text, i) => (
                        <ResponseEditor
                          key={i}
                          label={String(i + 1)}
                          value={text}
                          disabled={!canEdit}
                          placeholder={t('dmPh')}
                          limit={dmLimit}
                          onChange={(value) => {
                            if (i === 0) patch('dm_text', value);
                            else patch('dm_variants', (draft.dm_variants ?? []).map((r, j) => (j === i - 1 ? value : r)));
                          }}
                          {...(i > 0 && canEdit ? { onRemove: () => patch('dm_variants', (draft.dm_variants ?? []).filter((_, j) => j !== i - 1)) } : {})}
                        />
                      ))}
                    </div>
                    {canEdit && (draft.dm_variants ?? []).length < MAX_EXTRA_RESPONSES && (
                      <button
                        type="button"
                        onClick={() => patch('dm_variants', [...(draft.dm_variants ?? []), ''])}
                        className="mt-2 inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-xs font-bold transition hover:border-ink"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        {t('addResponse')}
                      </button>
                    )}
                    <p className="mt-1.5 text-[11px] text-muted">{t('responsesHint')}</p>
                    <p className="mt-3 text-[11px] text-muted">{t('dmSameWaitHint')}</p>
                  </div>
                )}
                {!paid ? (
                  <p className="mt-1.5 text-[11px] text-muted">
                    {t('freeDelayNote')}{' '}
                    <Link href="/billing" className="font-bold underline">{t('seePlans')}</Link>
                  </p>
                ) : null}
              </Field>

              {/* 4 · guardrails, folded: the defaults are sane and most rules never touch them. */}
              <details className="group border-t border-line-soft pt-5">
                <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 transition group-open:rotate-90" aria-hidden="true" />
                  <h3 className="text-[13px] font-semibold text-ink">{t('step4')}</h3>
                  <span className="min-w-0 truncate text-[11px] text-muted">
                    {fill(t('limitsSummary'), { day: draft.daily_cap, post: draft.per_post_cap, cool: draft.cooldown_minutes })}
                  </span>
                </summary>
                <div className="pt-4">
                  <p className="mb-3 text-[11px] text-muted">{t('step4Hint')}</p>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField label={t('maxAge')} suffix={t('unitMin')} value={draft.max_age_minutes} min={1} max={10080} disabled={!canEdit} onChange={(v) => patch('max_age_minutes', v)} />
                    <NumberField label={t('dailyCap')} suffix={t('unitReplies')} value={draft.daily_cap} min={1} max={1000} disabled={!canEdit} onChange={(v) => patch('daily_cap', v)} />
                    <NumberField label={t('perPost')} suffix={t('unitReplies')} value={draft.per_post_cap} min={1} max={500} disabled={!canEdit} onChange={(v) => patch('per_post_cap', v)} />
                    <NumberField label={t('cooldown')} suffix={t('unitMin')} value={draft.cooldown_minutes} min={0} max={43200} disabled={!canEdit} onChange={(v) => patch('cooldown_minutes', v)} />
                  </div>
                  <label className="mt-4 block">
                    <span className="mb-1 flex items-center gap-1.5 text-xs font-bold">
                      <Hand className="h-3.5 w-3.5" aria-hidden="true" /> {t('escalate')}
                    </span>
                    <input
                      className="field"
                      value={draft.escalateText}
                      disabled={!canEdit}
                      placeholder={t('escalatePh')}
                      onChange={(e) => patch('escalateText', e.target.value)}
                    />
                  </label>
                  <div className="mt-4 divide-y divide-line-soft rounded-2xl border border-line-soft">
                    <ToggleRow block label={t('firstOnly')} on={draft.first_reply_only} disabled={!canEdit} onToggle={() => patch('first_reply_only', !draft.first_reply_only)} />
                  </div>
                </div>
              </details>
              {/* Outside the folded limits: a rule left in test mode sends nothing. */}
              <div className="rounded-2xl border border-line-soft">
                <ToggleRow block label={t('dryRunRule')} on={draft.dry_run} disabled={!canEdit} onToggle={() => patch('dry_run', !draft.dry_run)} />
              </div>
              <p className="text-[11px] leading-relaxed text-muted">{t('sendNote')}</p>
              </div>
              <aside className="min-w-0 border-t border-line-soft p-5 lg:border-t-0 lg:border-l">
                <div className="lg:sticky lg:top-24">
              {/* Try it first: the preview answers "what will this say?" before the form asks anything. */}
              <div>
                <div className="flex items-center gap-2 px-1 pb-2.5">
                  <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                  <h3 className="text-[13px] font-semibold text-ink">{t('tryIt')}</h3>
                  <span className="text-[11px] text-muted">{t('tryItSub')}</span>
                </div>
                <ChatPreview
                  name={testName || t('someone')}
                  body={testBody}
                  reply={testMatch && !testEscalated ? testReply : ''}
                  provider={testProvider}
                  state={testEscalated ? 'escalate' : testMatch ? 'match' : 'none'}
                  overLimit={testOverLimit ? fill(t('overLimit'), { n: testReply.length, max: responseLimit }) : null}
                />
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <input
                    className="field col-span-2 !py-2 !text-sm"
                    aria-label={t('incoming')}
                    placeholder={t('incoming')}
                    value={testBody}
                    onChange={(e) => setTestBody(e.target.value)}
                  />
                  <input
                    className="field !py-2 !text-sm"
                    aria-label={t('from')}
                    value={testName}
                    onChange={(e) => setTestName(e.target.value)}
                  />
                  <select className="field !py-2 !text-sm" aria-label={t('on')} value={testChannel} onChange={(e) => setTestChannel(e.target.value)}>
                    <option value="">{t('shortestLimit')}</option>
                    {initialChannels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {channelLabel(ch)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

                </div>
              </aside>
            </div>
            <footer className="border-t border-line px-5 py-3">
              {err ? <ErrorBox text={err} className="mb-3" /> : null}
              <div className="flex items-center gap-2">
                {current ? (
                  <Button
                    variant="ghost"
                    className="!h-9 !w-9 !p-0"
                    aria-label={t('deleteRule')}
                    disabled={!canEdit || busy}
                    onClick={() => remove(current)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : null}
                <span className="flex-1" />
                {selected !== 'new' && dirty ? (
                  <Button variant="ghost" onClick={() => current && selectRule(current)} disabled={busy}>
                    <RotateCcw className="h-3.5 w-3.5" /> {t('reset')}
                  </Button>
                ) : (
                  <Button variant="ghost" onClick={closeSheet}>
                    {t('cancel')}
                  </Button>
                )}
                <Button variant="primary" disabled={!canEdit || busy} onClick={save}>
                  {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {selected === 'new' ? t('createRule') : t('saveChanges')}
                </Button>
              </div>
            </footer>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* One status line: state on the left, the two master switches on the right. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-y border-line-soft py-3">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <span
            className={`h-1.5 w-1.5 rounded-full ${settings.paused ? 'bg-[#D9534F]' : 'bg-[#4caf50]'}`}
            aria-hidden="true"
          />
          {settings.paused ? t('statusPaused') : settings.dry_run ? t('statusLiveLog') : t('statusLive')}
        </span>
        {!canEdit ? <Badge variant="outline">{t('readOnly')}</Badge> : null}
        <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2">
          <ToggleRow
            label={t('repliesOn')}
            on={!settings.paused}
            disabled={!canEdit || busy}
            onToggle={() => saveSettings({ paused: !settings.paused })}
          />
          <ToggleRow
            label={t('dryRunAll')}
            on={settings.dry_run}
            disabled={!canEdit || busy}
            onToggle={() => saveSettings({ dry_run: !settings.dry_run })}
          />
        </div>
      </div>

      {err && !sheetOpen ? <ErrorBox text={err} /> : null}
      {notice ? (
        <div role="status" className="flex items-start gap-3 rounded-2xl bg-[#EDF3EC] px-4 py-3 text-sm font-semibold text-[#346538] dark:bg-[#1c2b21] dark:text-[#8fd0a0]">
          <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      ) : null}

      {/* ------------------------------------------------- rules table --- */}
      <section aria-label={t('rules')}>
        <div className="flex items-center justify-between gap-3 pb-3">
          <h2 className="text-[15px] font-extrabold tracking-tight">
            {t('rules')} <span className="font-semibold text-muted tabular-nums">{rules.length}</span>
          </h2>
          <Button className="!h-8 !px-3 !py-0 !text-xs" variant="primary" disabled={!canEdit || atFreeLimit} onClick={startNew}>
            <Plus className="h-3.5 w-3.5" /> {t('newRule')}
          </Button>
        </div>

        {!paid ? (
          <p className="pb-3 text-xs text-muted">
            {fill(t('freeNote'), {
              rules: FREE_AUTO_REPLY.rules,
              day: dailyReplies === null ? 'unlimited' : dailyReplies.toLocaleString(),
              min: FREE_AUTO_REPLY.minDelaySeconds / 60,
              paidDay: AUTO_REPLY_LIMITS.solo.dailyReplies.toLocaleString(),
            })}{' '}
            <Link href="/billing" className="font-bold underline">{t('seePlans')}</Link>
          </p>
        ) : null}

        <div className="overflow-hidden rounded-2xl border border-line bg-card">
          {sheetOpen && selected === 'new' ? editor : null}
          {rules.length ? (
            <table className="w-full table-fixed text-left text-sm">
              <thead className="border-b border-line bg-surface/50 text-[11px] font-semibold text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-semibold">{t('colRule')}</th>
                  <th scope="col" className="hidden px-4 py-2.5 font-semibold md:table-cell">{t('triggerWords')}</th>
                  <th scope="col" className="hidden w-[22%] px-4 py-2.5 font-semibold lg:table-cell">{t('colWhere')}</th>
                  <th scope="col" className="hidden w-[16%] px-4 py-2.5 font-semibold sm:table-cell">{t('colLast')}</th>
                  <th scope="col" className="w-[72px] px-4 py-2.5 text-right font-semibold">{t('colOn')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-soft">
                {rules.map((rule) => {
                  const ch = channelById(rule.channel_id);
                  const kindLabel =
                    rule.scope === 'messages'
                      ? t('scopeMessages')
                      : targetOf(rule) === 'comments_dm'
                        ? t('scopeCommentsDm')
                        : t('scopeComments');
                  const where = `${kindLabel} · ${ch ? channelLabel(ch) : t('allChannels')}`;
                  const last = lastSent.get(rule.id);
                  const active = sheetOpen && selected === rule.id;
                  return (
                    <Fragment key={rule.id}>
                    <tr
                      onClick={() => (active ? closeSheet() : selectRule(rule))}
                      className={`cursor-pointer transition ${active ? 'bg-surface' : 'hover:bg-surface/60'} ${rule.enabled ? '' : 'text-muted'}`}
                    >
                      <td className="px-4 py-3 align-top">
                        <button
                          type="button"
                          aria-expanded={active}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (active) closeSheet();
                            else selectRule(rule);
                          }}
                          className="flex min-w-0 max-w-full items-center gap-2 text-left font-semibold text-ink outline-none focus-visible:underline"
                        >
                          {rule.scope !== 'messages' ? (
                            <MessageCircle className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                          ) : (
                            <Mail className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                          )}
                          <span className="truncate">{rule.name}</span>
                        </button>
                        {rule.dry_run || settings.dry_run ? (
                          <Badge variant="accent" className="mt-1 ml-[22px]">{t('testModeOn')}</Badge>
                        ) : null}
                        {/* Narrow screens drop the middle columns; their facts move under the name. */}
                        <span className="mt-1 block truncate pl-[22px] text-[11px] text-muted md:hidden">
                          {rule.keywords.slice(0, 3).join(' · ')}
                          <span className="lg:hidden">{rule.keywords.length ? ' · ' : ''}{where}</span>
                        </span>
                      </td>
                      <td className="hidden px-4 py-3 align-top md:table-cell">
                        <span className="flex min-w-0 flex-wrap gap-1">
                          {rule.keywords.slice(0, 4).map((k) => (
                            <span key={k} className="max-w-full truncate rounded-md bg-surface px-1.5 py-0.5 font-mono text-[11px] text-soft">
                              {k}
                            </span>
                          ))}
                          {rule.keywords.length > 4 ? (
                            <span className="px-1 py-0.5 text-[11px] text-muted">+{rule.keywords.length - 4}</span>
                          ) : null}
                        </span>
                      </td>
                      <td className="hidden truncate px-4 py-3 align-top text-xs text-soft lg:table-cell" title={where}>
                        {where}
                      </td>
                      <td className="hidden px-4 py-3 align-top text-xs sm:table-cell">
                        {rule.dry_run ? (
                          <span className="text-muted">{t('dryRun')}</span>
                        ) : last ? (
                          <time dateTime={last} className="tabular-nums text-soft">{stamp(last)}</time>
                        ) : (
                          <span className="text-faint">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top" onClick={(e) => e.stopPropagation()}>
                        <Switch
                          on={rule.enabled}
                          disabled={!canEdit || busy}
                          label={fill(t(rule.enabled ? 'disableRule' : 'enableRule'), { name: rule.name })}
                          onToggle={() => toggle(rule, 'enabled')}
                        />
                      </td>
                    </tr>
                    {active ? (
                      <tr>
                        <td colSpan={5} className="p-0">
                          {editor}
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          ) : sheetOpen ? null : (
            <p className="px-4 py-8 text-center text-sm text-muted">{t('noRules')}</p>
          )}

          {canEdit && rules.length < 2 ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-line-soft px-4 py-3">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> {t('templatesTitle')}
              </span>
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  title={t(tpl.keywords)}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-line px-2.5 text-xs font-medium text-soft transition hover:bg-surface hover:text-ink"
                >
                  {t(tpl.name)}
                  <ChevronRight className="h-3 w-3" aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </section>

      {/* -------------------------------------------------- activity --- */}
      <section aria-label={t('activity')}>
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-extrabold tracking-tight">{t('activity')}</h2>
            <span className="hidden text-xs text-muted sm:inline">{t('activitySub')}</span>
          </div>
          <div className="flex items-center gap-2">
            <SegmentedPills
              ariaLabel={t('filterActivity')}
              size="sm"
              trackClassName="!h-8"
              value={eventFilter}
              onChange={setEventFilter}
              options={[
                { value: 'all' as const, label: fill(t('fAll'), { n: events.length }) },
                { value: 'sent' as const, label: fill(t('fSent'), { n: counts.sent }) },
                { value: 'queued' as const, label: fill(t('fQueued'), { n: counts.queued }) },
                { value: 'skipped' as const, label: fill(t('fSkipped'), { n: counts.skipped }) },
                { value: 'failed' as const, label: fill(t('fFailed'), { n: counts.failed }) },
              ]}
            />
            <Button variant="ghost" className="!h-8 !w-8 !p-0" aria-label={t('refreshActivity')} onClick={refreshEvents} disabled={busy}>
              <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>
        {visibleEvents.length ? (
          <ul className="divide-y divide-line-soft overflow-hidden rounded-2xl border border-line bg-card">
            {visibleEvents.map((event) => {
              const ch = channelById(event.channel_id);
              return (
                <li key={event.id} className="flex gap-3 px-4 py-3">
                  <span className="mt-0.5 shrink-0">
                    {ch ? (
                      <ChannelAvatar provider={ch.provider} avatar={channelAvatar(ch.metadata)} size={28} />
                    ) : (
                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-surface">
                        {event.target_kind === 'comment' ? <MessageCircle className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
                      </span>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="font-bold">{ruleName(event.rule_id)}</span>
                      <span className="text-muted">
                        {event.target_kind === 'comment' ? t('kindComment') : t('kindDm')}
                        {ch ? ` · ${channelLabel(ch)}` : ''}
                      </span>
                      <Badge variant={statusTone(event.status)}>{t(`status_${event.status}`)}</Badge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-sm text-soft">“{event.target_preview || '—'}”</p>
                    {event.reply_text ? (
                      <p className="mt-1 flex items-start gap-1.5 text-xs text-muted">
                        <CornerDownRight className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="line-clamp-2">{event.reply_text}</span>
                      </p>
                    ) : null}
                    {event.reason ? <p className="mt-1 text-[11px] italic text-muted">{event.reason}</p> : null}
                  </div>
                  <time className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-muted" dateTime={event.created_at}>
                    {stamp(event.created_at)}
                  </time>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center rounded-2xl border border-line py-12 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-surface">
              <Activity className="h-5 w-5" aria-hidden="true" />
            </span>
            <p className="mt-3 text-sm font-bold">{events.length ? t('emptyFilter') : t('emptyActivity')}</p>
            <p className="mt-1 max-w-sm text-xs text-muted">{t('emptyActivitySub')}</p>
          </div>
        )}
      </section>

    </div>
  );
}

type EventFilter = 'all' | 'sent' | 'queued' | 'skipped' | 'failed';

const VARIABLES = ['{{name}}', '{{first_name}}', '{{platform}}', '{{text}}'];

/** Template fields are dictionary keys. */
const TEMPLATES: { name: string; keywords: string; reply: string; scope: AutoReplyScope }[] = [
  { name: 'tplPriceName', keywords: 'tplPriceKeywords', reply: 'tplPriceReply', scope: 'comments' },
  { name: 'tplLinkName', keywords: 'tplLinkKeywords', reply: 'tplLinkReply', scope: 'comments' },
  { name: 'tplWelcomeName', keywords: 'tplWelcomeKeywords', reply: 'tplWelcomeReply', scope: 'messages' },
];

/** MATCH_MODES value → dictionary key (the hint is the same key + `Hint`). */
const MATCH_LABEL: Record<MatchMode, string> = { word: 'matchWord', contains: 'matchContains', exact: 'matchExact' };

function ErrorBox({ text, className = '' }: { text: string; className?: string }) {
  return (
    <div
      role="alert"
      className={`flex items-start gap-3 rounded-2xl bg-[#FDEBEC] px-4 py-3 text-sm font-semibold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8] ${className}`}
    >
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-line-soft pt-5 first:border-t-0 first:pt-0">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 className="text-[13px] font-semibold text-ink">{label}</h3>
        <span className="text-[11px] text-muted">{hint}</span>
      </div>
      {children}
    </section>
  );
}

/** One response box: its own textarea, variable tags inserted at the cursor. */
function ResponseEditor({
  label, value, onChange, disabled, placeholder, limit, onRemove,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder: string;
  limit: number;
  onRemove?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      const node = ref.current;
      if (!node) return;
      node.focus();
      const at = start + token.length;
      node.setSelectionRange(at, at);
    });
  };
  const over = value.length > limit;
  return (
    <div className="flex items-start gap-2">
      <span className="mt-2.5 w-5 shrink-0 text-right text-[11px] font-bold tabular-nums text-muted">{label}</span>
      <div className="min-w-0 flex-1 rounded-2xl border border-line bg-paper focus-within:border-ink">
        <textarea
          ref={ref}
          className="block min-h-[84px] w-full resize-y rounded-t-2xl bg-transparent px-4 py-3 text-sm outline-none disabled:opacity-60"
          value={value}
          disabled={disabled}
          aria-label={'Response ' + label}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-3 py-2">
          <div className="flex flex-wrap gap-1">
            {VARIABLES.map((v) => (
              <button
                key={v}
                type="button"
                disabled={disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(v)}
                className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-[11px] text-soft transition hover:bg-line disabled:opacity-50"
              >
                {v}
              </button>
            ))}
          </div>
          <span className={over ? 'text-[11px] font-semibold tabular-nums text-[#9F2F2D] dark:text-[#f2a8a8]' : 'text-[11px] font-semibold tabular-nums text-muted'}>
            {value.length} / {limit}
          </span>
        </div>
      </div>
      {onRemove ? (
        <button
          type="button"
          aria-label="Remove response"
          title="Remove response"
          onClick={onRemove}
          className="mt-2 grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : (
        <span className="w-8 shrink-0" />
      )}
    </div>
  );
}

function ChannelChip({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium transition disabled:opacity-60 ${
        active ? 'border-ink bg-ink text-bone' : 'border-line text-soft hover:bg-surface hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function Switch({
  on,
  disabled,
  label,
  onToggle,
}: {
  on: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-accent' : 'bg-line'}`}
    >
      <span className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-[2px]'}`} />
    </button>
  );
}

function ToggleRow({
  label,
  on,
  disabled,
  block,
  onToggle,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  block?: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`flex items-center gap-3 ${block ? 'justify-between px-4 py-3' : ''}`}>
      <span className={block ? 'text-sm' : 'text-xs font-semibold'}>{label}</span>
      <Switch on={on} disabled={disabled} label={label} onToggle={onToggle} />
    </div>
  );
}

function ChatPreview({
  name,
  body,
  reply,
  provider,
  state,
  overLimit,
}: {
  name: string;
  body: string;
  reply: string;
  provider: string;
  state: 'match' | 'escalate' | 'none';
  overLimit?: string | null;
}) {
  const t = useT(automationMessages);
  return (
    <div className="rounded-2xl border border-line-soft bg-card p-4">
      <div className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-xs font-bold uppercase">
          {name.slice(0, 1)}
        </span>
        <div className="min-w-0">
          <span className="flex items-center gap-1.5 text-[11px] font-bold">
            {name}
            <BrandIcon provider={provider as BrandProvider} className="h-3.5 w-3.5" />
          </span>
          <p className="mt-1 w-fit max-w-full break-words rounded-2xl rounded-tl-md bg-surface px-3 py-2 text-sm">
            {body || '…'}
          </p>
        </div>
      </div>

      <div className="my-3 flex items-center gap-2 text-[11px] font-bold">
        <span className="h-px flex-1 bg-line-soft" aria-hidden="true" />
        {state === 'escalate' ? (
          <span className="flex items-center gap-1 text-[#9F2F2D] dark:text-[#f2a8a8]">
            <Hand className="h-3.5 w-3.5" aria-hidden="true" /> {t('escalated')}
          </span>
        ) : state === 'match' ? (
          <span className="flex items-center gap-1 text-[#346538] dark:text-[#8fd0a0]">
            <Check className="h-3.5 w-3.5" aria-hidden="true" /> {t('matched')}
          </span>
        ) : (
          <span className="text-muted">{t('noMatch')}</span>
        )}
        <span className="h-px flex-1 bg-line-soft" aria-hidden="true" />
      </div>

      {reply ? (
        <div className="flex justify-end">
          <p className="max-w-[90%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-md bg-accent/15 px-3 py-2 text-sm text-ink">
            {reply}
          </p>
        </div>
      ) : null}
      {overLimit ? <p className="mt-2 text-right text-[11px] font-semibold text-[#9F2F2D] dark:text-[#f2a8a8]">{overLimit}</p> : null}
    </div>
  );
}

function NumberField({
  label,
  suffix,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  suffix: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block">
      <span className="block text-[11px] text-muted">{label}</span>
      <span className="mt-1 flex h-10 items-center gap-1.5 rounded-xl border border-line bg-paper px-3 focus-within:border-ink">
        <input
          type="number"
          className="w-full min-w-0 bg-transparent text-sm font-semibold tabular-nums outline-none"
          min={min}
          max={max}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span className="shrink-0 text-[11px] text-muted">{suffix}</span>
      </span>
    </label>
  );
}
