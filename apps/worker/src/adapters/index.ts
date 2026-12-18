/**
 * Adapter registry. The sync engine asks for an adapter by provider and
 * capabilities; anything not in Phase 1 throws a plain-language error that
 * surfaces verbatim in the product (tooltips on disabled actions).
 */
import type { Account, Capabilities, InboxAdapter } from './types';
import { facebook } from './facebook';
import { instagram } from './instagram';
import { mastodon } from './mastodon';
import { x } from './x';
import { bluesky } from './bluesky';
import { threads } from './threads';
import { youtube } from './youtube';
import { linkedin } from './linkedin';
import { telegram } from './telegram';
import { vk } from './vk';
import { wordpress } from './wordpress';
import { hashnode } from './hashnode';
import { devto } from './devto';
import { gmb } from './gmb';
import { tiktokBusiness } from './tiktokBusiness';

const registry: Record<string, InboxAdapter> = {
  facebook,
  instagram,
  mastodon,
  x,
  bluesky,
  threads,
  youtube,
  linkedin,
  telegram,
  vk,
  wordpress,
  hashnode,
  devto,
  gmb,
  tiktok_business: tiktokBusiness,
};

/** Providers with chat/comment capability but no unified support yet. */
const notAvailable: Record<string, string> = {
  tiktok: 'Unified messaging for TikTok is not available, the API only exposes comments. Connect TikTok Business for comments and DMs.',
  pinterest: 'Messaging and comment management are not exposed by the Pinterest API.',
  ghost: 'The Ghost Admin API does not expose comments, so Ghost channels publish only.',
  discord: 'Discord webhooks can post but cannot read replies, so Discord channels publish only.',
};

export function adapterFor(provider: string): InboxAdapter {
  const adapter = registry[provider];
  if (adapter) return adapter;
  const reason = notAvailable[provider];
  throw new Error(
    reason ?? `${provider} does not support the unified inbox yet.`,
  );
}

export function capabilitiesFor(provider: string): Capabilities {
  try {
    return adapterFor(provider).capabilities();
  } catch (err) {
    void err;
    return { inbox: false, comments: false, hideComment: false, deleteComment: false };
  }
}

export function providerSupported(provider: string): boolean {
  return provider in registry;
}
