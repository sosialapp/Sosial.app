import { z } from 'zod';
import { BLOCK_KINDS } from './linkBlocks';
import { cleanBlockStyle } from './linkBlockStyle';
import { cleanBlockLayout, cleanPageLayout } from './linkLayout';
import { cleanAppearance, cleanBlockData, type LinkAppearance, type LinkBlock, type LinkPage } from './linkPage';
import { cleanProfile } from './linkProfile';

/**
 * The page document: what a published release (link_page_releases.doc, p186)
 * holds. Built in SQL by link_page_doc() from the draft rows; validated here
 * every time it's read, so the public page never renders an unchecked shape.
 *
 * Versioned: `v` names the shape. A new version adds a schema below and an
 * upgrade step in `upgrade`, and old releases keep rendering. CHANGE TOGETHER
 * with link_page_doc() / link_page_load_release() in the migrations.
 *
 *   v1 (p186)  page content and look, blocks
 *   v2 (p187)  + page.layout and each block's layout (bento grid)
 *   v3 (p188)  + each block's style (icon, alignment, a look of its own)
 *   v4 (p189)  + page.profile (headline, location, cover, header layout)
 */

export const DOC_VERSION = 4;

const KINDS = BLOCK_KINDS;
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const webUrl = z.string().max(2000).regex(/^https?:\/\//i);

const BlockV1 = z.object({
  id: uuid,
  position: z.number().int(),
  kind: z.enum(KINDS),
  title: z.string().max(120),
  subtitle: z.string().max(300),
  url: webUrl.nullable(),
  price: z.string().max(40),
  media_id: uuid.nullable(),
  media2_id: uuid.nullable().optional().default(null),
  data: z.unknown().optional(),
  visible: z.boolean(),
});

const PageV1 = z.object({
  title: z.string().max(80),
  bio: z.string().max(300),
  avatar_media_id: uuid.nullable(),
  theme: z.string().min(1).max(30),
  appearance: z.unknown(),
  show_latest_posts: z.boolean(),
});

const DocV1 = z.object({
  v: z.literal(1),
  page: PageV1,
  blocks: z.array(BlockV1).max(500),
});

const DocV2 = z.object({
  v: z.literal(2),
  page: PageV1.extend({ layout: z.unknown() }),
  blocks: z.array(BlockV1.extend({ layout: z.unknown() })).max(500),
});

const DocV3 = z.object({
  v: z.literal(3),
  page: DocV2.shape.page,
  blocks: z.array(DocV2.shape.blocks.element.extend({ style: z.unknown() })).max(500),
});

const DocV4 = z.object({
  v: z.literal(4),
  page: DocV3.shape.page.extend({ profile: z.unknown() }),
  blocks: DocV3.shape.blocks,
});

/** Every shape a stored document may have. */
const AnyDoc = z.discriminatedUnion('v', [DocV1, DocV2, DocV3, DocV4]);
type AnyDocT = z.infer<typeof AnyDoc>;

/** The current shape, after upgrades. */
export type PageDoc = z.infer<typeof DocV4>;

/** Bring an older document up to the current version, one step at a time. */
function upgrade(doc: AnyDocT): PageDoc {
  if (doc.v === 4) return doc;
  // v1 → v2: no layout yet, which is the single column pages had.
  const v2 = doc.v === 1 ? { ...doc, v: 2 as const, page: { ...doc.page, layout: {} }, blocks: doc.blocks.map((b) => ({ ...b, layout: {} })) } : doc;
  // v2 → v3: no style yet, which is the page's look.
  const v3 = v2.v === 2 ? { ...v2, v: 3 as const, blocks: v2.blocks.map((b) => ({ ...b, style: {} })) } : v2;
  // v3 → v4: no profile yet, which is the plain header.
  return { ...v3, v: 4, page: { ...v3.page, profile: {} } };
}

/** What the page view needs from a release: page fields and visible-or-not blocks, cleaned. */
export interface DocContent {
  /** The release's number (link_page_releases.version), as the caller gave it. */
  version: number;
  /** The document's format (`v`) as stored, before upgrading. */
  docVersion: number;
  page: Pick<LinkPage, 'title' | 'bio' | 'avatar_media_id' | 'theme' | 'appearance' | 'show_latest_posts' | 'layout' | 'profile'>;
  blocks: LinkBlock[];
}

/**
 * Parse a stored document. Null when it doesn't validate (the caller falls
 * back to the draft rows rather than showing a broken page). Block data and
 * appearance go through the same cleaners as the editor's saves.
 */
export function readDoc(raw: unknown, pageId: string, release = 0): DocContent | null {
  const parsed = AnyDoc.safeParse(raw);
  if (!parsed.success) return null;
  const doc = upgrade(parsed.data);
  return {
    version: release,
    docVersion: parsed.data.v,
    page: {
      ...doc.page,
      appearance: cleanAppearance((doc.page.appearance ?? {}) as LinkAppearance),
      layout: cleanPageLayout(doc.page.layout),
      profile: cleanProfile(doc.page.profile),
    },
    blocks: doc.blocks
      .map((b) => ({
        ...b,
        page_id: pageId,
        media2_id: b.media2_id ?? null,
        data: cleanBlockData(b.kind, b.data),
        layout: cleanBlockLayout(b.layout),
        style: cleanBlockStyle(b.style),
      }))
      .sort((a, b) => a.position - b.position),
  };
}

/**
 * Comparable form of a page, to tell whether the draft differs from the live
 * release. Blocks in the order given (the editor's on-screen order; readDoc's
 * are already sorted), because a reorder may not renumber `position` locally.
 */
export function draftKey(page: DocContent['page'], blocks: LinkBlock[]): string {
  const live = blocks.map((b) => [b.id, b.kind, b.title, b.subtitle, b.url, b.price, b.media_id, b.media2_id ?? null, cleanBlockData(b.kind, b.data), b.visible, cleanBlockLayout(b.layout), cleanBlockStyle(b.style)]);
  return JSON.stringify([
    page.title, page.bio, page.avatar_media_id, page.theme, cleanAppearance(page.appearance ?? {}), page.show_latest_posts, cleanPageLayout(page.layout), cleanProfile(page.profile), live,
  ]);
}
