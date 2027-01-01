// _shared/openaiModel.ts · the one OpenAI model every function uses, and the
// request settings that model accepts.
//
// Default: gpt-6-luna (OpenAI's cheapest current tier, $0.10 / $0.50 per 1M
// tokens). Override per server with OPENAI_MODEL, no code change.
//
// Newer OpenAI models (gpt-5 and later) reject `temperature` other than the
// default and want `max_completion_tokens` instead of `max_tokens`, and part of
// that budget goes to their internal reasoning, so the budget is raised to
// leave room for the visible answer. gpt-4.x keeps the old settings.

export const OPENAI_MODEL = Deno.env.get("OPENAI_MODEL") || "gpt-6-luna";

const legacy = (model: string) => /^gpt-4/i.test(model);

/** How long the model may think before it answers. Its own default is medium. */
export type Effort = "low" | "medium" | "high";

/** Chat Completions settings for `model`: temperature + token cap in the form it accepts. */
export function chatSettings(model: string, opt: { temperature?: number; maxTokens: number; effort?: Effort }): Record<string, unknown> {
  if (legacy(model)) {
    return { ...(opt.temperature !== undefined ? { temperature: opt.temperature } : {}), max_tokens: opt.maxTokens };
  }
  // Only the gpt-5 and gpt-6 thinking models take an effort (their -chat versions refuse it).
  const thinks = /^gpt-[56]/i.test(model) && !/chat/i.test(model);
  return {
    max_completion_tokens: Math.max(opt.maxTokens * 4, 4000),
    ...(opt.effort && thinks ? { reasoning_effort: opt.effort } : {}),
  };
}

/** Responses API output cap: same headroom for reasoning on newer models. */
export function responsesMaxOutput(model: string, maxTokens: number): number {
  return legacy(model) ? maxTokens : Math.max(maxTokens * 2, 16000);
}
