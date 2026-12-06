/**
 * A content bank (or one folder of it) as one Markdown document, the format
 * AI agents read best. Used by the MCP tool read_content_bank, the REST
 * endpoint GET /api/v1/bank/export and the "Export as Markdown" button.
 * Pure: no I/O, so it is tested directly.
 */

export interface MdBank {
  id: string;
  name: string;
}

export interface MdFolder {
  id: string;
  parent_id: string | null;
  name: string;
}

export interface MdItem {
  id: string;
  folder_id: string | null;
  kind: string;
  title: string;
  body: string;
  use_for: string;
  pinned: boolean;
  source_url: string | null;
  media_id: string | null;
  media_kind?: string | null;
}

const KIND_LABEL: Record<string, string> = {
  note: 'note',
  link: 'saved page',
  post: 'past post',
  template: 'template',
  media: 'media',
  brand: 'brand profile',
};

/** Heading text can't start new Markdown structure. */
function clean(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').replace(/^#+\s*/, '').trim();
}

/** Folder path names, root first. */
export function pathOf(folders: MdFolder[], id: string | null): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: string[] = [];
  let cur = id ? byId.get(id) : undefined;
  for (let guard = 0; cur && guard < 10; guard++) {
    out.unshift(cur.name);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return out;
}

/** Folder ids at and below `id` (all folders when id is null). */
export function subtree(folders: MdFolder[], id: string | null): Set<string | null> {
  if (id === null) return new Set<string | null>([null, ...folders.map((f) => f.id)]);
  const out = new Set<string | null>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) {
      if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

function itemBlock(it: MdItem): string {
  const meta = [
    it.kind === 'media' ? (it.media_kind ?? 'media') : (KIND_LABEL[it.kind] ?? it.kind),
    `use for: ${it.use_for}`,
    it.pinned ? 'always used' : '',
    it.source_url ? `source: ${it.source_url}` : '',
    it.media_id ? `media_id: ${it.media_id}` : '',
  ].filter(Boolean).join(' · ');
  return `### ${clean(it.title) || 'Untitled'}\n_${meta}_\n\n${it.body.trim()}\n`;
}

/**
 * Markdown for a bank, or for one folder and everything below it. Sections
 * follow the folder tree; the brand profile comes first. Stops adding items
 * at `maxChars` and says how many were left out.
 */
export function buildBankMarkdown(opts: {
  bank: MdBank;
  folders: MdFolder[];
  items: MdItem[];
  folderId?: string | null;
  includeSubfolders?: boolean;
  maxChars?: number;
}): { markdown: string; included: number; omitted: number } {
  const { bank, folders, items } = opts;
  const folderId = opts.folderId ?? null;
  const maxChars = opts.maxChars ?? 200_000;
  const inScope = opts.includeSubfolders === false ? new Set<string | null>([folderId]) : subtree(folders, folderId);
  const where = folderId ? ` / ${pathOf(folders, folderId).join(' / ')}` : '';

  const head =
    `# Content bank: ${clean(bank.name)}${where}\n\n` +
    `> Reference material for writing this brand's posts. "use for: facts" means what to say; ` +
    `"style" means how to say it. Items marked "always used" apply to every post. ` +
    `Media items list a media_id you can attach to a post.\n`;

  const parts: string[] = [head];
  let size = head.length;
  let included = 0;
  let omitted = 0;
  const push = (s: string): boolean => {
    if (size + s.length > maxChars) return false;
    parts.push(s);
    size += s.length;
    return true;
  };

  const brand = items.find((i) => i.kind === 'brand');
  if (brand && !folderId) {
    if (push(`\n## Brand profile\n\n${brand.body.trim()}\n`)) included++;
    else omitted++;
  }

  // Group by folder in tree order: top level first, then each folder depth-first.
  const order: (string | null)[] = [];
  const walk = (parent: string | null) => {
    for (const f of folders.filter((x) => x.parent_id === parent).sort((a, b) => a.name.localeCompare(b.name))) {
      order.push(f.id);
      walk(f.id);
    }
  };
  order.push(null);
  walk(null);

  for (const fid of order) {
    if (!inScope.has(fid)) continue;
    const list = items
      .filter((i) => i.kind !== 'brand' && i.folder_id === fid)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.title.localeCompare(b.title));
    if (!list.length) continue;
    const title = fid ? pathOf(folders, fid).join(' / ') : 'Top level';
    if (!push(`\n## ${clean(title)}\n`)) {
      omitted += list.length;
      continue;
    }
    for (const it of list) {
      if (push(`\n${itemBlock(it)}`)) included++;
      else omitted++;
    }
  }
  if (omitted) parts.push(`\n_${omitted} more items left out to keep this under ${maxChars.toLocaleString('en')} characters. Read a single folder for the rest._\n`);
  if (included === 0 && omitted === 0) parts.push('\n_This bank is empty._\n');
  return { markdown: parts.join(''), included, omitted };
}
