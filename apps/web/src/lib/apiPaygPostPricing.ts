import { API_PAYG_PRICES_MICROS } from './apiPaygPricing';

/** Hosted link in text or article body: X charges link-post pricing. */
export function textHasLink(text: string): boolean {
  return /(https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|app|co|my|ly|gg|me|link|site|xyz|dev|ai)\b)/i.test(
    text,
  );
}

export interface PostCharge {
  action: 'publish_target' | 'x_post' | 'x_link_post' | 'profile_write';
  amountMicros: number;
}

/**
 * Price one POST /api/v1/posts call before publishing:
 * - drafts/approval-only edits use the cheap write price
 * - queued/scheduled targets charge per connected channel
 * - X channels use plain or link-post pricing at 1.3x provider cost
 */
export function pricePostCreation(input: {
  providers: string[];
  channels: { provider: string }[];
  text: string;
  mode: 'now' | 'schedule' | 'draft' | 'approve';
}): PostCharge {
  if (input.mode === 'draft') {
    return { action: 'profile_write', amountMicros: API_PAYG_PRICES_MICROS.profile_write };
  }
  const channels = input.channels.length
    ? input.channels
    : input.providers.map((provider) => ({ provider }));
  const hasLink = textHasLink(input.text);
  let amountMicros = 0;
  let allX = channels.length > 0;
  for (const channel of channels) {
    if (channel.provider === 'x') {
      amountMicros += hasLink ? API_PAYG_PRICES_MICROS.x_link_post : API_PAYG_PRICES_MICROS.x_post;
    } else {
      allX = false;
      amountMicros += API_PAYG_PRICES_MICROS.publish_target;
    }
  }
  if (allX) {
    return {
      action: hasLink ? 'x_link_post' : 'x_post',
      amountMicros,
    };
  }
  return { action: 'publish_target', amountMicros };
}
