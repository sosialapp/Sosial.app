/**
 * YouTube's own settings in the web composer: the video's title and who can
 * see it. Google asks every upload screen to offer both (YouTube API Services,
 * Required Minimum Functionality). Same option keys as the phone app, the pay
 * as you go API and the worker (apps/worker/src/youtube.ts).
 */

export const YT_PRIVACY = ['public', 'unlisted', 'private'] as const;
export type YoutubePrivacy = (typeof YT_PRIVACY)[number];

/** YouTube's own limit. */
export const YT_TITLE_MAX = 100;

export interface YoutubeChoice {
  /** Empty: the first line of the text is the title, as before. */
  title: string;
  privacy: YoutubePrivacy;
  /** Saved settings this screen does not show (set through the API), kept on edit. */
  kept?: Record<string, unknown>;
}

export const EMPTY_YOUTUBE_CHOICE: YoutubeChoice = { title: '', privacy: 'public' };

const KEPT = ['ytCategoryId', 'ytMadeForKids', 'ytTags', 'ytContainsSyntheticMedia'] as const;

const isPrivacy = (v: unknown): v is YoutubePrivacy => YT_PRIVACY.includes(v as YoutubePrivacy);

/** YouTube refuses titles with angle brackets. */
export const cleanTitle = (v: string) => v.replace(/[<>]/g, '').replace(/\s+/g, ' ').slice(0, YT_TITLE_MAX);

/** The title YouTube gets when the field is left empty. */
export const firstLine = (text: string) => cleanTitle(text.trim().split('\n')[0] ?? '').trim();

/**
 * The settings saved on a post, so editing it starts from them. Channels can
 * differ (the phone sets them per account); this screen has one choice, so the
 * most private one wins: an edit must never make a hidden video public.
 */
export function youtubeOfTargets(targets: { provider: string; options?: Record<string, unknown> | null }[]): YoutubeChoice {
  const saved = targets.filter((t) => t.provider === 'youtube').map((t) => t.options ?? {});
  const privacy = saved.reduce<YoutubePrivacy>((most, o) => {
    const p = isPrivacy(o.ytPrivacy) ? o.ytPrivacy : 'public';
    return YT_PRIVACY.indexOf(p) > YT_PRIVACY.indexOf(most) ? p : most;
  }, 'public');
  const title = saved.map((o) => (typeof o.ytTitle === 'string' ? o.ytTitle.trim() : '')).find(Boolean) ?? '';
  const kept: Record<string, unknown> = {};
  for (const k of KEPT) {
    const v = saved.map((o) => o[k]).find((x) => x !== undefined && x !== null);
    if (v !== undefined) kept[k] = v;
  }
  return { title, privacy, ...(Object.keys(kept).length ? { kept } : {}) };
}

/** The target options the worker reads; nothing when YouTube is not on the post. */
export function youtubeTargetOptions(choice: YoutubeChoice, providers: Iterable<string>): Record<string, Record<string, unknown>> {
  if (![...providers].includes('youtube')) return {};
  const title = cleanTitle(choice.title).trim();
  return { youtube: { ...(choice.kept ?? {}), ytPrivacy: choice.privacy, ...(title ? { ytTitle: title } : {}) } };
}
