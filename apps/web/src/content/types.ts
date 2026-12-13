import type { ProviderKey } from '@/lib/types';

export type Block =
  | { t: 'p'; c: string }
  | { t: 'h'; c: string }
  | { t: 'ul'; c: string[] }
  | { t: 'quote'; c: string }
  | { t: 'img'; c: string; alt?: string; caption?: string }
  /** A video file, or a YouTube / Vimeo / TikTok link shown with the platform's own player; caption credits the creator. */
  | { t: 'video'; c: string; caption?: string }
  | { t: 'table'; c: string[][]; head?: boolean }
  /** A small bar chart of verified numbers, e.g. audience growth. */
  | { t: 'chart'; c: { label: string; value: number }[]; title?: string; unit?: string; caption?: string }
  /** Key takeaways box at the top of daily articles (answer engines quote it). */
  | { t: 'tldr'; c: string[] }
  /** Call to action card: heading, one line, a button. */
  | { t: 'cta'; c: string; sub?: string; label: string; href: string }
  /** An example post drawn with a real Sosial post template (articles about post design). */
  | { t: 'card'; template?: string; heading?: string; lines?: string[]; bullets?: string[]; caption?: string };

export type Category =
  | 'Content'
  | 'Marketing'
  | 'PR'
  | 'Community'
  | 'Profile link'
  | 'AI'
  | 'Automation'
  | 'Teams'
  | 'Product'
  | 'Case study';

/** Blog tag filter options (client-safe, no server imports). Sosial is a
 *  social media manager, so the blog covers the whole job: content,
 *  marketing, PR, comments and DMs, the profile link and automation. */
export const BLOG_TAGS = ['Content', 'Marketing', 'PR', 'Community', 'Profile link', 'AI', 'Automation', 'Teams', 'Product', 'Case study'] as const;

/** Tags used before the social-media-manager repositioning (2026-12), still
 *  stored on older rows; read through blogTag() so they land on a live topic. */
const LEGACY_TAGS: Record<string, Category> = {
  Publishing: 'Content',
  Strategy: 'Marketing',
  Growth: 'Marketing',
};

/** Stored tag string to a live topic (legacy names mapped, unknown ones to Marketing). */
export function blogTag(raw: unknown): Category {
  if (typeof raw !== 'string') return 'Marketing';
  if ((BLOG_TAGS as readonly string[]).includes(raw)) return raw as Category;
  return LEGACY_TAGS[raw] ?? 'Marketing';
}

/** Soft pastel chip per tag: light fill, dark ink for contrast on both themes. */
export const BLOG_TAG_STYLES: Record<Category, string> = {
  Content: 'bg-[#FDF3D7] text-[#7A5A00]',
  Marketing: 'bg-[#FCE9DC] text-[#8A4B22]',
  PR: 'bg-[#E4F2E5] text-[#2F5D33]',
  Community: 'bg-[#DDF3F1] text-[#24605A]',
  'Profile link': 'bg-[#EEF6D5] text-[#55661D]',
  AI: 'bg-[#EDE7FB] text-[#4B3B8F]',
  Automation: 'bg-[#E7EBEF] text-[#46525E]',
  Teams: 'bg-[#E3EDF9] text-[#2B4E7E]',
  Product: 'bg-[#F9E4EC] text-[#8A3358]',
  'Case study': 'bg-[#F1EDE2] text-[#5B4A22]',
};

export function blogTagClass(tag: Category): string {
  return BLOG_TAG_STYLES[blogTag(tag)] ?? 'bg-paper-dim text-ink';
}

/** Card outline that echoes each tag's pastel: yellow, green, violet and so on. */
export const BLOG_TAG_BORDERS: Record<Category, string> = {
  Content: '#E8C547',
  Marketing: '#EDAE7E',
  PR: '#8FC49B',
  Community: '#7FC8C0',
  'Profile link': '#B8D26A',
  AI: '#A998E0',
  Automation: '#A9B6C2',
  Teams: '#8FB4DF',
  Product: '#E295B4',
  'Case study': '#C9B98A',
};

export function blogTagBorder(tag: Category): string {
  return BLOG_TAG_BORDERS[blogTag(tag)] ?? 'var(--color-line)';
}

export interface SourceRef {
  title: string;
  url: string;
  publisher?: string | null;
  published_at?: string | null;
  primary?: boolean;
  used_for?: string | null;
}

export interface CaseStudySubject {
  name: string;
  type?: 'person' | 'brand' | 'moment' | string;
  official_urls?: string[];
  handles?: Record<string, string>;
}

export interface Article {
  slug: string;
  title: string;
  description: string;
  /** ISO date, used for ordering, display and sitemap lastmod. */
  date: string;
  tag: Category;
  minutes: number;
  /** Language the article is written in (en, fr, de, zh, ko, es, ja). */
  locale: string;
  body: Block[];
  /** Pre-serialized HTML from the editor, null for legacy posts. */
  bodyHtml: string | null;
  /** Cover thumbnail (public blog-media URL), null when unset. */
  coverUrl: string | null;
  coverAlt: string | null;
  /** Photo credit, required when the cover is a licensed subject photo. */
  coverCredit?: string | null;
  /** Show the cover on the homepage News cards. Defaults true. */
  showCoverHome: boolean;
  /** Q&As for FAQPage JSON-LD (daily articles), [] otherwise. */
  faq: { q: string; a: string }[];
  /** Target keywords, primary first (daily articles), [] otherwise. */
  keywords: string[];
  /** Source-backed case study (blog only). */
  caseStudy?: boolean;
  subject?: CaseStudySubject | null;
  sources?: SourceRef[];
  disclaimer?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  /** Last edit, ISO. */
  updatedAt: string | null;
}

export type ResourceKind = 'Guide' | 'Playbook' | 'Template' | 'Glossary' | 'Cheat sheet';

export interface Resource {
  slug: string;
  title: string;
  description: string;
  kind: ResourceKind;
  minutes: number;
  body: Block[];
}

export interface ChannelGuide {
  key: ProviderKey;
  name: string;
  tagline: string;
  intro: string;
  limit: number;
  bestFor: string[];
  facts: { label: string; value: string }[];
  tips: { title: string; body: string }[];
  pitfalls: string[];
  faqs: { q: string; a: string }[];
  /** Not publishing yet (e.g. awaiting the network's API approval). Kept
   *  out of channel counts and lists that claim support. */
  soon?: boolean;
}

export function blogHref(slug: string) {
  return `/blog/${slug}`;
}

export function resourceHref(slug: string) {
  return `/resources/${slug}`;
}

export function channelHref(key: string) {
  return `/integrations/${key}`;
}

/** Long-form dates: "12 March 2026". */
export function formatPostDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Native names for the blog's article languages (daily auto-blog rotation). */
export const BLOG_LOCALE_NAMES: Record<string, string> = {
  en: 'English',
  fr: 'Français',
  de: 'Deutsch',
  zh: '中文',
  ko: '한국어',
  es: 'Español',
  ja: '日本語',
};
