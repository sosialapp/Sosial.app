export type TourId =
  | 'dashboard' | 'post' | 'posts' | 'calendar' | 'community' | 'analytics'
  | 'bank' | 'ideas' | 'templates' | 'import'
  | 'replies' | 'zap' | 'link' | 'linkEdit' | 'api'
  | 'channels' | 'team' | 'settings';

/**
 * One hop. `target` is a `data-tour` value in the DOM, and also the key of its
 * text in lib/i18n/tour.ts (`<target>.t` and `<target>.b`).
 */
export type TourStep = {
  target: string;
  /** Not on the page for everyone (plan, role, empty page): don't wait for it. */
  maybe?: true;
};

/** Anything longer gets skipped. */
export const MAX_STEPS = 4;

/**
 * Short, page-scoped walkthroughs: the first four spots found on the page. The
 * copy names the thing you can do, not the feature. When a page changes, change
 * its steps too: steps.test.ts fails when a spot is gone from the code.
 */
export const TOURS: Record<TourId, TourStep[]> = {
  dashboard: [
    { target: 'dock' },
    { target: 'dashboard-connect', maybe: true },
    { target: 'dashboard-create' },
    { target: 'dashboard-week' },
    { target: 'community-badge', maybe: true },
  ],
  post: [
    { target: 'composer-channels' },
    { target: 'composer-text', maybe: true },
    { target: 'composer-ai' },
    { target: 'composer-when' },
  ],
  posts: [
    { target: 'posts-tabs' },
    { target: 'posts-search', maybe: true },
    { target: 'posts-list', maybe: true },
  ],
  calendar: [
    { target: 'calendar-views' },
    { target: 'calendar-board', maybe: true },
    { target: 'calendar-filter', maybe: true },
  ],
  community: [
    { target: 'community-tabs' },
    { target: 'community-search' },
    { target: 'community-filters', maybe: true },
    { target: 'community-reply', maybe: true },
  ],
  analytics: [
    { target: 'analytics-range' },
    { target: 'analytics-metrics' },
    { target: 'analytics-comments', maybe: true },
  ],
  bank: [
    { target: 'bank-save', maybe: true },
    { target: 'bank-learn' },
    { target: 'bank-folders' },
  ],
  ideas: [{ target: 'ideas-jot' }, { target: 'ideas-ai' }],
  templates: [{ target: 'templates-new' }, { target: 'templates-captions' }],
  import: [{ target: 'import-source' }, { target: 'import-connect' }],
  replies: [
    { target: 'replies-new', maybe: true },
    { target: 'replies-tabs', maybe: true },
    { target: 'replies-switch', maybe: true },
  ],
  zap: [
    { target: 'zap-ask', maybe: true },
    { target: 'zap-examples', maybe: true },
    { target: 'zap-chats', maybe: true },
    { target: 'zap-more' },
  ],
  link: [
    { target: 'link-new' },
    { target: 'link-page', maybe: true },
    { target: 'link-tools' },
  ],
  linkEdit: [
    { target: 'editor-sections' },
    { target: 'editor-preview', maybe: true },
    { target: 'editor-publish' },
  ],
  api: [{ target: 'api-mcp' }, { target: 'api-keys' }],
  channels: [
    { target: 'channels-tile' },
    { target: 'channels-search' },
    { target: 'channels-tabs' },
  ],
  team: [
    { target: 'team-name' },
    { target: 'team-invite', maybe: true },
    { target: 'team-members' },
  ],
  settings: [
    { target: 'settings-account' },
    { target: 'settings-workspace' },
    { target: 'settings-prefs' },
    { target: 'settings-help' },
  ],
};

const ROUTES: Record<string, TourId> = {
  '/dashboard': 'dashboard',
  '/post': 'post',
  '/composer': 'post',
  '/queue': 'posts',
  '/community': 'community',
  '/community/automations': 'replies',
  '/community/api': 'api',
  '/analytics': 'analytics',
  '/post-bank': 'bank',
  '/post-ideas': 'ideas',
  '/post-templates': 'templates',
  '/post-import': 'import',
  '/zap': 'zap',
  '/link-page': 'link',
  '/link-page/edit': 'linkEdit',
  '/channels': 'channels',
  '/team': 'team',
  '/profile': 'settings',
};

/** Which tour belongs to a route, if any. */
export function tourFor(pathname: string): TourId | null {
  // Every calendar view is its own route: /calendar-month, /calendar-list…
  if (/^\/calendar(-|$)/.test(pathname)) return 'calendar';
  return ROUTES[pathname] ?? null;
}

/**
 * Someone in the middle of something: back from a network's sign-in, picking a
 * Page, or working through the connect list. The tour waits for the next visit.
 */
export const midTask = (search: string) => /[?&](connect|connected|already|error|setup)=/.test(search);

export const STORAGE_PREFIX = 'sosial-tour-v1:';

export const storageKey = (id: TourId) => `${STORAGE_PREFIX}${id}`;

/** Every page key this version knows; used by "show me around again". */
export const ALL_TOUR_IDS = Object.keys(TOURS) as TourId[];

/** Forget every page. The next visit starts the walkthrough again. */
export function clearTourSeen(): void {
  try {
    for (const id of ALL_TOUR_IDS) window.localStorage.removeItem(storageKey(id));
  } catch {
    /* private mode: nothing persisted, nothing to clear */
  }
}
