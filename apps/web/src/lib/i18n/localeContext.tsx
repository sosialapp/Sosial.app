'use client';

import { createContext, type ReactNode } from 'react';
import type { Locale } from './locales';

/**
 * The locale context on its own, for the root layout. Kept apart from
 * ./client on purpose: when the root layout imported LocaleProvider from
 * ./client, a module the signed-in (app) layout also uses, Next listed the
 * whole (app) layout chunk group (Supabase client, Dock, motion) as that
 * provider's chunks, so every public page (landing, /login, link pages)
 * downloaded the app shell's JavaScript. Hooks live in ./client.
 */
export const LocaleContext = createContext<Locale>('en');

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}
