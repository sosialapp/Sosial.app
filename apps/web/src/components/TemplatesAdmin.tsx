'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import LinkTemplatePreview from '@/components/LinkTemplatePreview';
import type { LinkTemplate } from '@/lib/linkTemplates';

export type AdminTemplateRow = LinkTemplate & { hidden: boolean; created_at: string };

/** Feature, hide or show shared templates (owner console). */
export default function TemplatesAdmin({ rows }: { rows: AdminTemplateRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const change = async (id: string, patch: { status?: 'published' | 'hidden'; featured?: boolean }) => {
    setBusy(id);
    setErr(null);
    try {
      const r = await fetch('/api/admin/templates', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, ...patch }) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? 'Couldn’t save.');
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t save.');
    } finally {
      setBusy(null);
    }
  };
  if (!rows.length) return <p className="mt-6 rounded-3xl border border-line bg-card p-6 text-sm text-faint">Nobody has shared a template yet.</p>;
  return (
    <div className="mt-6">
      {err ? <p role="alert" className="mb-3 text-sm font-semibold text-[#9F2F2D]">{err}</p> : null}
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {rows.map((t) => (
          <li key={t.id} className={`overflow-hidden rounded-3xl border border-line bg-card ${t.hidden ? 'opacity-60' : ''}`}>
            <LinkTemplatePreview doc={t.doc} />
            <div className="space-y-2 p-3 text-sm">
              <p className="truncate font-bold">{t.featured ? '★ ' : ''}{t.name}</p>
              <p className="truncate text-xs text-faint">
                {t.author_handle ? `@${t.author_handle} · ` : ''}
                {t.uses} {t.uses === 1 ? 'use' : 'uses'}
                {t.hidden ? ' · hidden' : ''}
              </p>
              {t.description ? <p className="line-clamp-2 text-xs text-muted">{t.description}</p> : null}
              <div className="flex flex-wrap gap-1.5">
                <button type="button" disabled={busy === t.id} onClick={() => void change(t.id, { featured: !t.featured })} className="btn btn-ghost btn-sm">
                  {t.featured ? 'Unfeature' : 'Feature'}
                </button>
                <button type="button" disabled={busy === t.id} onClick={() => void change(t.id, { status: t.hidden ? 'published' : 'hidden' })} className="btn btn-ghost btn-sm">
                  {t.hidden ? 'Show' : 'Hide'}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
