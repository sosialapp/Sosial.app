import TemplatesAdmin, { type AdminTemplateRow } from '@/components/TemplatesAdmin';
import { createClient } from '@/lib/supabase/server';
import { readTemplate } from '@/lib/linkTemplates';

export const dynamic = 'force-dynamic';

/** Shared templates (p195): feature the good ones, hide what shouldn't be there. */
export default async function AdminTemplatesPage() {
  const sb = await createClient();
  const { data, error } = await sb.rpc('link_templates_admin');
  const rows: AdminTemplateRow[] = (error ? [] : ((data ?? []) as { status?: string; created_at?: string }[])).flatMap((r) => {
    const t = readTemplate(r);
    return t ? [{ ...t, hidden: r.status === 'hidden', created_at: r.created_at ?? '' }] : [];
  });
  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="font-display text-2xl font-extrabold tracking-tight">Templates</h1>
      <p className="mt-1 text-sm text-muted">
        Link page looks people shared. Featured ones come first in the editor's gallery. Hidden ones leave the gallery; their authors still see them.
      </p>
      {error ? <p className="mt-4 text-sm font-semibold text-[#9F2F2D]">Couldn’t load templates. Has migration p195 been applied?</p> : null}
      <TemplatesAdmin rows={rows} />
    </main>
  );
}
