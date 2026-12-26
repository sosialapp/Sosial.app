'use client';

import { useCallback, useState } from 'react';
import type { AutoReplyRule, AutoReplySettings, RuleValues } from '@/lib/autoReply';
import { flowMessages } from '@/lib/i18n/flow';
import { useT } from '@/lib/i18n/client';

/** The workspace's flows and what can be done to them (Auto-replies, Zap). */
export function useFlows(initialRules: AutoReplyRule[], initialSettings: AutoReplySettings) {
  const t = useT(flowMessages);
  const [rules, setRules] = useState(initialRules);
  const [settings, setSettings] = useState(initialSettings);
  const [err, setErr] = useState<string | null>(null);

  const call = useCallback(
    async <T,>(url: string, method: string, body: unknown): Promise<{ data?: T; error?: string }> => {
      try {
        const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = (await res.json().catch(() => ({}))) as T & { error?: string };
        return res.ok ? { data: json } : { error: json.error || t('failed') };
      } catch {
        return { error: t('failed') };
      }
    },
    [t],
  );

  /** Put a saved rule in the list, where the server would. */
  const put = useCallback((rule: AutoReplyRule) => {
    setRules((list) => {
      const known = list.some((r) => r.id === rule.id);
      const next = known ? list.map((r) => (r.id === rule.id ? rule : r)) : [...list, rule];
      return next.sort((a, b) => b.priority - a.priority);
    });
  }, []);

  /** Returns what went wrong, or null. */
  const save = useCallback(
    async (id: string | null, values: RuleValues): Promise<string | null> => {
      const r = await call<{ rule?: AutoReplyRule }>('/api/automations', id ? 'PATCH' : 'POST', id ? { ...values, id } : values);
      if (!r.data?.rule) return r.error ?? t('failed');
      put(r.data.rule);
      return null;
    },
    [call, put, t],
  );

  /** On means really on: a rule that was only testing goes live with it. */
  const setOn = useCallback(
    async (rule: AutoReplyRule, on: boolean) => {
      setErr(null);
      put({ ...rule, enabled: on, dry_run: on ? false : rule.dry_run });
      const r = await call<{ rule?: AutoReplyRule }>('/api/automations', 'PATCH', { id: rule.id, patch: true, enabled: on, ...(on ? { dry_run: false } : {}) });
      put(r.data?.rule ?? rule);
      if (!r.data?.rule) setErr(r.error ?? t('failed'));
    },
    [call, put, t],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      setErr(null);
      const r = await call('/api/automations', 'DELETE', { id });
      if (r.error) {
        setErr(r.error);
        return false;
      }
      setRules((list) => list.filter((x) => x.id !== id));
      return true;
    },
    [call],
  );

  const saveSettings = useCallback(
    async (patch: Partial<Pick<AutoReplySettings, 'paused' | 'dry_run'>>) => {
      setErr(null);
      const r = await call<{ settings?: AutoReplySettings }>('/api/automations/settings', 'PATCH', patch);
      if (r.data?.settings) setSettings(r.data.settings);
      else setErr(r.error ?? t('failed'));
    },
    [call, t],
  );

  return { rules, settings, err, setErr, put, save, setOn, remove, saveSettings };
}

export type Flows = ReturnType<typeof useFlows>;
