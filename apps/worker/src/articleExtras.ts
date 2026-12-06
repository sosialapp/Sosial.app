/**
 * SEO extras an article target can carry in its options, read by the
 * WordPress / Ghost / Hashnode / Dev.to adapters:
 *   slug           the URL slug (lowercase words joined by hyphens)
 *   canonical_url  https URL of the original (set on every copy but the first)
 *   tags           up to 5 single lowercase words
 * Anything malformed is dropped rather than sent: a bad slug or tag must never
 * fail a publish.
 */
export interface ArticleExtras {
  slug?: string;
  canonicalUrl?: string;
  tags: string[];
}

export function articleExtras(options: unknown): ArticleExtras {
  const o = (options ?? {}) as Record<string, unknown>;
  const slug = typeof o.slug === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.slug) && o.slug.length <= 90 ? o.slug : undefined;
  let canonicalUrl: string | undefined;
  if (typeof o.canonical_url === 'string') {
    try {
      const u = new URL(o.canonical_url.trim());
      if (u.protocol === 'https:') canonicalUrl = u.toString();
    } catch {
      /* not a URL */
    }
  }
  const tags = (Array.isArray(o.tags) ? o.tags : [])
    .map((t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 2 && t.length <= 25)
    .filter((t, i, all) => all.indexOf(t) === i)
    .slice(0, 5);
  return { ...(slug ? { slug } : {}), ...(canonicalUrl ? { canonicalUrl } : {}), tags };
}
