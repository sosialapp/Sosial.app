import type { Metadata } from 'next';
import { PUBLIC_LOCALES, type Locale } from '@/lib/i18n/locales';
import { OG_LOCALE, hreflangAlternates, isLocalizedPath, localizedPath } from '@/lib/i18n/routing';

/**
 * One place that shapes a page's search and share metadata, so every public
 * page gets the same complete set: a title that fits Google's ~60 character
 * cut, a description inside 160, a canonical URL, Open Graph (with og:url and
 * a 1200×630 card) and a Twitter card.
 *
 * Pages in LOCALIZED_PATHS get a canonical per locale plus hreflang
 * alternates when `locale` is passed; every other page has one English URL.
 *
 * Paths are site-relative; `metadataBase` (NEXT_PUBLIC_SITE_URL) makes them
 * absolute.
 */

import { SITE_URL } from '@/lib/instance';

export { SITE_URL };

const SUFFIX = ' · Sosial';
const TITLE_MAX = 60;
const DESC_MAX = 160;

/** Brand suffix only when it fits and the title doesn't already name Sosial. */
export function seoTitle(title: string, suffix = SUFFIX): string {
  const t = title.trim();
  if (/\bSosial\b/.test(t) || t.length + suffix.length > TITLE_MAX) return t;
  return `${t}${suffix}`;
}

/** Hard cap at 160 characters, cut on a word boundary. */
export function seoDescription(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= DESC_MAX) return t;
  const cut = t.slice(0, DESC_MAX - 1);
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:.\s]+$/, '')}…`;
}

/** Share card design version: bump when app/og or lib/ogScene changes look,
 *  so Facebook, X and LinkedIn fetch the new card instead of their cached one. */
const OG_VERSION = '3';

/** The picture each page's share card shows under its headline (lib/ogScene);
 *  pages not listed get the headline alone. Only the homepage shows the app. */
const PAGE_PICTURES: [RegExp, string][] = [
  [/^\/transparency$/, 'numbers'],
  [/^\/pricing$/, 'pricing'],
  [/^\/(integrations|publish)$/, 'channels'],
  [/^\/link-in-bio/, 'link'],
  [/^\/ai-assistant$/, 'chat'],
  [/^\/features\/inbox$/, 'inbox'],
  [/^\/features\/analytics$/, 'stats'],
];

function pagePicture(path: string, channel?: string): string {
  if (channel) return 'channel';
  return PAGE_PICTURES.find(([re]) => re.test(path))?.[1] ?? 'plain';
}

/** The generic share card (app/og): a headline, an optional kicker and channel logo. */
export function ogImagePath({ title, kicker, channel, path = '' }: { title: string; kicker?: string; channel?: string; path?: string }): string {
  const q = new URLSearchParams({ t: title });
  if (kicker) q.set('k', kicker);
  if (channel) q.set('c', channel);
  q.set('s', pagePicture(path, channel));
  q.set('v', OG_VERSION);
  return `/og?${q.toString()}`;
}

/** A blog post's share card (app/og reads its title, topic and cover). */
export function blogCardPath(slug: string): string {
  return `/og?${new URLSearchParams({ b: slug, v: OG_VERSION }).toString()}`;
}

export interface SeoInput {
  /** Site-relative canonical path, e.g. `/publish`. */
  path: string;
  /** Page title without the brand suffix. */
  title: string;
  description: string;
  /** Short label printed above the headline on the share card. */
  kicker?: string;
  /** Headline for the share card when it should differ from the title. */
  cardTitle?: string;
  /** Link-preview title (og:title / twitter:title, what Threads, Facebook,
   *  X and WhatsApp show) when it should differ from the Google <title>. */
  shareTitle?: string;
  /** Channel whose logo the share card shows. */
  channel?: string;
  /** An image URL, or false when the route has its own opengraph-image file. */
  image?: string | false;
  type?: 'website' | 'article';
  publishedTime?: string;
  modifiedTime?: string;
  /** Brand suffix for the <title>; the docs use " · Sosial Docs". */
  suffix?: string;
  siteName?: string;
  noindex?: boolean;
  /** Locale of this render; only changes URLs on LOCALIZED_PATHS pages. */
  locale?: Locale;
}

export function seo(i: SeoInput): Metadata {
  const title = seoTitle(i.title, i.suffix);
  const description = seoDescription(i.description);
  const shareTitle = i.shareTitle?.trim() || title;
  const image =
    i.image === false ? null : i.image ?? ogImagePath({ title: i.cardTitle ?? i.title, kicker: i.kicker, channel: i.channel, path: i.path });
  const images = image ? [{ url: image, width: 1200, height: 630, alt: i.cardTitle ?? i.title }] : undefined;
  const localized = !!i.locale && isLocalizedPath(i.path);
  const locale: Locale = localized && i.locale ? i.locale : 'en';
  const url = localizedPath(i.path, locale);
  return {
    title: { absolute: title },
    description,
    alternates: localized ? { canonical: url, languages: hreflangAlternates(i.path) } : { canonical: i.path },
    ...(i.noindex ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      type: i.type ?? 'website',
      url,
      siteName: i.siteName ?? 'Sosial',
      locale: OG_LOCALE[locale],
      ...(localized ? { alternateLocale: PUBLIC_LOCALES.filter((l) => l !== locale).map((l) => OG_LOCALE[l]) } : {}),
      title: shareTitle,
      description,
      ...(images ? { images } : {}),
      ...(i.type === 'article'
        ? { publishedTime: i.publishedTime, modifiedTime: i.modifiedTime ?? i.publishedTime }
        : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title: shareTitle,
      description,
      ...(images ? { images: images.map((x) => x.url) } : {}),
    },
  };
}
