import { ARTICLE_CHANNELS, isArticleProvider, type ArticlePayload } from '@/lib/article';

/**
 * The `article` field of POST /api/v1/posts: a long-form article for the
 * blogging channels (WordPress, Ghost, Dev.to, Hashnode), already rendered:
 *
 *   { html, markdown, slug?, tags?, canonical_url? }
 *
 * The worker publishes `html` to WordPress / Ghost and `markdown` to Dev.to /
 * Hashnode. The post `text` stays the short summary (it becomes the excerpt /
 * meta description), the post `title` the headline.
 */

const MAX_BODY = 250_000;

export interface ApiArticle {
  html: string;
  markdown: string;
  slug?: string;
  tags: string[];
  canonicalUrl?: string;
}

/** `{ article }` when valid, `{ error }` when the field is present but wrong, `null` when absent. */
export function parseApiArticle(v: unknown): { article: ApiArticle } | { error: string } | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return { error: '`article` must be an object { html, markdown }.' };
  const o = v as Record<string, unknown>;
  const html = typeof o.html === 'string' ? o.html.trim() : '';
  const markdown = typeof o.markdown === 'string' ? o.markdown.trim() : '';
  if (!html || !markdown) return { error: '`article` needs both `html` (WordPress, Ghost) and `markdown` (Dev.to, Hashnode).' };
  if (html.length > MAX_BODY || markdown.length > MAX_BODY) return { error: '`article` is too long (250,000 characters at most each).' };
  const slug = typeof o.slug === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.slug) && o.slug.length <= 90 ? o.slug : undefined;
  let canonicalUrl: string | undefined;
  if (o.canonical_url !== undefined) {
    try {
      const u = new URL(String(o.canonical_url));
      if (u.protocol !== 'https:') throw new Error('not https');
      canonicalUrl = u.toString();
    } catch {
      return { error: '`article.canonical_url` must be an https URL.' };
    }
  }
  const tags = (Array.isArray(o.tags) ? o.tags : [])
    .map((t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 2 && t.length <= 25)
    .filter((t, i, all) => all.indexOf(t) === i)
    .slice(0, 5);
  return { article: { html, markdown, slug, tags, canonicalUrl } };
}

/** Providers an article may target; anything else is a 400 for the caller. */
export function nonArticleProviders(providers: string[]): string[] {
  return providers.filter((p) => !isArticleProvider(p));
}

export const ARTICLE_PROVIDER_LIST: readonly string[] = ARTICLE_CHANNELS;

/** The post_targets.options for one article provider. The editor JSON is left
 *  empty: API articles are rendered by the caller, not edited in Sosial. */
export function apiArticleOptions(a: ApiArticle): Record<string, unknown> {
  const payload: ArticlePayload = { json: { type: 'doc', content: [] }, html: a.html, markdown: a.markdown };
  return {
    article: payload,
    ...(a.slug ? { slug: a.slug } : {}),
    ...(a.tags.length ? { tags: a.tags } : {}),
    ...(a.canonicalUrl ? { canonical_url: a.canonicalUrl } : {}),
  };
}
