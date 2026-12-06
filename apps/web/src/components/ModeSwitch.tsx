'use client';

import { Link2, Send } from '@/components/icons';
import { useMessages } from '@/lib/i18n/client';
import type { AppMode } from '@/lib/appMode';
import { useAppMode } from './useAppMode';

/**
 * The masthead's Social media / Profile link switch (lib/appMode). Two
 * equal segments; the lit one is the mode the rail is showing. On a phone
 * the words drop and the two icons carry it (each still names itself).
 */
export default function ModeSwitch({ initial }: { initial: AppMode }) {
  const t = useMessages();
  const { mode, choose } = useAppMode(initial);
  const options: { value: AppMode; label: string; icon: React.ReactNode }[] = [
    { value: 'social', label: t('modeSocial'), icon: <Send className="h-3.5 w-3.5" aria-hidden="true" /> },
    { value: 'link', label: t('modeLink'), icon: <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> },
  ];
  return (
    <div role="radiogroup" aria-label={t('modeLabel')} className="grid h-9 shrink-0 grid-cols-2 items-center rounded-full border border-line bg-paper-dim p-0.5" data-tour="mode-switch">
      {options.map((o) => {
        const on = mode === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.label}
            onClick={() => { if (!on) choose(o.value); }}
            className={`flex h-full min-w-9 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs sm:px-3 font-bold transition ${on ? 'bg-card text-ink shadow-[0_1px_4px_rgba(28,26,20,0.14)]' : 'text-muted hover:text-ink'}`}
          >
            {o.icon}
            <span className="hidden sm:inline">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
