'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@/components/AiPromptBits';
import { readBankChoice, writeBankChoice, type Bank, type BankChoice } from '@/lib/contentBank';
import { useMessages } from '@/lib/i18n/client';

/** The AI panels' bank choice, remembered per device. */
export function useBankChoice(): [BankChoice, (c: BankChoice) => void] {
  const [choice, setChoice] = useState<BankChoice>({ on: true, bankId: null });
  useEffect(() => setChoice(readBankChoice()), []);
  const set = (c: BankChoice) => {
    writeBankChoice(c);
    setChoice(c);
  };
  return [choice, set];
}

/** Banks of the account's active workspace (profiles.active_workspace_id, shared by web and phone). */
async function activeBanks(): Promise<Bank[]> {
  const { createClient } = await import('@/lib/supabase/client');
  const sb = createClient();
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return [];
  const { data: prof } = await sb.from('profiles').select('active_workspace_id').eq('id', u.user.id).maybeSingle();
  const ws = (prof as { active_workspace_id?: string | null } | null)?.active_workspace_id;
  if (!ws) return [];
  const { data } = await sb
    .from('content_banks')
    .select('id,name,is_default,created_at')
    .eq('workspace_id', ws)
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true });
  return (data ?? []) as Bank[];
}

/**
 * "Use my content bank" switch, plus a bank picker when the workspace has
 * more than one. Lives in the AI panels' options menu.
 */
export default function AiBankPicker({ choice, onChange }: { choice: BankChoice; onChange: (c: BankChoice) => void }) {
  const t = useMessages();
  const [banks, setBanks] = useState<Bank[]>([]);
  useEffect(() => {
    void activeBanks().then(setBanks).catch(() => setBanks([]));
  }, []);
  // A remembered bank that no longer exists falls back to the default.
  const bankId = choice.on && choice.bankId && banks.some((b) => b.id === choice.bankId) ? choice.bankId : '';

  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-semibold">{t('bankUseSwitch')}</span>
        <Switch
          on={choice.on}
          onToggle={() => onChange(choice.on ? { on: false } : { on: true, bankId: null })}
          label={t('bankUseSwitch')}
        />
      </div>
      {choice.on && banks.length > 1 ? (
        <select
          aria-label={t('bankWhich')}
          value={bankId}
          onChange={(e) => onChange({ on: true, bankId: e.target.value || null })}
          className="field mt-1 !py-1.5 !text-xs"
        >
          {banks.map((b) => (
            <option key={b.id} value={b.is_default ? '' : b.id}>
              {b.is_default ? `${b.name} (${t('bankDefault')})` : b.name}
            </option>
          ))}
        </select>
      ) : null}
      <a href="/post-bank" className="mt-0.5 block text-xs font-semibold text-soft underline-offset-2 hover:underline">
        {t('bankManageLink')}
      </a>
    </div>
  );
}
