'use client';

import type { ComponentProps } from 'react';
import NextImage from 'next/image';
import NextLink from 'next/link';
import ThemeScopeBase from '@/components/ThemeScope';
import ThemeToggleBase from '@/components/ThemeToggle';
import { MessagesProvider as MessagesProviderBase } from '@/lib/i18n/client';

/**
 * The client components the signed-in (app) layout renders that public pages
 * also use, behind one module only that layout imports.
 *
 * Why: Next drops route groups when it merges a page's client manifest, so
 * (app)/layout is merged in as if it were the root layout. Every client
 * module that layout referenced directly (next/link, next/image, ThemeScope,
 * ThemeToggle, MessagesProvider) was then listed with the whole (app) layout
 * chunk group (Supabase client, Dock, motion, workspace switcher), and every
 * public page using one of them (landing, /login, pricing, blog, link pages)
 * downloaded the app shell's JavaScript. Through this module the (app) layout
 * references only modules no public page touches. Use the originals
 * everywhere else.
 */
export function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink {...props} />;
}

export function Image(props: ComponentProps<typeof NextImage>) {
  return <NextImage {...props} />;
}

export function ThemeScope(props: ComponentProps<typeof ThemeScopeBase>) {
  return <ThemeScopeBase {...props} />;
}

export function ThemeToggle() {
  return <ThemeToggleBase />;
}

export function MessagesProvider(props: ComponentProps<typeof MessagesProviderBase>) {
  return <MessagesProviderBase {...props} />;
}
