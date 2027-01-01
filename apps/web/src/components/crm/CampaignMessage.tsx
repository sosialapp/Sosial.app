'use client';

/** The words of a campaign: a template with its blanks (p376), and a follow-up around it (p377). */

import { Trash2 } from '@/components/icons';
import { fieldLabel, fieldText } from '@/components/crm/CrmDialog';
import SegmentedPills from '@/components/ui/segmented-pills';
import { dayWords, firstValues, FOLLOW_WHO, lacksStop, nameBlank, readNameBlank, type FollowForm, type FollowWho } from '@/lib/campaigns';
import { CATEGORY_NAMES, type Template } from '@/lib/templates';
import { fieldsOf, languageName, titleOf } from '@/lib/whatsappTemplates';

export function TemplateFields({ id, templates, templateId, values, onChange }: {
  /** Its fields must not share ids with another one on the page. */
  id: string;
  templates: Template[];
  templateId: string | null;
  values: Record<string, string>;
  /** `picked`: another template was chosen. */
  onChange: (v: { templateId: string | null; values: Record<string, string> }, picked?: Template) => void;
}) {
  const t = templates.find((x) => x.id === templateId) ?? null;
  return (
    <>
      <label className="block">
        <span className={fieldLabel}>Template</span>
        <select value={t?.id ?? ''} onChange={(e) => {
          const x = templates.find((y) => y.id === e.target.value);
          onChange({ templateId: x?.id ?? null, values: x ? firstValues(x) : {} }, x);
        }} className={fieldText}>
          <option value="" disabled>Pick one</option>
          {templates.map((x) => <option key={x.id} value={x.id}>{titleOf(x.name)} ({CATEGORY_NAMES[x.category]}, {languageName(x.language)})</option>)}
        </select>
      </label>
      {t ? fieldsOf(t).map((f) => {
        const other = readNameBlank(values[f.key]);
        const put = (v: string) => onChange({ templateId, values: { ...values, [f.key]: v } });
        const at = `${id}-${f.key}`;
        return (
          <div key={f.key}>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={at} className="text-xs font-bold text-soft">{f.label}</label>
              {/^[hb]:/.test(f.key) ? <SegmentedPills size="sm" ariaLabel={`What goes in ${f.label}`} value={other === null ? 'same' : 'name'} onChange={(v) => put(v === 'name' ? nameBlank('there') : '')} options={[{ value: 'same' as const, label: 'Same for all' }, { value: 'name' as const, label: 'First name' }]} /> : null}
            </div>
            {other === null
              ? <input id={at} value={values[f.key] ?? ''} onChange={(e) => put(e.target.value)} maxLength={500} placeholder={f.example ? `For example ${f.example}` : ''} className={fieldText} />
              : (
                <>
                  <input id={at} value={other} onChange={(e) => put(nameBlank(e.target.value))} maxLength={60} placeholder="there" aria-describedby={`${at}-d`} className={fieldText} />
                  <p id={`${at}-d`} className="mt-1 text-xs text-muted">Everyone sees their own first name. This word is for people whose name you do not know.</p>
                </>
              )}
          </div>
        );
      }) : null}
      {t && lacksStop(t) ? <p className="rounded-2xl bg-surface px-4 py-3 text-xs text-soft">This promotion has no way to say stop. People who are annoyed report your number instead, and Meta then lowers your limit. A template with a stop button is safer.</p> : null}
    </>
  );
}

/** Who, how many days after their first message, and which words. */
export function FollowFields({ value, templates, taken, onChange }: {
  value: FollowForm;
  templates: Template[];
  /** Days other follow-ups already use. */
  taken: number[];
  onChange: (v: FollowForm) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={fieldLabel}>Goes to people who</span>
          <select value={value.who} onChange={(e) => onChange({ ...value, who: e.target.value as FollowWho })} className={fieldText}>
            {FOLLOW_WHO.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={fieldLabel}>How long after the first message</span>
          <select value={value.days} onChange={(e) => onChange({ ...value, days: Number(e.target.value) })} className={fieldText}>
            {Array.from({ length: 30 }, (_, i) => i + 1).filter((d) => d === value.days || !taken.includes(d)).map((d) => <option key={d} value={d}>{dayWords(d)}</option>)}
          </select>
        </label>
      </div>
      {value.who === 'unread' ? <p className="text-xs text-muted">Some people hide when they open a message, so they get this one too.</p> : null}
      <TemplateFields id={`fu-${value.key}`} templates={templates} templateId={value.templateId} values={value.values} onChange={(v) => onChange({ ...value, ...v })} />
    </div>
  );
}

export function FollowCard({ n, onRemove, children }: { n: number; onRemove: () => void; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-line p-4">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="flex-1 text-sm font-bold">Follow-up {n}</h3>
        <button type="button" onClick={onRemove} aria-label={`Remove follow-up ${n}`} title="Remove" className="-my-1 grid h-9 w-9 place-items-center rounded-full text-soft transition hover:bg-surface hover:text-ink"><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      {children}
    </div>
  );
}
