/** Supported locales. All LTR. */
export const LOCALES = ['en', 'es', 'fr', 'de', 'ja', 'ko', 'zh', 'ms', 'id', 'th', 'vi'] as const;
export type Locale = (typeof LOCALES)[number];

/**
 * Locales with public locale-prefixed URLs (/ms, /ms/pricing) and hreflang /
 * sitemap entries. A locale is added here only once every page in
 * LOCALIZED_PATHS has a full translation; blog and resource content stays
 * English and is never prefixed. id, th and vi cover sign-in and the app;
 * the public pages stay English for them.
 */
export const PUBLIC_LOCALES = ['en', 'es', 'fr', 'de', 'ja', 'ko', 'zh', 'ms'] as const;

export const DEFAULT_LOCALE: Locale = 'en';

/** Cookie that carries the choice from the switcher to server components. */
export const LOCALE_COOKIE = 'sosial_locale';

/** One year, path-wide, cookie attributes for document.cookie in the browser. */
export const LOCALE_COOKIE_ATTRS = 'path=/; max-age=31536000; samesite=lax';

/** Native display names — the switcher lists languages in their own script. */
export const LOCALE_META: Record<Locale, { name: string; dir: 'ltr' | 'rtl' }> = {
  en: { name: 'English', dir: 'ltr' },
  es: { name: 'Español', dir: 'ltr' },
  fr: { name: 'Français', dir: 'ltr' },
  de: { name: 'Deutsch', dir: 'ltr' },
  ja: { name: '日本語', dir: 'ltr' },
  ko: { name: '한국어', dir: 'ltr' },
  zh: { name: '简体中文', dir: 'ltr' },
  ms: { name: 'Bahasa Melayu', dir: 'ltr' },
  id: { name: 'Bahasa Indonesia', dir: 'ltr' },
  th: { name: 'ไทย', dir: 'ltr' },
  vi: { name: 'Tiếng Việt', dir: 'ltr' },
};

/** True when this locale has public locale-prefixed URLs (see PUBLIC_LOCALES). */
export function isPublicLocale(locale: Locale): boolean {
  return (PUBLIC_LOCALES as readonly string[]).includes(locale);
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/** Safe read for persisted values: invalid or absent falls back to English. */
export function normalizeLocale(value: string | undefined | null): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

export function dirOf(locale: Locale): 'ltr' | 'rtl' {
  return LOCALE_META[locale].dir;
}

/**
 * Translate a flat key for `locale`, falling back to English for anything a
 * local dictionary hasn't translated yet, and to the key itself last (which
 * only ever renders on a missing-key bug, and stays debuggable in the markup).
 */
export function translator(
  dictionary: Record<Locale, Record<string, string>>,
  locale: Locale,
): (key: string) => string {
  const primary = dictionary[locale] ?? {};
  const fallback = dictionary[DEFAULT_LOCALE] ?? {};
  return (key: string) => primary[key] ?? fallback[key] ?? key;
}

/** Substitutes {name} placeholders in a translated template. */
export function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`));
}

/** `dictionary` flattened for one locale, English underneath (MessagesProvider). */
export function messagesFor(
  dictionary: Record<Locale, Record<string, string>>,
  locale: Locale,
): Record<string, string> {
  return { ...dictionary[DEFAULT_LOCALE], ...dictionary[locale] };
}
