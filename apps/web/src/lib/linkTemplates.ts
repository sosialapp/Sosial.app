import { cleanPageLayout, type PageLayout } from './linkLayout';
import { cleanAppearance, THEMES, type LinkAppearance, type LinkPage } from './linkPage';
import { cleanProfile, HEADER_LAYOUTS, type HeaderLayout } from './linkProfile';

/**
 * Templates (Sosial Pages phase 5, slice 2): a page's look, shared so anyone
 * can start from it (link_templates, p195). A template is the design only:
 * the theme, the appearance, the layout and how the header is arranged.
 * Never the author's words, links or files: pictures and clips belong to the
 * author's workspace, so a picture background becomes its colour.
 *
 * Applying one is an ordinary, undoable page edit, like a style from the
 * style library. Pure: shared by the editor, the gallery and the tests.
 */

export const TEMPLATE_MAX = { name: 60, description: 200 } as const;

export interface TemplateDoc {
  theme: string;
  appearance: LinkAppearance;
  layout?: PageLayout;
  /** The header's arrangement (lib/linkProfile): beside, hero, poster or blob. */
  header?: HeaderLayout;
}

/** A shared template as the gallery lists it. */
export interface LinkTemplate {
  id: string;
  name: string;
  description: string;
  author_handle: string | null;
  featured: boolean;
  uses: number;
  doc: TemplateDoc;
}

/** One line of text: no line breaks or control characters, trimmed, capped. */
export function templateText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/** The appearance without anything from the author's media library. */
function withoutMedia(a: LinkAppearance): LinkAppearance {
  const out = cleanAppearance(a);
  if (out.bg && (out.bg.kind === 'image' || out.bg.kind === 'video')) out.bg = { kind: 'flat', color: out.bg.color };
  if (out.bgDesktop?.kind === 'image') out.bgDesktop = { kind: 'flat', color: out.bgDesktop.color };
  return out;
}

/** A template from a page: its look, never its content. */
export function templateFrom(page: Pick<LinkPage, 'theme' | 'appearance' | 'layout' | 'profile'>): TemplateDoc {
  const doc: TemplateDoc = { theme: page.theme in THEMES ? page.theme : 'light', appearance: withoutMedia(page.appearance ?? {}) };
  const layout = cleanPageLayout(page.layout);
  if (Object.keys(layout).length) doc.layout = layout;
  const header = cleanProfile(page.profile).header;
  if (header) doc.header = header;
  return doc;
}

/** A stored template's document, checked like a page's (null when it can't be used). */
export function cleanTemplateDoc(raw: unknown): TemplateDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.theme !== 'string' || !(r.theme in THEMES)) return null;
  return templateFrom({
    theme: r.theme,
    appearance: (r.appearance && typeof r.appearance === 'object' ? r.appearance : {}) as LinkAppearance,
    layout: r.layout as PageLayout | undefined,
    profile: HEADER_LAYOUTS.includes(r.header as HeaderLayout) ? { header: r.header as HeaderLayout } : {},
  });
}

/**
 * The page edit that applies a template: theme, appearance and layout are
 * replaced; the header's arrangement follows the template; the page's own
 * words, picture, cover and blocks stay.
 */
export function applyTemplate(page: Pick<LinkPage, 'profile'>, doc: TemplateDoc): Pick<LinkPage, 'theme' | 'appearance' | 'layout' | 'profile'> {
  const profile = cleanProfile(page.profile);
  delete profile.header;
  return {
    theme: doc.theme,
    appearance: structuredClone(doc.appearance),
    layout: structuredClone(doc.layout ?? {}),
    profile: cleanProfile({ ...profile, ...(doc.header ? { header: doc.header } : {}) }),
  };
}

/** A row from link_templates, checked (null when it can't be shown). */
export function readTemplate(raw: unknown): LinkTemplate | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const doc = cleanTemplateDoc(r.doc);
  const name = templateText(r.name, TEMPLATE_MAX.name);
  if (!doc || typeof r.id !== 'string' || !name) return null;
  return {
    id: r.id,
    name,
    description: templateText(r.description, TEMPLATE_MAX.description),
    author_handle: typeof r.author_handle === 'string' ? r.author_handle : null,
    featured: r.featured === true,
    uses: typeof r.uses === 'number' ? r.uses : 0,
    doc,
  };
}
