'use client';

/** Every way to narrow the Leads page, behind one button (p378). Picks count right away. */

import type { ReactNode } from 'react';
import CrmDialog from '@/components/crm/CrmDialog';
import { STAGES } from '@/lib/customerCards';
import { BANDS, CHAT_FILTERS, PROMO_FILTERS, sameRules, type CrmGroup, type Rules } from '@/lib/leads';

const pill = (on: boolean) => `max-w-full truncate rounded-full border px-3.5 py-2 text-xs font-bold transition ${on ? 'border-accent bg-accent-soft text-ink' : 'border-line text-soft hover:border-ink hover:text-ink'}`;

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4" role="group" aria-label={title}>
      <p className="mb-2 text-xs font-bold text-soft">{title}</p>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </section>
  );
}

export default function LeadFilter({ rules, tags, groups, leads, promotions, byHeat, describe, onRules, onGroup, onSort, onSave, onClose }: {
  rules: Rules;
  tags: string[];
  groups: CrmGroup[];
  /** Heat, groups and promotions (p374) are open to this person. */
  leads: boolean;
  /** There is a WhatsApp number to send promotions from. */
  promotions: boolean;
  byHeat: boolean;
  describe: (r: Rules) => string;
  onRules: (r: Rules) => void;
  onGroup: (g: CrmGroup) => void;
  onSort: (byHeat: boolean) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const flip = <T extends string>(list: T[] | undefined, v: T): T[] => (list?.includes(v) ? list.filter((x) => x !== v) : [...(list ?? []), v]);
  const picked = Object.keys(rules).length > 0;
  const saved = groups.some((g) => sameRules(g.rules, rules));
  return (
    <CrmDialog
      title="Filter"
      wide
      onClose={onClose}
      onSubmit={onClose}
      foot={
        <>
          {picked ? <button type="button" onClick={() => onRules({})} className="btn btn-ghost">Clear</button> : null}
          {leads && picked && !saved ? <button type="button" onClick={onSave} className="btn btn-ghost">Save as group</button> : null}
          <button type="submit" className="btn btn-bolt ml-auto min-w-24">Done</button>
        </>
      }
    >
      <div className="-mx-1 max-h-[65dvh] overflow-y-auto px-1">
        {leads && groups.length ? (
          <Part title="Your groups">
            {groups.map((g) => <button key={g.id} type="button" title={describe(g.rules)} aria-pressed={sameRules(g.rules, rules)} onClick={() => onGroup(g)} className={pill(sameRules(g.rules, rules))}>{g.name}</button>)}
          </Part>
        ) : null}
        {leads ? (
          <Part title="How close to buying">
            {[...BANDS].reverse().map((b) => <button key={b.value} type="button" aria-pressed={!!rules.heat?.includes(b.value)} onClick={() => onRules({ ...rules, heat: flip(rules.heat, b.value) })} className={pill(!!rules.heat?.includes(b.value))}>{b.label}</button>)}
            <button type="button" aria-pressed={!!rules.heat?.includes('none')} onClick={() => onRules({ ...rules, heat: flip(rules.heat, 'none') })} className={pill(!!rules.heat?.includes('none'))}>Not set</button>
          </Part>
        ) : null}
        <Part title="Stage">
          {STAGES.map((x) => <button key={x.value} type="button" aria-pressed={!!rules.stage?.includes(x.value)} onClick={() => onRules({ ...rules, stage: flip(rules.stage, x.value) })} className={pill(!!rules.stage?.includes(x.value))}>{x.label}</button>)}
        </Part>
        {tags.length ? (
          <Part title="Tags">
            {tags.map((t) => <button key={t} type="button" aria-pressed={!!rules.tags?.includes(t)} onClick={() => onRules({ ...rules, tags: flip(rules.tags, t) })} className={pill(!!rules.tags?.includes(t))}>{t}</button>)}
          </Part>
        ) : null}
        {leads ? (
          <>
            <Part title="Last wrote">
              {CHAT_FILTERS.map((c) => <button key={c.value} type="button" aria-pressed={rules.chat === c.value} onClick={() => onRules({ ...rules, chat: rules.chat === c.value ? undefined : c.value })} className={pill(rules.chat === c.value)}>{c.label}</button>)}
            </Part>
            {promotions ? (
              <Part title="Promotions on WhatsApp">
                {PROMO_FILTERS.map((p) => <button key={p.value} type="button" aria-pressed={rules.promo === p.value} onClick={() => onRules({ ...rules, promo: rules.promo === p.value ? undefined : p.value })} className={pill(rules.promo === p.value)}>{p.label}</button>)}
              </Part>
            ) : null}
            <Part title="Who comes first">
              <button type="button" aria-pressed={!byHeat} onClick={() => onSort(false)} className={pill(!byHeat)}>Newest message</button>
              <button type="button" aria-pressed={byHeat} onClick={() => onSort(true)} className={pill(byHeat)}>Hottest</button>
            </Part>
          </>
        ) : null}
      </div>
    </CrmDialog>
  );
}
