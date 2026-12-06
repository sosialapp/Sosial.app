import { describe, expect, it } from 'vitest';
import { functionSql, grantsTo, tableSql } from './testSchema';
import { applyTemplate, cleanTemplateDoc, readTemplate, templateFrom, templateText } from './linkTemplates';
import { STYLES } from './linkStyles';

const PIC = '16161616-1616-4616-8616-161616161616';

describe('templates', () => {
  it('takes a page’s look and never its files', () => {
    const doc = templateFrom({
      theme: 'dark',
      appearance: {
        bg: { kind: 'image', color: '#101010', media_id: PIC },
        bgDesktop: { kind: 'image', color: '#202020', media_id: PIC },
        button: { style: 'glass', shape: 'pill' },
        font: 'Inter',
      },
      layout: { mode: 'grid', cols: 3 },
      profile: { headline: 'Founder', location: 'KL', cover: { kind: 'image', media_id: PIC }, header: 'side', badge: true },
    });
    expect(doc).toEqual({
      theme: 'dark',
      appearance: { bg: { kind: 'flat', color: '#101010' }, bgDesktop: { kind: 'flat', color: '#202020' }, button: { style: 'glass', shape: 'pill' }, font: 'Inter' },
      layout: { mode: 'grid', cols: 3 },
      header: 'side',
    });
    expect(JSON.stringify(doc)).not.toContain('media_id');
    // Nothing personal comes along.
    expect(JSON.stringify(doc)).not.toMatch(/Founder|KL|badge/);
  });

  it('keeps every built-in style exactly', () => {
    for (const st of STYLES) expect(templateFrom({ theme: st.theme, appearance: st.appearance }).appearance, st.id).toEqual(st.appearance);
  });

  it('checks stored templates like pages, and refuses unknown themes', () => {
    expect(cleanTemplateDoc({ theme: 'light', appearance: { font: 'Comic Sans', text: '#123456' }, layout: { mode: 'stack' }, header: 'top', junk: 1 }))
      .toEqual({ theme: 'light', appearance: { text: '#123456' }, layout: { mode: 'stack' } });
    expect(cleanTemplateDoc({ theme: 'nope', appearance: {} })).toBeNull();
    expect(cleanTemplateDoc('light')).toBeNull();
    expect(cleanTemplateDoc({ theme: 'dark', appearance: { bg: { kind: 'video', color: '#000000', media_id: PIC } } })?.appearance).toEqual({ bg: { kind: 'flat', color: '#000000' } });
  });

  it('applies a look and keeps the page’s own words and pictures', () => {
    const page = { profile: { headline: 'Founder', cover: { kind: 'image' as const, media_id: PIC }, header: 'side' as const, badge: true as const } };
    expect(applyTemplate(page, { theme: 'dark', appearance: { font: 'Inter' } })).toEqual({
      theme: 'dark', appearance: { font: 'Inter' }, layout: {},
      profile: { headline: 'Founder', cover: { kind: 'image', media_id: PIC }, badge: true },
    });
    expect(applyTemplate({ profile: {} }, { theme: 'light', appearance: {}, layout: { mode: 'grid' }, header: 'side' })).toEqual({
      theme: 'light', appearance: {}, layout: { mode: 'grid' }, profile: { header: 'side' },
    });
  });

  it('reads gallery rows, and drops ones it can’t show', () => {
    expect(readTemplate({ id: 't1', name: '  Midnight\nneon ', description: 'Dark', author_handle: 'batik', featured: true, uses: 3, doc: { theme: 'dark', appearance: {} } }))
      .toEqual({ id: 't1', name: 'Midnight neon', description: 'Dark', author_handle: 'batik', featured: true, uses: 3, doc: { theme: 'dark', appearance: {} } });
    expect(readTemplate({ id: 't2', name: '', doc: { theme: 'dark', appearance: {} } })).toBeNull();
    expect(readTemplate({ id: 't3', name: 'X', doc: { theme: 'nope' } })).toBeNull();
    expect(templateText('a'.repeat(100), 60)).toHaveLength(60);
  });

  it('keeps templates free of files and moderation in admins’ hands (p195)', () => {
    expect(tableSql('link_templates')).toMatch(/NOT jsonb_path_exists\(doc, 'strict \$\.\*\*\."?media_id"?'/);
    // Members can't set status, featured or uses.
    const grants = grantsTo('TABLE public.link_templates', 'authenticated').join('\n');
    const cols = (verb: string) => [...grants.matchAll(new RegExp(`${verb}\\((\\w+)\\)`, 'g'))].map((m) => m[1]).sort();
    expect(cols('INSERT')).toEqual(['author_handle', 'created_by', 'description', 'doc', 'name', 'workspace_id']);
    expect(cols('UPDATE')).toEqual(['author_handle', 'description', 'doc', 'name']);
    expect(functionSql('link_template_moderate')).toContain('is_app_admin');
  });
});
