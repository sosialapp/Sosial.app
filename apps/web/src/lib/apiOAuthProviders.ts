/** Providers supported by PAYG white-label hosted connect with BYO OAuth apps. */
export interface PaygOAuthProviderInfo {
  id: PaygOAuthProvider;
  label: string;
  idLabel: string;
  secretLabel: string;
  portalUrl: string;
  note: string;
}

export type PaygOAuthProvider =
  | 'instagram'
  | 'facebook'
  | 'threads'
  | 'tiktok'
  | 'x'
  | 'youtube'
  | 'linkedin'
  | 'pinterest';

export const PAYG_OAUTH_PROVIDERS: PaygOAuthProviderInfo[] = [
  {
    id: 'instagram',
    label: 'Instagram',
    idLabel: 'Instagram app ID',
    secretLabel: 'Instagram app secret',
    portalUrl: 'https://developers.facebook.com/apps/',
    note: 'Use the Instagram API setup with Instagram Login.',
  },
  {
    id: 'facebook',
    label: 'Facebook',
    idLabel: 'Facebook app ID',
    secretLabel: 'Facebook app secret',
    portalUrl: 'https://developers.facebook.com/apps/',
    note: 'Use Facebook Login for Business with Page permissions. The hosted connect flow includes a Page picker.',
  },
  {
    id: 'threads',
    label: 'Threads',
    idLabel: 'Threads app ID',
    secretLabel: 'Threads app secret',
    portalUrl: 'https://developers.facebook.com/apps/',
    note: 'Use the Threads use case in your Meta app.',
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    idLabel: 'Client key',
    secretLabel: 'Client secret',
    portalUrl: 'https://developers.tiktok.com/apps/',
    note: 'Add the Login Kit and Content Posting API products.',
  },
  {
    id: 'x',
    label: 'X',
    idLabel: 'Client ID',
    secretLabel: 'Client secret',
    portalUrl: 'https://developer.x.com/en/portal/dashboard',
    note: 'Use an OAuth 2.0 app with read, write, media and offline access.',
  },
  {
    id: 'youtube',
    label: 'YouTube',
    idLabel: 'Google OAuth client ID',
    secretLabel: 'Google OAuth client secret',
    portalUrl: 'https://console.cloud.google.com/apis/credentials',
    note: 'Enable YouTube Data API v3 and add an OAuth 2.0 Web client.',
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    idLabel: 'Client ID',
    secretLabel: 'Client secret',
    portalUrl: 'https://www.linkedin.com/developers/apps',
    note: 'Request the Community Management API products for posting.',
  },
  {
    id: 'pinterest',
    label: 'Pinterest',
    idLabel: 'App ID',
    secretLabel: 'App secret',
    portalUrl: 'https://developers.pinterest.com/apps/',
    note: 'Add the boards, pins and user accounts scopes.',
  },
];

export const PAYG_OAUTH_PROVIDER_IDS = PAYG_OAUTH_PROVIDERS.map((p) => p.id);

export function isPaygOAuthProvider(value: unknown): value is PaygOAuthProvider {
  return typeof value === 'string' && PAYG_OAUTH_PROVIDER_IDS.includes(value as PaygOAuthProvider);
}

export function paygOAuthProviderLabel(provider: string): string {
  return PAYG_OAUTH_PROVIDERS.find((p) => p.id === provider)?.label ?? provider;
}
