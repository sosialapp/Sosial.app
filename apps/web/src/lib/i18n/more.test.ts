import { describe, expect, it } from 'vitest';
import { aiReplyMessages } from './aiReplies';
import { appMessages } from './app';
import { authMessages } from './auth';
import { automationMessages } from './automations';
import { channelPostMessages } from './channelPosts';
import { firstPostMessages } from './firstPost';
import { freePlanMessages } from './freePlan';
import { importerMessages } from './importer';
import { pricingMessages } from './pricing';
import { tiktokShopMessages } from './tiktokShop';
import { videoEditorMessages } from './videoEditor';

const DICTIONARIES = {
  aiReplyMessages,
  appMessages,
  authMessages,
  automationMessages,
  channelPostMessages,
  firstPostMessages,
  freePlanMessages,
  importerMessages,
  pricingMessages,
  tiktokShopMessages,
  videoEditorMessages,
};

/** {s}, and {es} and {on} in Spanish, only add a plural ending. */
const params = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].filter((p) => !/^\{(s|es|on)\}$/.test(p)).sort();

describe('Spanish, Indonesian, Thai and Vietnamese', () => {
  for (const [name, dictionary] of Object.entries(DICTIONARIES)) {
    it(`${name}: every text is there, with the same {placeholders}`, () => {
      for (const locale of ['es', 'id', 'th', 'vi'] as const) {
        const own = dictionary[locale];
        expect(Object.keys(dictionary.en).filter((key) => !own[key]), locale).toEqual([]);
        const wrong = Object.keys(dictionary.en).filter((key) => params(own[key]).join() !== params(dictionary.en[key]).join());
        expect(wrong, locale).toEqual([]);
      }
    });
  }

  it('the TikTok Shop screens are in Spanish too', () => {
    expect(Object.keys(tiktokShopMessages.en).filter((key) => tiktokShopMessages.es[key] === undefined)).toEqual([]);
    expect(tiktokShopMessages.es.connect).not.toBe(tiktokShopMessages.en.connect ?? null);
  });
});
