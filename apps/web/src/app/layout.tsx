import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Outfit, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
// Not '@/lib/i18n/client': see lib/i18n/localeContext for why.
import { LocaleProvider } from '@/lib/i18n/localeContext';
import { dirOf } from '@/lib/i18n/locales';
import { getLocale } from '@/lib/i18n/server';
import { SITE_URL } from '@/lib/instance';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'Sosial: Agentic Social Media Manager',
    template: '%s | Sosial',
  },
  description:
    'Create content, publish to Instagram, TikTok, X, YouTube and 13 more channels, answer comments and DMs, and run your profile link and shop. AI agents included.',
  // The slim brand bolt (public/brand/sosial-bolt.svg) on a square canvas;
  // the PNG is for browsers that don't take SVG icons.
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.png', type: 'image/png', sizes: '96x96' },
    ],
  },
  applicationName: 'Sosial',
  category: 'business',
  // Large image previews: thumbnails in results, Google Images and Discover.
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
    },
  },
  // Social images resolve from the generated opengraph-image routes
  // (root brand card + per-article cards), no static images here.
  openGraph: {
    type: 'website',
    siteName: 'Sosial',
    title: 'Sosial: Agentic Social Media Manager',
    description:
      'The social media manager that does the work with you: create content, publish everywhere, answer comments and DMs, and run your profile link and shop from one place.',
  },
  twitter: { card: 'summary_large_image' },
  // fb:app_id, which Meta's Sharing Debugger asks for: your own Meta app.
  ...(process.env.NEXT_PUBLIC_META_APP_ID ? { facebook: { appId: process.env.NEXT_PUBLIC_META_APP_ID } } : {}),
};

// Self-hosted at build time: no render-blocking request to Google on the
// critical path, and size-adjusted fallbacks keep text from shifting on swap.
// Variable faces (any weight), so the 450 body weight is real, not rounded.
const outfit = Outfit({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  variable: '--font-outfit',
});

// Not preloaded, so it costs nothing until used: Vietnamese pages (Outfit has
// no Vietnamese letters, see globals.css) and link pages and designs that
// picked this font by name.
const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin', 'latin-ext', 'vietnamese'],
  display: 'swap',
  variable: '--font-jakarta',
  preload: false,
});

export const viewport: Viewport = {
  themeColor: '#FFFFFF',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} dir={dirOf(locale)} className={`${outfit.variable} ${jakarta.variable}`}>
      <body>
        <LocaleProvider locale={locale}>{children}</LocaleProvider>
      </body>
    </html>
  );
}
