import type { MetadataRoute } from 'next';

/** AI search and answer crawlers, named so it is explicit that they are
 *  welcome on the public site. They get the same app-route exclusions as
 *  everyone else; a named group replaces `*` for that bot, so it repeats them. */
const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'Bingbot',
  'CCBot',
  'Meta-ExternalAgent',
  'Amazonbot',
  'DuckAssistBot',
  'MistralAI-User',
  // China. Bytespider feeds ByteDance's Doubao; DeepSeekBot and KimiBot
  // (Moonshot) are the tokens crawler directories list, not names those
  // companies document, so they are a welcome sign more than a guarantee.
  'Bytespider',
  'DeepSeekBot',
  'KimiBot',
];

/** Chinese search engines, whose indexes also feed their AI answers (Baidu's
 *  ERNIE, Tencent's Yuanbao via Sogou, Alibaba's Quark via Yisou, Huawei's
 *  Petal). Named so it is explicit they are welcome; same rules as `*`. */
const CHINA_SEARCH = ['Baiduspider', 'Sogou web spider', 'YisouSpider', '360Spider', 'PetalBot'];

const DISALLOW = [
  '/admin',
  '/api/',
  '/account',
  '/analytics',
  '/billing',
  '/calendar',
  '/calendar-day',
  '/calendar-line',
  '/calendar-list',
  '/calendar-channels',
  '/calendar-month',
  '/calendar-year',
  '/channels',
  '/composer',
  '/connect',
  '/create',
  '/crm',
  '/content-bank',
  '/dashboard',
  '/import',
  '/link-page',
  '/invite/',
  '/login',
  '/auth/',
  '/new',
  '/post',
  '/post-bank',
  '/post-ideas',
  '/post-import',
  '/post-publish',
  '/post-templates',
  '/profile',
  '/queue',
  '/team',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: '/', disallow: DISALLOW },
      { userAgent: CHINA_SEARCH, allow: '/', disallow: DISALLOW },
      { userAgent: AI_CRAWLERS, allow: '/', disallow: DISALLOW },
    ],
  };
}
