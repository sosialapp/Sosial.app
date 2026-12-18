/**
 * Self-hosted Sosial has no usage billing, so posts are free. Same shape as
 * the hosted module so the API routes stay identical to upstream.
 */
export interface PostCharge {
  action: string;
  amountMicros: number;
}

export function pricePostCreation(_input: {
  providers: string[];
  channels: { provider: string }[];
  text: string;
  mode: 'now' | 'schedule' | 'draft' | 'approve';
}): PostCharge {
  return { action: 'post', amountMicros: 0 };
}
